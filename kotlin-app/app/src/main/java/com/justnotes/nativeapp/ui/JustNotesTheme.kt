package com.justnotes.nativeapp.ui

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat

enum class AppThemeMode(val key: String, val label: String, val swatch: Color) {
    SAGE("sage", "Sage", Color(0xFFEFF4EF)),
    BLUSH("blush", "Blush", Color(0xFFFBE7D9)),
    NIGHT("night", "Night", Color(0xFF151E23));

    companion object {
        fun fromKey(key: String): AppThemeMode =
            entries.firstOrNull { it.key.equals(key, ignoreCase = true) } ?: SAGE
    }
}

@Immutable
data class JustNotesExtendedColors(
    val backdrop: Color,
    val sage: Color,
    val sageDeep: Color,
    val peach: Color,
    val peachSoft: Color,
    val ivory: Color,
    val navy: Color,
    val teal: Color,
    val tealSoft: Color,
    val inkMuted: Color,
    val line: Color,
    val isDark: Boolean
)

private val SageExtended = JustNotesExtendedColors(
    backdrop = Color(0xFFEFE2D8),
    sage = Color(0xFFEFF4EF),
    sageDeep = Color(0xFFE4EDE5),
    peach = Color(0xFFFBE7D9),
    peachSoft = Color(0xFFFDF2EA),
    ivory = Color(0xFFFCFAF6),
    navy = Color(0xFF0E2430),
    teal = Color(0xFF2D7A72),
    tealSoft = Color(0xFFD7EAE6),
    inkMuted = Color(0xFF6C7A7C),
    line = Color(0x1C0E2430),
    isDark = false
)

private val BlushExtended = JustNotesExtendedColors(
    backdrop = Color(0xFFE6EBE5),
    sage = Color(0xFFFDF4ED),
    sageDeep = Color(0xFFF6E7DC),
    peach = Color(0xFFE7EFE9),
    peachSoft = Color(0xFFF1F6F2),
    ivory = Color(0xFFFFFCF9),
    navy = Color(0xFF142A32),
    teal = Color(0xFF2D7A72),
    tealSoft = Color(0xFFD7EAE6),
    inkMuted = Color(0xFF757977),
    line = Color(0x1C142A32),
    isDark = false
)

private val NightExtended = JustNotesExtendedColors(
    backdrop = Color(0xFF0D1418),
    sage = Color(0xFF151E23),
    sageDeep = Color(0xFF1B272D),
    peach = Color(0xFF1E262B),
    peachSoft = Color(0xFF262F35),
    ivory = Color(0xFF1B272D),
    navy = Color(0xFFE8E2D8),
    teal = Color(0xFF62B8AE),
    tealSoft = Color(0xFF1F3C39),
    inkMuted = Color(0xFF849391),
    line = Color(0x21E8E2D8),
    isDark = true
)

private val SageScheme = lightColorScheme(
    primary = Color(0xFF0E2430),
    onPrimary = Color(0xFFFCFAF6),
    primaryContainer = Color(0xFFD7EAE6),
    onPrimaryContainer = Color(0xFF0E2430),
    secondary = Color(0xFF2D7A72),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFFCFAF6),
    onSecondaryContainer = Color(0xFF0E2430),
    tertiary = Color(0xFFA96D54),
    tertiaryContainer = Color(0xFFFBE7D9),
    onTertiaryContainer = Color(0xFF3D2116),
    background = Color(0xFFEFF4EF),
    onBackground = Color(0xFF0E2430),
    surface = Color(0xFFFCFAF6),
    onSurface = Color(0xFF0E2430),
    surfaceVariant = Color(0xFFE4EDE5),
    onSurfaceVariant = Color(0xFF415258),
    outline = Color(0x330E2430),
    outlineVariant = Color(0x1C0E2430),
    error = Color(0xFFA6342F),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFF9DEDC),
    onErrorContainer = Color(0xFF5C1613)
)

