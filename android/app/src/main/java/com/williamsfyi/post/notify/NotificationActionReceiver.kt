package com.williamsfyi.post.notify

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.core.app.RemoteInput
import com.williamsfyi.post.push.QuickReply
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.ui.notification.EmailNotification

/**
 * The buttons on a mail notification: Archive, Delete, Mark read and an inline Reply. Changes are
 * made offline-first through Ltt.rs (they sync as soon as there's a connection), then the
 * notification goes away.
 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as Application
        val accountId = intent.getLongExtra("account", -1)
        val threadId = intent.getStringExtra("thread") ?: return
        val tag = intent.getStringExtra("tag") ?: return
        if (accountId < 0) return
        val repo = LttrsRepository(app, accountId)
        when (val action = intent.getStringExtra("action")) {
            "archive", "delete" -> {
                if (action == "archive") repo.archive(listOf(threadId)) else repo.moveToTrash(listOf(threadId))
                // Like Sterna: the notification turns into "Archived · Undo" for a few seconds.
                if (showUndo(context, intent, accountId, threadId, tag, if (action == "archive") "Archived" else "Moved to Trash")) return
            }
            "undo" -> {
                repo.moveToInbox(listOf(threadId))
                runCatching { context.getSystemService(android.app.NotificationManager::class.java).cancel(tag, EmailNotification.ID) }
                return
            }
            "read" -> repo.markRead(listOf(threadId))
            "reply" -> {
                val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence("reply")?.toString().orEmpty()
                val emailId = intent.getStringExtra("email") ?: return
                val pending = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    val ok = runCatching { QuickReply.send(app, accountId, emailId, threadId, text) }.getOrDefault(false)
                    runCatching { EmailNotification.cancel(context, EmailNotification.Tag.parse(tag)) }
                    launch(Dispatchers.Main) {
                        Toast.makeText(context, if (ok) "Reply sent" else "Couldn't send the reply. Open the message to try again.", Toast.LENGTH_SHORT).show()
                    }
                    pending.finish()
                }
                return
            }
        }
        runCatching { EmailNotification.cancel(context, EmailNotification.Tag.parse(tag)) }
    }

    private fun showUndo(context: Context, intent: Intent, accountId: Long, threadId: String, tag: String, text: String): Boolean = runCatching {
        val undo = Intent("com.williamsfyi.post.NOTIFICATION_undo").setClassName(context, EmailNotification.ACTION_RECEIVER)
            .putExtra("action", "undo").putExtra("account", accountId).putExtra("thread", threadId).putExtra("tag", tag)
        val pi = android.app.PendingIntent.getBroadcast(context, (tag + "undo").hashCode(), undo,
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT)
        val n = androidx.core.app.NotificationCompat.Builder(context, EmailNotification.notificationChannelId(accountId))
            .setSmallIcon(rs.ltt.android.R.drawable.ic_mf_logo)
            .setContentTitle(text)
            .setContentText(intent.getStringExtra("subject") ?: "Tap Undo to bring it back")
            .setSilent(true).setOnlyAlertOnce(true).setAutoCancel(true)
            .setTimeoutAfter(5_000)
            .addAction(rs.ltt.android.R.drawable.ic_mf_undo, "Undo", pi)
            .build()
        context.getSystemService(android.app.NotificationManager::class.java).notify(tag, EmailNotification.ID, n)
        true
    }.getOrDefault(false)
}
