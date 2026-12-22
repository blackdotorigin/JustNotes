package com.justnotes.nativeapp.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.justnotes.nativeapp.data.ApiException
import com.justnotes.nativeapp.data.AuthResponse
import com.justnotes.nativeapp.data.JustNotesApi
import com.justnotes.nativeapp.data.NoteDetail
import com.justnotes.nativeapp.data.NoteSummary
import com.justnotes.nativeapp.data.NotesRepository
import com.justnotes.nativeapp.data.SessionStore
import com.justnotes.nativeapp.data.User
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class NoteFilter(val label: String) {
    ALL("All"),
    NOTES("Notes"),
    STUDY_PACKS("Study packs")
}

enum class EditorTab(val label: String) {
    NOTES("Notes"),
    DIAGRAMS("Diagrams"),
    CODE("Code")
}

sealed interface ConnectionStatus {
    data object Idle : ConnectionStatus
    data object Checking : ConnectionStatus
    data class Ok(val message: String, val normalizedUrl: String) : ConnectionStatus
    data class Error(val message: String) : ConnectionStatus
}

data class NotesUiState(
    val restoring: Boolean = true,
    val themeMode: AppThemeMode = AppThemeMode.SAGE,
    val baseUrl: String = SessionStore.DEFAULT_API_BASE_URL,
    val token: String? = null,
    val user: User? = null,
    val notes: List<NoteSummary> = emptyList(),
    val searchResults: List<NoteSummary>? = null,
    val searchQuery: String = "",
    val filter: NoteFilter = NoteFilter.ALL,
    val selectedNoteId: String? = null,
    val selectedNote: NoteDetail? = null,
    val title: String = "",
    val content: String = "",
    val originalTitle: String = "",
    val originalContent: String = "",
    val editorOpen: Boolean = false,
    val editorTab: EditorTab = EditorTab.NOTES,
    val showPreview: Boolean = false,
    val loading: Boolean = false,
    val searching: Boolean = false,
    val saving: Boolean = false,
    val deleting: Boolean = false,
    val confirmDeleteNote: NoteSummary? = null,
    val connectionStatus: ConnectionStatus = ConnectionStatus.Idle,
    val error: String? = null,
    val snackbarMessage: String? = null
) {
    val isEditing: Boolean get() = editorOpen

    val hasUnsavedChanges: Boolean
        get() = editorOpen && (title != originalTitle || content != originalContent)

    val personalNoteCount: Int get() = notes.count { it.isCustomNote }

    val studyPackCount: Int get() = notes.count { !it.isCustomNote }

    val visibleNotes: List<NoteSummary>
        get() {
            val query = searchQuery.trim().lowercase()
            val source = if (query.isNotEmpty() && searchResults != null) searchResults else notes
            return source.filter { note ->
                val matchesFilter = when (filter) {
                    NoteFilter.ALL -> true
                    NoteFilter.NOTES -> note.isCustomNote
                    NoteFilter.STUDY_PACKS -> !note.isCustomNote
                }
                val matchesQuery = query.isEmpty() ||
                    searchResults != null ||
                    note.title.lowercase().contains(query) ||
                    (note.channel?.lowercase()?.contains(query) == true)
                matchesFilter && matchesQuery
            }
        }
}

class NotesViewModel(application: Application) : AndroidViewModel(application) {
    private val repository = NotesRepository(JustNotesApi(), SessionStore(application))
    private val mutableState = MutableStateFlow(NotesUiState())
    val state = mutableState.asStateFlow()

    private var searchJob: Job? = null

