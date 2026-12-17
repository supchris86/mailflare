package com.williamsfyi.post.security

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * App lock: Post asks for the phone's fingerprint, face or other biometrics before it shows any mail, with the
 * phone's own PIN, pattern or password as the fallback (so a wet finger never locks anyone out of their mail).
 * Everything goes through Android's own prompt: Post never sees a fingerprint, a face or the PIN.
 */
object AppLock {
    private const val ALLOWED = BIOMETRIC_WEAK or DEVICE_CREDENTIAL

    /** Android's prompt is up (it can stop and start Post's activity, which mustn't count as leaving the app). */
    @Volatile var prompting = false
        private set

    /** Can this phone lock Post? null if so; otherwise why not, in words for Settings. */
    fun unavailable(context: Context): String? = when (BiometricManager.from(context).canAuthenticate(ALLOWED)) {
        BiometricManager.BIOMETRIC_SUCCESS -> null
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "Set up a fingerprint, face or screen lock in your phone's settings first."
        BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE, BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE ->
            "Set up a screen lock (PIN, pattern or password) in your phone's settings first."
        BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "Your phone needs a security update before it can do this."
        else -> "This phone can't lock apps with a fingerprint, face or screen lock."
    }

    /** Shows Android's prompt. [onDone] gets true once the person is confirmed, false if they cancel or it fails. */
    fun ask(activity: FragmentActivity, title: String, subtitle: String, onDone: (Boolean) -> Unit) {
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { prompting = false; onDone(true) }
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) { prompting = false; onDone(false) }
            // A finger that isn't recognised: the prompt stays up and says so; nothing to do here.
            override fun onAuthenticationFailed() {}
        })
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(ALLOWED)
            .setConfirmationRequired(false)
            .build()
        prompting = true
        prompt.authenticate(info)
    }
}