private val BlushScheme = lightColorScheme(
    primary = Color(0xFF142A32),
    onPrimary = Color(0xFFFFFCF9),
    primaryContainer = Color(0xFFFBE2D0),
    onPrimaryContainer = Color(0xFF2E180C),
    secondary = Color(0xFF2D7A72),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFFFFCF9),
    onSecondaryContainer = Color(0xFF142A32),
    tertiary = Color(0xFFA96D54),
    tertiaryContainer = Color(0xFFD7EAE6),
    onTertiaryContainer = Color(0xFF142A32),
    background = Color(0xFFFDF4ED),
    onBackground = Color(0xFF142A32),
    surface = Color(0xFFFFFCF9),
    onSurface = Color(0xFF142A32),
    surfaceVariant = Color(0xFFF6E7DC),
    onSurfaceVariant = Color(0xFF4E5656),
    outline = Color(0x33142A32),
    outlineVariant = Color(0x1C142A32),
    error = Color(0xFFA6342F),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFF9DEDC),
    onErrorContainer = Color(0xFF5C1613)
)

private val NightScheme = darkColorScheme(
    primary = Color(0xFF62B8AE),
    onPrimary = Color(0xFF0B1F1D),
    primaryContainer = Color(0xFF1F3C39),
    onPrimaryContainer = Color(0xFFD7EAE6),
    secondary = Color(0xFFE2B89A),
    onSecondary = Color(0xFF261810),
    secondaryContainer = Color(0xFF243138),
    onSecondaryContainer = Color(0xFFEEF2EE),
    tertiary = Color(0xFFE2B89A),
    tertiaryContainer = Color(0xFF382C26),
    onTertiaryContainer = Color(0xFFF3DDD0),
    background = Color(0xFF151E23),
    onBackground = Color(0xFFEEF2EE),
    surface = Color(0xFF1B272D),
    onSurface = Color(0xFFEEF2EE),
    surfaceVariant = Color(0xFF263238),
    onSurfaceVariant = Color(0xFFB6C2C0),
    outline = Color(0x38E8E2D8),
    outlineVariant = Color(0x1CE8E2D8),
    error = Color(0xFFF2A7A1),
    onError = Color(0xFF4A1210),
    errorContainer = Color(0xFF541F1C),
    onErrorContainer = Color(0xFFF9DEDC)
)

private val JustNotesTypography = Typography(
    displaySmall = TextStyle(
        fontFamily = FontFamily.Serif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 34.sp,
        lineHeight = 40.sp,
        letterSpacing = (-0.5).sp
    ),
    headlineLarge = TextStyle(
        fontFamily = FontFamily.Serif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 30.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.3).sp
    ),
    headlineMedium = TextStyle(
        fontFamily = FontFamily.Serif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.2).sp
    ),
    headlineSmall = TextStyle(
        fontFamily = FontFamily.Serif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 21.sp,
        lineHeight = 27.sp
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 19.sp,
        lineHeight = 24.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 16.sp,
        lineHeight = 24.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.5.sp,
        lineHeight = 17.sp
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        letterSpacing = 0.1.sp
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 11.5.sp,
        lineHeight = 15.sp,
        letterSpacing = 0.35.sp
    )
)

val LocalJustNotesColors = staticCompositionLocalOf { SageExtended }

object JustNotesPalette {
    val extended: JustNotesExtendedColors
        @Composable get() = LocalJustNotesColors.current
}

@Composable
fun JustNotesTheme(
    mode: AppThemeMode = AppThemeMode.SAGE,
    content: @Composable () -> Unit
) {
    val colorScheme = when (mode) {
        AppThemeMode.SAGE -> SageScheme
        AppThemeMode.BLUSH -> BlushScheme
        AppThemeMode.NIGHT -> NightScheme
    }
    val extended = when (mode) {
        AppThemeMode.SAGE -> SageExtended
        AppThemeMode.BLUSH -> BlushExtended
        AppThemeMode.NIGHT -> NightExtended
    }

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            val insetsController = WindowCompat.getInsetsController(window, view)
            insetsController.isAppearanceLightStatusBars = !extended.isDark
            insetsController.isAppearanceLightNavigationBars = !extended.isDark
        }
    }

    CompositionLocalProvider(LocalJustNotesColors provides extended) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = JustNotesTypography,
            content = content
        )
    }
}
