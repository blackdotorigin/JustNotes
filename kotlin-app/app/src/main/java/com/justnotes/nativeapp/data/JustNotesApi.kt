package com.justnotes.nativeapp.data

import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.lang.reflect.Type
import java.util.concurrent.TimeUnit

class JustNotesApi {
    private val gson = Gson()
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    suspend fun login(baseUrl: String, email: String, password: String): AuthResponse =
        request(baseUrl, "/api/auth/login", "POST", null, mapOf("email" to email, "password" to password))

    suspend fun register(
        baseUrl: String,
        email: String,
        password: String,
        displayName: String
    ): AuthResponse =
        request(
            baseUrl,
            "/api/auth/register",
            "POST",
            null,
            mapOf("email" to email, "password" to password, "display_name" to displayName)
        )

    suspend fun currentUser(baseUrl: String, token: String): UserResponse =
        request(baseUrl, "/api/auth/me", "GET", token)

    suspend fun listNotes(baseUrl: String, token: String): List<NoteSummary> =
        request(
            baseUrl,
            "/api/packs",
            "GET",
            token,
            responseType = object : TypeToken<List<NoteSummary>>() {}.type
        )

    suspend fun getNote(baseUrl: String, token: String, id: String): NoteDetail =
        request(baseUrl, "/api/packs/${id.encodePathSegment()}", "GET", token)

    suspend fun createNote(
        baseUrl: String,
        token: String,
        title: String,
        content: String
    ): NoteDetail =
        request(
            baseUrl,
            "/api/notes",
            "POST",
            token,
            CreateNoteRequest(title, content)
        )

    suspend fun updateNote(
        baseUrl: String,
        token: String,
        id: String,
        title: String,
        content: String
    ) {
        request<UpdateNoteResponse>(
            baseUrl,
            "/api/packs/${id.encodePathSegment()}",
            "PUT",
            token,
            UpdateNoteRequest(title = title, content = content)
        )
    }

    private suspend inline fun <reified T> request(
        baseUrl: String,
        path: String,
        method: String,
        token: String?,
        body: Any? = null,
        responseType: Type? = null
    ): T = withContext(Dispatchers.IO) {
        val normalizedBase = normalizeBaseUrl(baseUrl)
        val url = (normalizedBase + path).toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Enter a valid server URL.")
        val requestBody = body?.let { gson.toJson(it).toRequestBody(jsonMediaType) }
        val builder = Request.Builder().url(url)
        if (token != null) builder.header("Authorization", "Bearer $token")
        builder.method(method, requestBody)

        client.newCall(builder.build()).execute().use { response ->
            val responseText = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching {
                    gson.fromJson(responseText, ApiError::class.java)?.error
                }.getOrNull()
                throw IOException(message?.takeIf(String::isNotBlank) ?: "Request failed (${response.code}).")
            }
            if (responseText.isBlank()) throw IOException("The server returned an empty response.")
            try {
                gson.fromJson(responseText, responseType ?: T::class.java)
            } catch (error: Exception) {
                throw IOException("The server returned an unexpected response.", error)
            }
        }
    }

    private fun normalizeBaseUrl(raw: String): String {
        var value = raw.trim().trimEnd('/')
        if (value.isBlank()) throw IllegalArgumentException("Enter your JustNotes server URL.")
        if (!value.startsWith("http://", true) && !value.startsWith("https://", true)) {
            val localHost = value.startsWith("localhost", true) ||
                value.startsWith("127.0.0.1") ||
                value.startsWith("10.0.2.2")
            value = "${if (localHost) "http" else "https"}://$value"
        }
        val parsed = value.toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Enter a valid server URL.")
        if (parsed.scheme == "http" &&
            parsed.host !in setOf("localhost", "127.0.0.1", "10.0.2.2")
        ) {
            throw IllegalArgumentException("Use HTTPS for remote servers. HTTP is allowed only for local development.")
        }
        return value.removeSuffix("/api")
    }

    private fun String.encodePathSegment(): String =
        java.net.URLEncoder.encode(this, Charsets.UTF_8.name()).replace("+", "%20")
}