    init {
        viewModelScope.launch {
            val savedTheme = AppThemeMode.fromKey(runCatching { repository.readTheme() }.getOrDefault("sage"))
            val lastUrl = runCatching { repository.lastBaseUrl() }
                .getOrDefault(SessionStore.DEFAULT_API_BASE_URL)
            mutableState.update { it.copy(themeMode = savedTheme, baseUrl = lastUrl) }

            cancellableResult { repository.restore() }
                .onSuccess { restored ->
                    if (restored == null) {
                        mutableState.update { it.copy(restoring = false, baseUrl = lastUrl) }
                    } else {
                        val (session, user) = restored
                        mutableState.update {
                            it.copy(
                                restoring = false,
                                baseUrl = session.baseUrl,
                                token = session.token,
                                user = user,
                                error = null
                            )
                        }
                        refreshNotes()
                    }
                }
                .onFailure { error ->
                    mutableState.update {
                        it.copy(
                            restoring = false,
                            baseUrl = lastUrl,
                            error = error.message ?: "Could not reconnect to your JustNotes server."
                        )
                    }
                }
        }
    }

    fun setThemeMode(mode: AppThemeMode) {
        mutableState.update { it.copy(themeMode = mode) }
        viewModelScope.launch {
            runCatching { repository.saveTheme(mode.key) }
        }
    }

    fun clearConnectionStatus() {
        mutableState.update { it.copy(connectionStatus = ConnectionStatus.Idle) }
    }

    fun testConnection(baseUrl: String) {
        if (baseUrl.isBlank()) {
            mutableState.update { it.copy(connectionStatus = ConnectionStatus.Error("Enter a server URL first.")) }
            return
        }
        mutableState.update { it.copy(connectionStatus = ConnectionStatus.Checking) }
        viewModelScope.launch {
            cancellableResult { repository.checkHealth(baseUrl) }
                .onSuccess { health ->
                    if (health.ok) {
                        mutableState.update {
                            it.copy(
                                baseUrl = health.normalizedUrl,
                                connectionStatus = ConnectionStatus.Ok(health.message, health.normalizedUrl)
                            )
                        }
                    } else {
                        mutableState.update {
                            it.copy(connectionStatus = ConnectionStatus.Error(health.message))
                        }
                    }
                }
                .onFailure { error ->
                    mutableState.update {
                        it.copy(
                            connectionStatus = ConnectionStatus.Error(
                                error.message ?: "Could not reach that server."
                            )
                        )
                    }
                }
        }
    }

