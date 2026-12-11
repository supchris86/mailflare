package com.williamsfyi.mailflare.notify

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.ui.notification.EmailNotification

/**
 * The buttons on a mail notification. The change is made offline-first through Ltt.rs (it syncs
 * as soon as there's a connection), then the notification goes away.
 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val accountId = intent.getLongExtra("account", -1)
        val threadId = intent.getStringExtra("thread") ?: return
        val tag = intent.getStringExtra("tag") ?: return
        if (accountId < 0) return
        val repo = LttrsRepository(context.applicationContext as Application, accountId)
        when (intent.getStringExtra("action")) {
            "archive" -> repo.archive(listOf(threadId))
            "delete" -> repo.moveToTrash(listOf(threadId))
            "read" -> repo.markRead(listOf(threadId))
        }
        runCatching { EmailNotification.cancel(context, EmailNotification.Tag.parse(tag)) }
    }
}
