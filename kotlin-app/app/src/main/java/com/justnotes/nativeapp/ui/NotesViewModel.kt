package com.justnotes.nativeapp.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.justnotes.nativeapp.data.AuthResponse
import com.justnotes.nativeapp.data.JustNotesApi
import com.justnotes.nativeapp.data.NoteSummary
import com.justnotes.nativeapp.data.NotesRepository
import com.justnotes.nativeapp.data.SessionStore
import com.justnotes.nativeapp.data.User
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class NotesUiState(
    val restoring: Boolean = true,
    val baseUrl: String = SessionStore.DEFAULT_API_BASE_URL,
    val token: String? = null,
    val user: User? = null,
    val notes: List<NoteSummary> = emptyList(),
    val selectedNoteId: String? = null,
    val title: String = "",
    val content: String = "",
    val editorOpen: Boolean = false,
    val loading: Boolean = false,
    val saving: Boolean = false,
    val error: String? = null
) {
    val isEditing: Boolean get() = editorOpen
}

class NotesViewModel(application: Application) : AndroidViewModel(application) {
    private val repository = NotesRepository(JustNotesApi(), SessionStore(application))
    private val mutableState = MutableStateFlow(NotesUiState())
    val state = mutableState.asStateFlow()

    init {
        viewModelScope.launch {
            cancellableResult { repository.restore() }
                .onSuccess { restored ->
                    if (restored == null) {
                        mutableState.update { it.copy(restoring = false) }
                    } else {
                        val (session, user) = restored
                        mutableState.update {
                            it.copy(
                                restoring = false,
                                baseUrl = session.baseUrl,
                                token = session.token,
                                user = user
                            )
                        }
                        refreshNotes()
                    }
                }
                .onFailure { error ->
                    val baseUrl = repository.lastBaseUrl()
                    mutableState.update {
                        it.copy(
                            restoring = false,
                            baseUrl = baseUrl,
                            error = error.message ?: "Could not reconnect to your JustNotes server."
                        )
                    }
                }
        }
    }

    fun signIn(baseUrl: String, email: String, password: String, displayName: String, createAccount: Boolean) {
        if (baseUrl.isBlank() || email.isBlank() || password.isBlank()) {
            mutableState.update { it.copy(error = "Server URL, email, and password are required.") }
            return
        }
        mutableState.update { it.copy(loading = true, error = null, baseUrl = baseUrl.trim()) }
        viewModelScope.launch {
            cancellableResult {
                if (createAccount) {
                    repository.signUp(baseUrl, email, password, displayName)
                } else {
                    repository.signIn(baseUrl, email, password)
                }
            }.onSuccess { auth: AuthResponse ->
                mutableState.update {
                    it.copy(
                        loading = false,
                        baseUrl = baseUrl.trim().trimEnd('/'),
                        token = auth.token,
                        user = auth.user,
                        error = null
                    )
                }
                refreshNotes()
            }.onFailure { error ->
                mutableState.update { it.copy(loading = false, error = error.message ?: "Could not sign in.") }
            }
        }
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
                    mutableState.update { it.copy(loading = false, error = error.message ?: "Could not load notes.") }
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
                editorOpen = true,
                title = note.title,
                content = "",
                error = null
            )
        }
        viewModelScope.launch {
            cancellableResult { repository.getNote(current.baseUrl, token, note.id) }
                .onSuccess { detail ->
                    mutableState.update {
                        it.copy(
                            loading = false,
                            title = detail.metadata?.title?.takeIf(String::isNotBlank) ?: note.title,
                            content = detail.content
                        )
                    }
                }
                .onFailure { error ->
                    mutableState.update {
                        it.copy(
                            loading = false,
                            selectedNoteId = null,
                            editorOpen = false,
                            error = error.message ?: "Could not open note."
                        )
                    }
                }
        }
    }

    fun newNote() {
        mutableState.update {
            it.copy(selectedNoteId = null, editorOpen = true, title = "", content = "", error = null)
        }
    }

    fun updateTitle(value: String) = mutableState.update { it.copy(title = value) }

    fun updateContent(value: String) = mutableState.update { it.copy(content = value) }

    fun closeEditor() = mutableState.update {
        it.copy(selectedNoteId = null, editorOpen = false, title = "", content = "", error = null)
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
            }.onSuccess {
                mutableState.update {
                    it.copy(
                        saving = false,
                        editorOpen = false,
                        selectedNoteId = null,
                        title = "",
                        content = "",
                        error = null
                    )
                }
                refreshNotes()
            }.onFailure { error ->
                mutableState.update { it.copy(saving = false, error = error.message ?: "Could not save note.") }
            }
        }
    }

    fun dismissError() = mutableState.update { it.copy(error = null) }

    fun signOut() {
        viewModelScope.launch {
            cancellableResult { repository.signOut() }
                .onSuccess {
                    mutableState.value = NotesUiState(restoring = false, baseUrl = mutableState.value.baseUrl)
                }
                .onFailure { error ->
                    mutableState.update { it.copy(error = error.message ?: "Could not sign out.") }
                }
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
