@file:OptIn(androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package com.williamsfyi.post.ui

import androidx.compose.material3.Typography
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import rs.ltt.android.R

/**
 * Google Sans Flex, the typeface of Pixel phones (SIL Open Font License 1.1, res/font), so the Post apps look the
 * same as the phone's own apps on every Android phone. Four weights, made from the variable font at its default
 * width, optical size and roundness.
 */
val GoogleSansFlex = FontFamily(
    Font(R.font.google_sans_flex_regular, FontWeight.Normal),
    Font(R.font.google_sans_flex_medium, FontWeight.Medium),
    Font(R.font.google_sans_flex_semibold, FontWeight.SemiBold),
    Font(R.font.google_sans_flex_bold, FontWeight.Bold),
)

/** Material 3's type scale (and its emphasized styles) in Google Sans Flex. */
val PostTypography: Typography = Typography().withFont(GoogleSansFlex)

private fun Typography.withFont(f: FontFamily) = copy(
    displayLarge = displayLarge.copy(fontFamily = f),
    displayLargeEmphasized = displayLargeEmphasized.copy(fontFamily = f),
    displayMedium = displayMedium.copy(fontFamily = f),
    displayMediumEmphasized = displayMediumEmphasized.copy(fontFamily = f),
    displaySmall = displaySmall.copy(fontFamily = f),
    displaySmallEmphasized = displaySmallEmphasized.copy(fontFamily = f),
    headlineLarge = headlineLarge.copy(fontFamily = f),
    headlineLargeEmphasized = headlineLargeEmphasized.copy(fontFamily = f),
    headlineMedium = headlineMedium.copy(fontFamily = f),
    headlineMediumEmphasized = headlineMediumEmphasized.copy(fontFamily = f),
    headlineSmall = headlineSmall.copy(fontFamily = f),
    headlineSmallEmphasized = headlineSmallEmphasized.copy(fontFamily = f),
    titleLarge = titleLarge.copy(fontFamily = f),
    titleLargeEmphasized = titleLargeEmphasized.copy(fontFamily = f),
    titleMedium = titleMedium.copy(fontFamily = f),
    titleMediumEmphasized = titleMediumEmphasized.copy(fontFamily = f),
    titleSmall = titleSmall.copy(fontFamily = f),
    titleSmallEmphasized = titleSmallEmphasized.copy(fontFamily = f),
    bodyLarge = bodyLarge.copy(fontFamily = f),
    bodyLargeEmphasized = bodyLargeEmphasized.copy(fontFamily = f),
    bodyMedium = bodyMedium.copy(fontFamily = f),
    bodyMediumEmphasized = bodyMediumEmphasized.copy(fontFamily = f),
    bodySmall = bodySmall.copy(fontFamily = f),
    bodySmallEmphasized = bodySmallEmphasized.copy(fontFamily = f),
    labelLarge = labelLarge.copy(fontFamily = f),
    labelLargeEmphasized = labelLargeEmphasized.copy(fontFamily = f),
    labelMedium = labelMedium.copy(fontFamily = f),
    labelMediumEmphasized = labelMediumEmphasized.copy(fontFamily = f),
    labelSmall = labelSmall.copy(fontFamily = f),
    labelSmallEmphasized = labelSmallEmphasized.copy(fontFamily = f),
)
