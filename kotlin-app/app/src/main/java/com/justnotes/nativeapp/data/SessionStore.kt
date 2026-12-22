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
    private val themeKey = stringPreferencesKey("theme_mode")

    suspend fun read(): SavedSession? {
        val preferences = context.sessionDataStore.data.first()
        val token = preferences[tokenKey]?.takeIf(String::isNotBlank) ?: return null
        val baseUrl = preferences[baseUrlKey]?.takeIf(String::isNotBlank) ?: DEFAULT_API_BASE_URL
        return SavedSession(baseUrl, token)
    }

    suspend fun save(baseUrl: String, token: String) {
        context.sessionDataStore.edit { preferences ->
            preferences[baseUrlKey] = baseUrl
            preferences[tokenKey] = token
        }
    }

    suspend fun saveBaseUrl(baseUrl: String) {
        context.sessionDataStore.edit { preferences ->
            preferences[baseUrlKey] = baseUrl
        }
    }

    suspend fun clear() {
        context.sessionDataStore.edit { preferences ->
            preferences.remove(tokenKey)
        }
    }

    suspend fun lastBaseUrl(): String =
        context.sessionDataStore.data.first()[baseUrlKey]?.takeIf(String::isNotBlank)
            ?: DEFAULT_API_BASE_URL

    suspend fun readTheme(): String =
        context.sessionDataStore.data.first()[themeKey] ?: "sage"

    suspend fun saveTheme(theme: String) {
        context.sessionDataStore.edit { preferences ->
            preferences[themeKey] = theme
        }
    }

    companion object {
        const val DEFAULT_API_BASE_URL = "https://justnotes-0a1s.onrender.com"
    }
}
