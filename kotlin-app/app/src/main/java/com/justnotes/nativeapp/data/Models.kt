package com.justnotes.nativeapp.data

import java.io.IOException

data class User(
    val id: String,
    val email: String,
    val displayName: String,
    val role: String = "user",
    val isPro: Boolean = false,
    val isActive: Boolean = true
)

data class AuthResponse(
    val token: String,
    val user: User
)

data class NoteSummary(
    val id: String,
    val title: String,
    val channel: String? = null,
    val updatedAt: String? = null,
    val frameCount: Int = 0,
    val durationSecs: Double = 0.0,
    val isCustomNote: Boolean = false
)

data class NoteMetadata(
    val id: String = "",
    val title: String = "",
    val channel: String? = null,
    val sourceUrl: String? = null,
    val updatedAt: String? = null,
    val status: String? = null
)

data class NoteDetail(
    val id: String,
    val metadata: NoteMetadata,
    val content: String = "",
    val diagramsMd: String = "",
    val codeSnippetsMd: String = "",
    val isCustomNote: Boolean = false
)

data class HealthStatus(
    val ok: Boolean,
    val normalizedUrl: String,
    val message: String
)

data class SavedSession(
    val baseUrl: String,
    val token: String
)

class ApiException(
    val statusCode: Int,
    override val message: String,
    cause: Throwable? = null
) : IOException(message, cause) {
    val isUnauthorized: Boolean get() = statusCode == 401
}
