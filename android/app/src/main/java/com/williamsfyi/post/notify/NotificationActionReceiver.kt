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
        when (intent.getStringExtra("action")) {
            "archive" -> repo.archive(listOf(threadId))
            "delete" -> repo.moveToTrash(listOf(threadId))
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
}
