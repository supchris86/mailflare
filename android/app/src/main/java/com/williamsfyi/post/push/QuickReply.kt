package com.williamsfyi.post.push

import android.app.Application
import com.williamsfyi.post.data.await
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.repository.ComposeRepository
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.ui.model.ComposeViewModel

/**
 * Sends a reply typed into a notification. It goes through Ltt.rs's outbox like any other mail,
 * so it waits for a connection if there isn't one, and the conversation is marked read.
 */
object QuickReply {
    suspend fun send(app: Application, accountId: Long, emailId: String, threadId: String, text: String): Boolean =
        withContext(Dispatchers.IO) {
            if (text.isBlank()) return@withContext false
            val repo = ComposeRepository(app, accountId)
            val email = repo.getEmailWithReferences(emailId).await() ?: return@withContext false
            val identities = LttrsDatabase.getInstance(app, accountId).identityDao().getIdentities(accountId)
            if (identities.isEmpty()) return@withContext false
            // Reply as the address the message was sent to, when it's one of yours.
            val to = (email.to.orEmpty() + email.cc.orEmpty()).mapNotNull { it.email?.lowercase() }.toSet()
            val identity = identities.firstOrNull { it.email?.lowercase() in to } ?: identities.first()
            repo.sendEmail(identity, ComposeViewModel.Draft.quickReply(email, text.trim()), email.messageId ?: emptyList(), false, null)
            LttrsRepository(app, accountId).markRead(listOf(threadId))
            true
        }
}
