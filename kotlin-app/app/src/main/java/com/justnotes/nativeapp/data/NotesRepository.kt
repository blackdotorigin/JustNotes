package com.justnotes.nativeapp.data

class NotesRepository(
    private val api: JustNotesApi,
    private val sessions: SessionStore
) {
    suspend fun restore(): Pair<SavedSession, User>? {
        val session = sessions.read() ?: return null
        val normalized = runCatching { api.normalizeBaseUrl(session.baseUrl) }
            .getOrDefault(SessionStore.DEFAULT_API_BASE_URL)
        return try {
            val user = api.currentUser(normalized, session.token)
            if (normalized != session.baseUrl) {
                sessions.save(normalized, session.token)
            }
            SavedSession(normalized, session.token) to user
        } catch (error: ApiException) {
            if (error.isUnauthorized || error.statusCode == 403) {
                // Stale/revoked token — clear silently so user sees a clean sign-in screen.
                sessions.clear()
                null
            } else {
                throw error
            }
        }
    }

    suspend fun checkHealth(baseUrl: String): HealthStatus {
        val status = api.health(baseUrl)
        if (status.ok) {
            sessions.saveBaseUrl(status.normalizedUrl)
        }
        return status
    }

    suspend fun signIn(baseUrl: String, email: String, password: String): Pair<String, AuthResponse> {
        val normalized = api.normalizeBaseUrl(baseUrl)
        val auth = api.login(normalized, email.trim(), password)
        sessions.save(normalized, auth.token)
        return normalized to auth
    }

    suspend fun signUp(
        baseUrl: String,
        email: String,
        password: String,
        displayName: String
    ): Pair<String, AuthResponse> {
        val normalized = api.normalizeBaseUrl(baseUrl)
        val auth = api.register(normalized, email.trim(), password, displayName.trim())
        sessions.save(normalized, auth.token)
        return normalized to auth
    }

    suspend fun signOut(baseUrl: String?, token: String?) {
        if (!baseUrl.isNullOrBlank() && !token.isNullOrBlank()) {
            api.logout(baseUrl, token)
        }
        sessions.clear()
    }

    suspend fun lastBaseUrl(): String = sessions.lastBaseUrl()

    suspend fun readTheme(): String = sessions.readTheme()

    suspend fun saveTheme(theme: String) = sessions.saveTheme(theme)

    suspend fun listNotes(baseUrl: String, token: String): List<NoteSummary> =
        api.listNotes(baseUrl, token)

    suspend fun searchNotes(baseUrl: String, token: String, query: String): List<NoteSummary> =
        api.searchNotes(baseUrl, token, query)

    suspend fun getNote(baseUrl: String, token: String, id: String): NoteDetail =
        api.getNote(baseUrl, token, id)

    suspend fun createNote(
        baseUrl: String,
        token: String,
        title: String,
        content: String
    ): NoteDetail = api.createNote(baseUrl, token, title, content)

    suspend fun updateNote(
        baseUrl: String,
        token: String,
        id: String,
        title: String,
        content: String
    ) = api.updateNote(baseUrl, token, id, title, content)

    suspend fun deleteNote(baseUrl: String, token: String, id: String) =
        api.deleteNote(baseUrl, token, id)
}
