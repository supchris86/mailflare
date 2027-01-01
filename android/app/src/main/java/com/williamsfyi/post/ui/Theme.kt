package com.williamsfyi.post.ui

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

// Mailflare's own colours (a warm flame orange), used when dynamic colour is off or unavailable.
internal val Light = lightColorScheme(
    primary = Color(0xFFA33A0B), onPrimary = Color.White,
    primaryContainer = Color(0xFFFFDBCE), onPrimaryContainer = Color(0xFF380D00),
    secondary = Color(0xFF77574A), onSecondary = Color.White,
    secondaryContainer = Color(0xFFFFDBCE), onSecondaryContainer = Color(0xFF2C160C),
    tertiary = Color(0xFF6A5E2F), onTertiary = Color.White,
    tertiaryContainer = Color(0xFFF3E2A7), onTertiaryContainer = Color(0xFF221B00),
    background = Color(0xFFFFF8F6), onBackground = Color(0xFF231915),
    surface = Color(0xFFFFF8F6), onSurface = Color(0xFF231915),
    surfaceVariant = Color(0xFFF5DED6), onSurfaceVariant = Color(0xFF53433E),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFFFF1EC),
    surfaceContainer = Color(0xFFFCEAE4), surfaceContainerHigh = Color(0xFFF6E5DE),
    surfaceContainerHighest = Color(0xFFF0DFD9),
    outline = Color(0xFF85736D), outlineVariant = Color(0xFFD8C2BA),
    error = Color(0xFFBA1A1A), errorContainer = Color(0xFFFFDAD6),
)

internal val Dark = darkColorScheme(
    primary = Color(0xFFFFB599), onPrimary = Color(0xFF5A1B00),
    primaryContainer = Color(0xFF802A00), onPrimaryContainer = Color(0xFFFFDBCE),
    secondary = Color(0xFFE7BEAD), onSecondary = Color(0xFF442A1F),
    secondaryContainer = Color(0xFF5D4034), onSecondaryContainer = Color(0xFFFFDBCE),
    tertiary = Color(0xFFD6C68D), onTertiary = Color(0xFF3A3005),
    tertiaryContainer = Color(0xFF51461A), onTertiaryContainer = Color(0xFFF3E2A7),
    background = Color(0xFF1A110E), onBackground = Color(0xFFF1DFD9),
    surface = Color(0xFF1A110E), onSurface = Color(0xFFF1DFD9),
    surfaceVariant = Color(0xFF53433E), onSurfaceVariant = Color(0xFFD8C2BA),
    surfaceContainerLowest = Color(0xFF140C09), surfaceContainerLow = Color(0xFF231915),
    surfaceContainer = Color(0xFF271D19), surfaceContainerHigh = Color(0xFF322823),
    surfaceContainerHighest = Color(0xFF3D322D),
    outline = Color(0xFFA08D86), outlineVariant = Color(0xFF53433E),
    error = Color(0xFFFFB4AB), errorContainer = Color(0xFF93000A),
)

enum class ThemeMode { SYSTEM, LIGHT, DARK }

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PostTheme(
    mode: ThemeMode = ThemeMode.SYSTEM,
    dynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val dark = when (mode) {
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
        ThemeMode.LIGHT -> false
        ThemeMode.DARK -> true
    }
    val context = LocalContext.current
    val scheme: ColorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
            if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        dark -> Dark
        else -> Light
    }
    MaterialExpressiveTheme(
        colorScheme = scheme,
        motionScheme = MotionScheme.expressive(),
        typography = PostTypography,
        content = content,
    )
}