    fun signIn(
        baseUrl: String,
        email: String,
        password: String,
        displayName: String,
        createAccount: Boolean
    ) {
        val cleanEmail = email.trim()
        when {
            baseUrl.isBlank() -> {
                mutableState.update { it.copy(error = "Enter your JustNotes server URL in Server settings.") }
                return
            }
            cleanEmail.isBlank() || !cleanEmail.contains("@") -> {
                mutableState.update { it.copy(error = "Please enter a valid email address.") }
                return
            }
            password.isBlank() -> {
                mutableState.update { it.copy(error = "Please enter your password.") }
                return
            }
            createAccount && password.length < 8 -> {
                mutableState.update { it.copy(error = "Password must be at least 8 characters long.") }
                return
            }
        }

        mutableState.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            cancellableResult {
                if (createAccount) {
                    repository.signUp(baseUrl, cleanEmail, password, displayName)
                } else {
                    repository.signIn(baseUrl, cleanEmail, password)
                }
            }.onSuccess { (normalizedUrl, auth): Pair<String, AuthResponse> ->
                mutableState.update {
                    it.copy(
                        loading = false,
                        baseUrl = normalizedUrl,
                        token = auth.token,
                        user = auth.user,
                        connectionStatus = ConnectionStatus.Idle,
                        error = null
                    )
                }
                refreshNotes()
            }.onFailure { error ->
                mutableState.update {
                    it.copy(
                        loading = false,
                        error = error.message ?: "Could not sign in. Please try again."
                    )
                }
            }
        }
    }

    fun setFilter(filter: NoteFilter) {
        mutableState.update { it.copy(filter = filter) }
    }

    fun updateSearchQuery(query: String) {
        mutableState.update {
            it.copy(
                searchQuery = query,
                searchResults = if (query.isBlank()) null else it.searchResults
            )
        }
        searchJob?.cancel()
        val current = mutableState.value
        val token = current.token ?: return
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            mutableState.update { it.copy(searching = false, searchResults = null) }
            return
        }
        searchJob = viewModelScope.launch {
            delay(280)
            mutableState.update { it.copy(searching = true) }
            cancellableResult { repository.searchNotes(current.baseUrl, token, trimmed) }
                .onSuccess { results ->
                    if (mutableState.value.searchQuery.trim() == trimmed) {
                        mutableState.update { it.copy(searching = false, searchResults = results) }
                    }
                }
                .onFailure { error ->
                    if (error is ApiException && error.isUnauthorized) {
                        handleSessionExpired()
                    } else {
                        // Fall back quietly to local filtering without interrupting typing.
                        mutableState.update { it.copy(searching = false, searchResults = null) }
                    }
                }
        }
    }

    fun clearSearch() {
        searchJob?.cancel()
        mutableState.update { it.copy(searchQuery = "", searchResults = null, searching = false) }
    }

    fun refreshNotes() {
        val current = mutableState.value
        val token = current.token ?: return
        mutableState.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            cancellableResult { repository.listNotes(current.baseUrl, token) }
                .onSuccess { notes ->
                    mutableState.update { it.copy(loading = false, notes = notes, error = null) }
                }
                .onFailure { error ->
                    if (error is ApiException && error.isUnauthorized) {
                        handleSessionExpired()
                    } else {
                        mutableState.update {
                            it.copy(loading = false, error = error.message ?: "Could not load notes.")
                        }
                    }
                }
        }
    }

    fun openNote(note: NoteSummary) {
        val current = mutableState.value
        val token = current.token ?: return
        mutableState.update {
            it.copy(
                loading = true,
                selectedNoteId = note.id,
                selectedNote = null,
                editorOpen = true,
                editorTab = EditorTab.NOTES,
                showPreview = !note.isCustomNote,
                title = note.title,
                content = "",
                originalTitle = note.title,
                originalContent = "",
                error = null
            )
        }
        viewModelScope.launch {
            cancellableResult { repository.getNote(current.baseUrl, token, note.id) }
                .onSuccess { detail ->
                    val resolvedTitle = detail.metadata.title.ifBlank { note.title }
                    mutableState.update {
                        it.copy(
                            loading = false,
                            selectedNote = detail,
                            title = resolvedTitle,
                            content = detail.content,
                            originalTitle = resolvedTitle,
                            originalContent = detail.content
                        )
                    }
                }
                .onFailure { error ->
                    if (error is ApiException && error.isUnauthorized) {
                        handleSessionExpired()
                    } else {
                        mutableState.update {
                            it.copy(
                                loading = false,
                                selectedNoteId = null,
                                selectedNote = null,
                                editorOpen = false,
                                error = error.message ?: "Could not open note."
                            )
                        }
                    }
                }
        }
    }

    fun newNote() {
        mutableState.update {
            it.copy(
                selectedNoteId = null,
                selectedNote = null,
                editorOpen = true,
                editorTab = EditorTab.NOTES,
                showPreview = false,
                title = "",
                content = "",
                originalTitle = "",
                originalContent = "",
                error = null
            )
        }
    }

    fun updateTitle(value: String) = mutableState.update { it.copy(title = value) }

    fun updateContent(value: String) = mutableState.update { it.copy(content = value) }

    fun togglePreview() = mutableState.update { it.copy(showPreview = !it.showPreview) }

    fun setEditorTab(tab: EditorTab) = mutableState.update { it.copy(editorTab = tab) }

    fun closeEditor() = mutableState.update {
        it.copy(
            selectedNoteId = null,
            selectedNote = null,
            editorOpen = false,
            editorTab = EditorTab.NOTES,
            showPreview = false,
            title = "",
            content = "",
            originalTitle = "",
            originalContent = "",
            error = null
        )
    }

    fun saveNote() {
        val current = mutableState.value
        val token = current.token ?: return
        val title = current.title.trim()
        if (title.isBlank()) {
            mutableState.update { it.copy(error = "Give your note a title before saving.") }
            return
        }
        mutableState.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            cancellableResult {
                val id = current.selectedNoteId
                if (id == null) {
                    repository.createNote(current.baseUrl, token, title, current.content)
                } else {
                    repository.updateNote(current.baseUrl, token, id, title, current.content)
                    null
                }
            }.onSuccess { created ->
                val message = if (created != null) "Note created" else "Changes saved"
                mutableState.update {
                    it.copy(
                        saving = false,
                        editorOpen = false,
                        selectedNoteId = null,
                        selectedNote = null,
                        title = "",
                        content = "",
                        originalTitle = "",
                        originalContent = "",
                        error = null,
                        snackbarMessage = message
                    )
                }
                refreshNotes()
            }.onFailure { error ->
                if (error is ApiException && error.isUnauthorized) {
                    handleSessionExpired()
                } else {
                    mutableState.update {
                        it.copy(saving = false, error = error.message ?: "Could not save note.")
                    }
                }
            }
        }
    }

    fun requestDeleteNote(note: NoteSummary) {
        mutableState.update { it.copy(confirmDeleteNote = note) }
    }

    fun requestDeleteCurrentNote() {
        val current = mutableState.value
        val id = current.selectedNoteId ?: return
        val existing = current.notes.firstOrNull { it.id == id }
            ?: NoteSummary(
                id = id,
                title = current.title.ifBlank { "Untitled note" },
                isCustomNote = current.selectedNote?.isCustomNote ?: true
            )
        mutableState.update { it.copy(confirmDeleteNote = existing) }
    }

    fun cancelDeleteNote() {
        mutableState.update { it.copy(confirmDeleteNote = null) }
    }

    fun confirmDeleteNote() {
        val current = mutableState.value
        val target = current.confirmDeleteNote ?: return
        val token = current.token ?: return
        mutableState.update { it.copy(deleting = true, error = null) }
        viewModelScope.launch {
            cancellableResult { repository.deleteNote(current.baseUrl, token, target.id) }
                .onSuccess {
                    mutableState.update {
                        val wasEditingDeleted = it.selectedNoteId == target.id
                        it.copy(
                            deleting = false,
                            confirmDeleteNote = null,
                            notes = it.notes.filterNot { n -> n.id == target.id },
                            searchResults = it.searchResults?.filterNot { n -> n.id == target.id },
                            editorOpen = if (wasEditingDeleted) false else it.editorOpen,
                            selectedNoteId = if (wasEditingDeleted) null else it.selectedNoteId,
                            selectedNote = if (wasEditingDeleted) null else it.selectedNote,
                            snackbarMessage = "Deleted \"${target.title}\""
                        )
                    }
                }
                .onFailure { error ->
                    if (error is ApiException && error.isUnauthorized) {
                        handleSessionExpired()
                    } else {
                        mutableState.update {
                            it.copy(
                                deleting = false,
                                confirmDeleteNote = null,
                                error = error.message ?: "Could not delete note."
                            )
                        }
                    }
                }
        }
    }

    fun dismissError() = mutableState.update { it.copy(error = null) }

    fun clearSnackbar() = mutableState.update { it.copy(snackbarMessage = null) }

    fun signOut() {
        val current = mutableState.value
        searchJob?.cancel()
        viewModelScope.launch {
            runCatching { repository.signOut(current.baseUrl, current.token) }
            mutableState.value = NotesUiState(
                restoring = false,
                themeMode = current.themeMode,
                baseUrl = current.baseUrl
            )
        }
    }

    private fun handleSessionExpired() {
        val current = mutableState.value
        searchJob?.cancel()
        viewModelScope.launch {
            runCatching { repository.signOut(null, null) }
            mutableState.value = NotesUiState(
                restoring = false,
                themeMode = current.themeMode,
                baseUrl = current.baseUrl,
                error = "Your session expired. Please sign in again."
            )
        }
    }
}

private suspend fun <T> cancellableResult(block: suspend () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        Result.failure(error)
    }
