package com.justnotes.nativeapp.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val ForestColors = darkColorScheme(
    primary = Color(0xFF9AD9B1),
    onPrimary = Color(0xFF073923),
    secondary = Color(0xFFC5D9C9),
    background = Color(0xFF101713),
    surface = Color(0xFF19221C),
    surfaceVariant = Color(0xFF26332A),
    onBackground = Color(0xFFE7EEE8),
    onSurface = Color(0xFFE7EEE8),
    onSurfaceVariant = Color(0xFFB7C7BA),
    error = Color(0xFFFFB4AB)
)

@Composable
fun JustNotesTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = ForestColors,
        content = content
    )
}
