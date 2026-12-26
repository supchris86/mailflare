package com.williamsfyi.post.home

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import android.view.View

/**
 * Strong, clear haptics for swiping a conversation away: a tick as the swipe starts, a heavy click when it passes the
 * point where letting go archives or deletes (a lighter one if you pull back), and a firm thud when it's done.
 */
class SwipeHaptics(context: Context, private val view: View) {
    private val vibrator: Vibrator? = runCatching {
        if (Build.VERSION.SDK_INT >= 31) (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        else @Suppress("DEPRECATION") context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    }.getOrNull()?.takeIf { it.hasVibrator() }

    private fun primitives(vararg p: Pair<Int, Float>): Boolean {
        val v = vibrator ?: return false
        if (Build.VERSION.SDK_INT < 30 || !v.areAllPrimitivesSupported(*p.map { it.first }.toIntArray())) return false
        val c = VibrationEffect.startComposition()
        p.forEach { (id, scale) -> c.addPrimitive(id, scale) }
        v.vibrate(c.compose())
        return true
    }

    private fun predefined(effect: Int, fallback: Int) {
        val v = vibrator
        if (v != null && Build.VERSION.SDK_INT >= 29) v.vibrate(VibrationEffect.createPredefined(effect))
        else view.performHapticFeedback(fallback, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING)
    }

    /** The row starts moving. */
    fun start() {
        if (!primitives(VibrationEffect.Composition.PRIMITIVE_TICK to 0.6f)) predefined(VibrationEffect.EFFECT_TICK, HapticFeedbackConstants.CLOCK_TICK)
    }

    /** Past the point of no return: letting go now archives or deletes. */
    fun armed() {
        if (!primitives(VibrationEffect.Composition.PRIMITIVE_CLICK to 1f)) predefined(VibrationEffect.EFFECT_HEAVY_CLICK, HapticFeedbackConstants.LONG_PRESS)
    }

    /** Pulled back before letting go. */
    fun disarmed() {
        if (!primitives(VibrationEffect.Composition.PRIMITIVE_LOW_TICK to 0.8f)) predefined(VibrationEffect.EFFECT_TICK, HapticFeedbackConstants.CLOCK_TICK)
    }

    /** Let go: archived or deleted. */
    fun done() {
        if (!primitives(VibrationEffect.Composition.PRIMITIVE_THUD to 1f, VibrationEffect.Composition.PRIMITIVE_CLICK to 0.7f)) {
            predefined(VibrationEffect.EFFECT_DOUBLE_CLICK, HapticFeedbackConstants.LONG_PRESS)
        }
    }
}
