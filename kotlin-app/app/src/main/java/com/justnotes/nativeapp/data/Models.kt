package com.justnotes.nativeapp.data

import com.google.gson.annotations.SerializedName

data class User(
    val id: String,
    val email: String,
    @SerializedName("display_name") val displayName: String
)

data class AuthResponse(
    val token: String,
    val user: User
)

data class UserResponse(val user: User)

data class NoteSummary(
    @SerializedName("video_id") val id: String,
    val title: String,
    val channel: String? = null,
    @SerializedName("processed_at") val updatedAt: String? = null,
    @SerializedName("is_custom_note") val isCustomNote: Boolean = false
)

data class NoteMetadata(val title: String? = null)

data class NoteDetail(
    val metadata: NoteMetadata? = null,
    @SerializedName("notes_md") val content: String = ""
)

data class CreateNoteRequest(val title: String, val content: String)

data class UpdateNoteRequest(
    val section: String = "notes",
    val content: String,
    val title: String
)

data class UpdateNoteResponse(val status: String)

data class ApiError(val error: String? = null)

data class SavedSession(val baseUrl: String, val token: String)
