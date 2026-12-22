package com.justnotes.nativeapp.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/**
 * Pure Android `org.json` + OkHttp API client for JustNotes.
 *
 * Avoids reflection/Gson type-erasure surprises, disables automatic redirect
 * downgrades on POST/PUT requests, handles Render cold-start timeouts, and
 * surfaces clear diagnostics instead of hiding failures behind a generic message.
 */
class JustNotesApi {
    private val jsonMediaType = "application/json".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    fun normalizeBaseUrl(raw: String): String {
        var value = raw.trim()
        if (value.isBlank()) {
            throw IllegalArgumentException("Enter your JustNotes server URL.")
        }

        // Remove accidental quotes or whitespace pasted with a URL
        value = value.trim('"', '\'', ' ')
        if (!value.startsWith("http://", ignoreCase = true) &&
            !value.startsWith("https://", ignoreCase = true)
        ) {
            val localHost = value.startsWith("localhost", ignoreCase = true) ||
                value.startsWith("127.0.0.1") ||
                value.startsWith("10.0.2.2")
            value = "${if (localHost) "http" else "https"}://$value"
        }

        val parsed = value.toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Enter a valid server URL (e.g. https://justnotes-0a1s.onrender.com).")

        if (parsed.scheme == "http" &&
            parsed.host !in LOCAL_CLEARTEXT_HOSTS
        ) {
            throw IllegalArgumentException(
                "Use HTTPS for remote servers. HTTP is allowed only for localhost, 127.0.0.1, or 10.0.2.2."
            )
        }

        // Strip trailing slashes and common pasted sub-paths like /api, /api/auth/login, /login, /register
        var cleanedPath = parsed.encodedPath.trimEnd('/')
        val apiIdx = cleanedPath.indexOf("/api/", ignoreCase = true)
        if (apiIdx >= 0) {
            cleanedPath = cleanedPath.substring(0, apiIdx)
        } else if (cleanedPath.endsWith("/api", ignoreCase = true)) {
            cleanedPath = cleanedPath.dropLast(4)
        } else if (
            cleanedPath.endsWith("/login", ignoreCase = true) ||
            cleanedPath.endsWith("/register", ignoreCase = true)
        ) {
            cleanedPath = cleanedPath.substringBeforeLast('/')
        }
        cleanedPath = cleanedPath.trimEnd('/')

        val base = parsed.newBuilder()
            .encodedPath(if (cleanedPath.isEmpty()) "/" else "$cleanedPath/")
            .query(null)
            .fragment(null)
            .build()
            .toString()
            .trimEnd('/')

        return base
    }

    suspend fun health(baseUrl: String): HealthStatus = withContext(Dispatchers.IO) {
        val normalized = normalizeBaseUrl(baseUrl)
        val url = buildUrl(normalized, listOf("api", "health"))
        val json = executeJsonObject(url, method = "GET", token = null, payload = null)
        val status = json.optString("status", "")
        if (status.equals("ok", ignoreCase = true)) {
            HealthStatus(ok = true, normalizedUrl = normalized, message = "Connected to server")
        } else {
            HealthStatus(ok = false, normalizedUrl = normalized, message = "Unexpected health status: ${status.ifBlank { "empty" }}")
        }
    }

    suspend fun login(baseUrl: String, email: String, password: String): AuthResponse =
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "auth", "login"))
            val body = JSONObject()
                .put("email", email.trim())
                .put("password", password)
            val json = executeJsonObject(url, method = "POST", token = null, payload = body)
            parseAuthResponse(json)
        }

    suspend fun register(
        baseUrl: String,
        email: String,
        password: String,
        displayName: String
    ): AuthResponse = withContext(Dispatchers.IO) {
        val normalized = normalizeBaseUrl(baseUrl)
        val url = buildUrl(normalized, listOf("api", "auth", "register"))
        val body = JSONObject()
            .put("email", email.trim())
            .put("password", password)
        if (displayName.isNotBlank()) {
            body.put("display_name", displayName.trim())
        }
        val json = executeJsonObject(url, method = "POST", token = null, payload = body)
        parseAuthResponse(json)
    }

    suspend fun logout(baseUrl: String, token: String) {
        withContext(Dispatchers.IO) {
            runCatching {
                val normalized = normalizeBaseUrl(baseUrl)
                val url = buildUrl(normalized, listOf("api", "auth", "logout"))
                executeRaw(url, method = "POST", token = token, payload = JSONObject())
            }
        }
    }

    suspend fun currentUser(baseUrl: String, token: String): User = withContext(Dispatchers.IO) {
        val normalized = normalizeBaseUrl(baseUrl)
        val url = buildUrl(normalized, listOf("api", "auth", "me"))
        val json = executeJsonObject(url, method = "GET", token = token, payload = null)
        val userObj = json.optJSONObject("user")
            ?: throw ApiException(200, "Server response is missing user profile data.")
        parseUser(userObj)
    }

    suspend fun listNotes(baseUrl: String, token: String): List<NoteSummary> =
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "packs"))
            val array = executeJsonArray(url, method = "GET", token = token)
            parseNoteSummaryList(array)
        }

    suspend fun searchNotes(baseUrl: String, token: String, query: String): List<NoteSummary> =
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "search"), mapOf("q" to query.trim()))
            val array = executeJsonArray(url, method = "GET", token = token)
            parseNoteSummaryList(array)
        }

    suspend fun getNote(baseUrl: String, token: String, id: String): NoteDetail =
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "packs", id))
            val json = executeJsonObject(url, method = "GET", token = token, payload = null)
            parseNoteDetail(json, fallbackId = id)
        }

    suspend fun createNote(
        baseUrl: String,
        token: String,
        title: String,
        content: String
    ): NoteDetail = withContext(Dispatchers.IO) {
        val normalized = normalizeBaseUrl(baseUrl)
        val url = buildUrl(normalized, listOf("api", "notes"))
        val body = JSONObject()
            .put("title", title)
            .put("content", content)
        val json = executeJsonObject(url, method = "POST", token = token, payload = body)
        parseNoteDetail(json, fallbackId = "")
    }

    suspend fun updateNote(
        baseUrl: String,
        token: String,
        id: String,
        title: String,
        content: String
    ) {
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "packs", id))
            val body = JSONObject()
                .put("section", "notes")
                .put("title", title)
                .put("content", content)
            executeJsonObject(url, method = "PUT", token = token, payload = body)
        }
    }

    suspend fun deleteNote(baseUrl: String, token: String, id: String) {
        withContext(Dispatchers.IO) {
            val normalized = normalizeBaseUrl(baseUrl)
            val url = buildUrl(normalized, listOf("api", "packs", id))
            executeJsonObject(url, method = "DELETE", token = token, payload = null)
        }
    }

    private fun buildUrl(
        baseUrl: String,
        segments: List<String>,
        query: Map<String, String> = emptyMap()
    ): HttpUrl {
        val parsed = baseUrl.toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Enter a valid server URL.")
        val builder = parsed.newBuilder()
        for (segment in segments) {
            builder.addPathSegment(segment)
        }
        for ((key, value) in query) {
            builder.addQueryParameter(key, value)
        }
        return builder.build()
    }

    private fun executeJsonObject(
        url: HttpUrl,
        method: String,
        token: String?,
        payload: JSONObject?
    ): JSONObject {
        val raw = executeRaw(url, method, token, payload)
        return try {
            JSONObject(raw.body)
        } catch (error: JSONException) {
            throw ApiException(
                raw.code,
                buildUnexpectedJsonMessage(raw.code, raw.contentType, raw.body),
                error
            )
        }
    }

    private fun executeJsonArray(
        url: HttpUrl,
        method: String,
        token: String?
    ): JSONArray {
        val raw = executeRaw(url, method, token, null)
        return try {
            JSONArray(raw.body)
        } catch (error: JSONException) {
            throw ApiException(
                raw.code,
                buildUnexpectedJsonMessage(raw.code, raw.contentType, raw.body),
                error
            )
        }
    }

    private data class RawResponse(
        val code: Int,
        val contentType: String,
        val body: String
    )

    private fun executeRaw(
        initialUrl: HttpUrl,
        method: String,
        token: String?,
        payload: JSONObject?,
        redirectsLeft: Int = 3
    ): RawResponse {
        val requestBody = when {
            payload != null -> payload.toString().toRequestBody(jsonMediaType)
            method == "POST" || method == "PUT" || method == "PATCH" ->
                "{}".toRequestBody(jsonMediaType)
            else -> null
        }

        val builder = Request.Builder()
            .url(initialUrl)
            .header("Accept", "application/json")
            .method(method, requestBody)
        if (!token.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $token")
        }

        val response = try {
            client.newCall(builder.build()).execute()
        } catch (error: UnknownHostException) {
            throw ApiException(0, "Cannot find server '${initialUrl.host}'. Check the URL and your internet connection.", error)
        } catch (error: SocketTimeoutException) {
            throw ApiException(0, "Server timed out. If it's on Render free tier, it may still be waking up — try again in a few seconds.", error)
        } catch (error: ConnectException) {
            throw ApiException(0, "Could not connect to '${initialUrl.host}'. Make sure the server is running.", error)
        } catch (error: SSLException) {
            throw ApiException(0, "Secure HTTPS connection failed for '${initialUrl.host}'.", error)
        } catch (error: IOException) {
            throw ApiException(0, error.message?.takeIf(String::isNotBlank) ?: "Network error while contacting server.", error)
        }

        val redirectTarget = response.use { res ->
            val code = res.code
            val contentType = res.header("Content-Type").orEmpty()

            // Preserve HTTP method on redirects (avoid OkHttp silently converting POST -> GET).
            if (code in 301..308 && redirectsLeft > 0) {
                val location = res.header("Location")
                val target = if (!location.isNullOrBlank()) initialUrl.resolve(location) else null
                if (target != null && target.scheme == "https" && target.host.equals(initialUrl.host, ignoreCase = true)) {
                    return@use target
                }
                val locText = location ?: "unknown location"
                throw ApiException(code, "Server redirected to $locText. Update your server URL to that address.")
            }

            val body = res.body?.string().orEmpty()

            if (!res.isSuccessful) {
                val apiMessage = extractApiError(body)
                if (apiMessage != null) {
                    throw ApiException(code, apiMessage)
                }
                if (code == 502 || code == 503 || code == 504) {
                    throw ApiException(code, "Server is waking up or unavailable (HTTP $code). Please try again in a moment.")
                }
                if (looksLikeHtml(contentType, body)) {
                    throw ApiException(code, "Server returned an HTML error page (HTTP $code). Check your server URL.")
                }
                throw ApiException(code, "Request failed (HTTP $code).")
            }

            if (body.isBlank()) {
                throw ApiException(code, "The server returned an empty response (HTTP $code).")
            }

            if (looksLikeHtml(contentType, body)) {
                throw ApiException(
                    code,
                    "Server returned a web page instead of JSON (HTTP $code). Use your JustNotes root URL (e.g. https://justnotes-0a1s.onrender.com)."
                )
            }

            return RawResponse(code = code, contentType = contentType, body = body)
        }

        return executeRaw(redirectTarget, method, token, payload, redirectsLeft - 1)
    }

    private fun parseAuthResponse(json: JSONObject): AuthResponse {
        val token = json.optSafeString("token").trim()
        if (token.isEmpty()) {
            throw ApiException(200, "Server login response did not include an auth token.")
        }
        val userObj = json.optJSONObject("user")
            ?: throw ApiException(200, "Server login response did not include user details.")
        return AuthResponse(token = token, user = parseUser(userObj))
    }

    private fun parseUser(json: JSONObject): User {
        val id = json.optSafeString("id").trim()
        val email = json.optSafeString("email").trim()
        if (id.isEmpty() || email.isEmpty()) {
            throw ApiException(200, "Server returned an incomplete user profile.")
        }
        val displayName = json.optSafeString("display_name").trim()
            .ifBlank { email.substringBefore('@') }
        return User(
            id = id,
            email = email,
            displayName = displayName,
            role = json.optSafeString("role").ifBlank { "user" },
            isPro = json.optBoolean("is_pro", false),
            isActive = json.optBoolean("is_active", true)
        )
    }

    private fun parseNoteSummaryList(array: JSONArray): List<NoteSummary> {
        val items = ArrayList<NoteSummary>(array.length())
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val id = obj.optSafeString("video_id").trim()
            if (id.isEmpty()) continue
            val title = obj.optSafeString("title").ifBlank { "Untitled note" }
            items.add(
                NoteSummary(
                    id = id,
                    title = title,
                    channel = obj.optNullableString("channel"),
                    updatedAt = obj.optNullableString("processed_at"),
                    frameCount = obj.optInt("frame_count", 0),
                    durationSecs = obj.optDouble("duration_secs", 0.0).let { if (it.isNaN()) 0.0 else it },
                    isCustomNote = obj.optBoolean("is_custom_note", false)
                )
            )
        }
        return items
    }

    private fun parseNoteDetail(json: JSONObject, fallbackId: String): NoteDetail {
        val metaJson = json.optJSONObject("metadata")
        val id = metaJson?.optSafeString("video_id")?.trim().orEmpty().ifBlank { fallbackId }
        val metadata = NoteMetadata(
            id = id,
            title = metaJson?.optSafeString("title")?.trim().orEmpty(),
            channel = metaJson?.optNullableString("channel"),
            sourceUrl = metaJson?.optNullableString("source_url"),
            updatedAt = metaJson?.optNullableString("processed_at"),
            status = metaJson?.optNullableString("status")
        )
        return NoteDetail(
            id = id,
            metadata = metadata,
            content = json.optSafeString("notes_md"),
            diagramsMd = json.optSafeString("diagrams_md"),
            codeSnippetsMd = json.optSafeString("code_snippets_md"),
            isCustomNote = json.optBoolean("is_custom_note", false)
        )
    }

    private fun extractApiError(body: String): String? {
        if (body.isBlank()) return null
        return runCatching {
            JSONObject(body).optSafeString("error").trim().takeIf(String::isNotEmpty)
        }.getOrNull()
    }

    private fun looksLikeHtml(contentType: String, body: String): Boolean {
        val lowerType = contentType.lowercase()
        if (lowerType.contains("text/html") || lowerType.contains("application/xhtml")) {
            return true
        }
        val trimmed = body.trimStart()
        return trimmed.startsWith("<!doctype html", ignoreCase = true) ||
            trimmed.startsWith("<html", ignoreCase = true)
    }

    private fun buildUnexpectedJsonMessage(code: Int, contentType: String, body: String): String {
        val ct = contentType.substringBefore(';').ifBlank { "unknown type" }
        val preview = body.trim().replace(Regex("\\s+"), " ").take(80)
        return if (preview.isNotEmpty()) {
            "Unexpected server response (HTTP $code, $ct): $preview"
        } else {
            "Unexpected server response (HTTP $code, $ct)."
        }
    }

    private fun JSONObject.optSafeString(key: String): String {
        if (!has(key) || isNull(key)) return ""
        return optString(key, "")
    }

    private fun JSONObject.optNullableString(key: String): String? {
        if (!has(key) || isNull(key)) return null
        return optString(key, "").takeIf(String::isNotBlank)
    }

    companion object {
        private val LOCAL_CLEARTEXT_HOSTS = setOf("localhost", "127.0.0.1", "10.0.2.2")
    }
}
