package com.williamsfyi.post.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.williamsfyi.post.data.AppPrefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Turns instant mail back on after a restart (unless Settings → Start when the phone starts is off) or an app
 * update (both may start a foreground service).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_MY_PACKAGE_REPLACED -> InstantMailService.start(context)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_LOCKED_BOOT_COMPLETED -> {
                val done = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        // Before the first unlock the settings can't be read yet: leave it to BOOT_COMPLETED.
                        val start = runCatching { AppPrefs.get(context).current().startAtBoot }.getOrNull()
                        if (start == true) InstantMailService.start(context)
                    } finally {
                        done.finish()
                    }
                }
            }
        }
    }
}
