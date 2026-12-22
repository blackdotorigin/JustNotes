package com.justnotes.nativeapp.data

class NotesRepository(
    private val api: JustNotesApi,
    private val sessions: SessionStore
) {
    suspend fun restore(): Pair<SavedSession, User>? {
        val session = sessions.read() ?: return null
        return session to api.currentUser(session.baseUrl, session.token).user
    }

    suspend fun signIn(baseUrl: String, email: String, password: String): AuthResponse {
        val auth = api.login(baseUrl, email.trim(), password)
        sessions.save(baseUrl.trim().trimEnd('/'), auth.token)
        return auth
    }

    suspend fun signUp(
        baseUrl: String,
        email: String,
        password: String,
        displayName: String
    ): AuthResponse {
        val auth = api.register(baseUrl, email.trim(), password, displayName.trim())
        sessions.save(baseUrl.trim().trimEnd('/'), auth.token)
        return auth
    }

    suspend fun signOut() = sessions.clear()

    suspend fun lastBaseUrl(): String = sessions.lastBaseUrl()

    suspend fun listNotes(baseUrl: String, token: String): List<NoteSummary> =
        api.listNotes(baseUrl, token)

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
}
