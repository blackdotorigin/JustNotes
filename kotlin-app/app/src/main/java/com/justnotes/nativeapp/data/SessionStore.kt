package com.justnotes.nativeapp.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first

private val Context.sessionDataStore by preferencesDataStore(name = "justnotes_session")

class SessionStore(private val context: Context) {
    private val baseUrlKey = stringPreferencesKey("api_base_url")
    private val tokenKey = stringPreferencesKey("auth_token")

    suspend fun read(): SavedSession? {
        val preferences = context.sessionDataStore.data.first()
        val token = preferences[tokenKey] ?: return null
        val baseUrl = preferences[baseUrlKey] ?: return null
        return SavedSession(baseUrl, token)
    }

    suspend fun save(baseUrl: String, token: String) {
        context.sessionDataStore.edit { preferences ->
            preferences[baseUrlKey] = baseUrl
            preferences[tokenKey] = token
        }
    }

    suspend fun clear() {
        context.sessionDataStore.edit { preferences ->
            preferences.remove(tokenKey)
        }
    }

    suspend fun lastBaseUrl(): String =
        context.sessionDataStore.data.first()[baseUrlKey] ?: DEFAULT_API_BASE_URL

    companion object {
        const val DEFAULT_API_BASE_URL = "https://justnotes-0a1s.onrender.com"
    }
}
