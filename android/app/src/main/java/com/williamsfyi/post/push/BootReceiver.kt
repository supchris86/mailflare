package com.williamsfyi.post.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Turns instant mail back on after a restart or an app update (both may start a foreground service). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_LOCKED_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED ->
                InstantMailService.start(context)
        }
    }
}
