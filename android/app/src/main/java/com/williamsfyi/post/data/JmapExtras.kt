package com.williamsfyi.post.data

import android.app.Application
import rs.ltt.android.repository.MuaAccess
import rs.ltt.jmap.common.entity.Email
import rs.ltt.jmap.common.entity.EmailBodyPart
import rs.ltt.jmap.common.entity.Identity
import rs.ltt.jmap.common.entity.Mailbox
import rs.ltt.jmap.common.entity.VacationResponse
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import rs.ltt.jmap.common.entity.capability.VacationResponseCapability
import rs.ltt.jmap.common.method.call.email.GetEmailMethodCall
import rs.ltt.jmap.common.method.call.identity.GetIdentityMethodCall
import rs.ltt.jmap.common.method.call.identity.SetIdentityMethodCall
import rs.ltt.jmap.common.method.call.mailbox.SetMailboxMethodCall
import rs.ltt.jmap.common.method.call.vacation.GetVacationResponseMethodCall
import rs.ltt.jmap.common.method.call.vacation.SetVacationResponseMethodCall
import rs.ltt.jmap.common.method.response.email.GetEmailMethodResponse
import rs.ltt.jmap.common.method.response.identity.GetIdentityMethodResponse
import rs.ltt.jmap.common.method.response.identity.SetIdentityMethodResponse
import rs.ltt.jmap.common.method.response.mailbox.SetMailboxMethodResponse
import rs.ltt.jmap.common.method.response.vacation.GetVacationResponseMethodResponse
import rs.ltt.jmap.common.method.response.vacation.SetVacationResponseMethodResponse
import rs.ltt.jmap.mua.Mua
import java.time.Instant

/** An email's HTML, its inline images by Content-ID, and whether it refers to images on the web. */
data class HtmlBody(val html: String, val inline: Map<String, EmailBodyPart>, val hasRemoteImages: Boolean)

/**
 * JMAP features Ltt.rs doesn't cover, made over the same connection: HTML bodies, the vacation
 * auto-reply, signatures, and creating, renaming and deleting folders.
 */
class JmapExtras(private val app: Application, val accountId: Long) {

    companion object {
        private val labelModes = java.util.concurrent.ConcurrentHashMap<Long, Boolean>()

        /** Tests: act as if the account's server allowed several labels per email, or one. */
        @androidx.annotation.VisibleForTesting
        fun setLabelModeForTest(accountId: Long, several: Boolean?) {
            if (several == null) labelModes.remove(accountId) else labelModes[accountId] = several
        }
    }

    private suspend fun mua(): Mua = MuaAccess(app, accountId).mua.await()

    private val htmlCache = object : LinkedHashMap<String, HtmlBody>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, HtmlBody>?) = size > 30
    }

    suspend fun htmlBody(emailId: String): HtmlBody? {
        synchronized(htmlCache) { htmlCache[emailId] }?.let { return it }
        val m = mua()
        val call = GetEmailMethodCall.builder()
            .accountId(m.accountId)
            .ids(arrayOf(emailId))
            .properties(arrayOf("id", "htmlBody", "textBody", "bodyValues", "attachments"))
            .bodyProperties(arrayOf("partId", "blobId", "size", "name", "type", "charset", "disposition", "cid"))
            .fetchHTMLBodyValues(true)
            .maxBodyValueBytes(2_000_000L)
            .build()
        val email: Email = m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.firstOrNull() ?: return null
        val parts = email.htmlBody.orEmpty()
        val values = email.bodyValues.orEmpty()
        val htmlParts = parts.filter { it.type?.startsWith("text/html", ignoreCase = true) == true }
        if (htmlParts.isEmpty()) return null
        val html = htmlParts.joinToString("\n") { values[it.partId]?.value.orEmpty() }
        if (html.isBlank()) return null
        val inline = (email.attachments.orEmpty() + parts).mapNotNull { p -> p.cid?.trim('<', '>')?.let { it to p } }.toMap()
        val remote = Regex("""(?i)<img[^>]+src\s*=\s*["']?https?://|url\(\s*["']?https?://""").containsMatchIn(html)
        return HtmlBody(html, inline, remote).also { synchronized(htmlCache) { htmlCache[emailId] = it } }
    }

    suspend fun download(part: rs.ltt.jmap.common.entity.Downloadable): ByteArray {
        val download = mua().download(part).await()
        return download.inputStream.use { it.readBytes() }
    }

    suspend fun downloadBytes(part: EmailBodyPart): ByteArray {
        val download = mua().download(part).await()
        return download.inputStream.use { it.readBytes() }
    }

    // Vacation auto-reply (RFC 8621 §8), when the server offers it.

    suspend fun supportsVacation(): Boolean =
        runCatching { mua().jmapClient.session.await().getCapability(VacationResponseCapability::class.java) != null }.getOrDefault(false)

    suspend fun vacation(): VacationResponse? {
        val m = mua()
        val call = GetVacationResponseMethodCall.builder().accountId(m.accountId).build()
        return m.jmapClient.call(call).await().getMain(GetVacationResponseMethodResponse::class.java).list.firstOrNull()
    }

    suspend fun setVacation(enabled: Boolean, subject: String?, text: String, from: Instant?, to: Instant?) {
        val m = mua()
        val patch = mapOf<String, Any?>(
            "isEnabled" to enabled, "subject" to subject?.ifBlank { null }, "textBody" to text,
            "htmlBody" to null, "fromDate" to from?.toString(), "toDate" to to?.toString(),
        )
        val call = SetVacationResponseMethodCall.builder().accountId(m.accountId).update(mapOf("singleton" to patch)).build()
        val res = m.jmapClient.call(call).await().getMain(SetVacationResponseMethodResponse::class.java)
        res.notUpdated?.get("singleton")?.let { throw IllegalStateException(it.description ?: it.type?.toString() ?: "Not saved") }
    }

    // Identities and signatures

    suspend fun identities(): List<Identity> {
        val m = mua()
        val call = GetIdentityMethodCall.builder().accountId(m.accountId).build()
        return m.jmapClient.call(call).await().getMain(GetIdentityMethodResponse::class.java).list.toList()
    }

    suspend fun setIdentity(id: String, name: String, signature: String) {
        val m = mua()
        val call = SetIdentityMethodCall.builder().accountId(m.accountId)
            .update(mapOf(id to mapOf<String, Any>("name" to name, "textSignature" to signature))).build()
        val res = m.jmapClient.call(call).await().getMain(SetIdentityMethodResponse::class.java)
        res.notUpdated?.get(id)?.let { throw IllegalStateException(it.description ?: "Not saved") }
        m.refreshIdentities().await()
    }

    // Labels

    /**
     * Whether an email can carry several labels and stay in the Inbox (RFC 8621 maxMailboxesPerEmail null or > 1).
     * Mailflare allows one, so a label there files the conversation under it. Cached per account.
     */
    suspend fun allowsSeveralLabels(): Boolean {
        labelModes[accountId]?.let { return it }
        val m = mua()
        val max = runCatching {
            m.jmapClient.session.await().getAccountCapability(m.accountId, MailAccountCapability::class.java)?.maxMailboxesPerEmail
        }.getOrNull()
        return (max == null || max > 1).also { labelModes[accountId] = it }
    }

    // Folders

    suspend fun createFolder(name: String, parentId: String?) {
        val m = mua()
        val box = Mailbox.builder().name(name).parentId(parentId).build()
        val call = SetMailboxMethodCall.builder().accountId(m.accountId).create(mapOf("new" to box)).build()
        val res = m.jmapClient.call(call).await().getMain(SetMailboxMethodResponse::class.java)
        res.notCreated?.get("new")?.let { throw IllegalStateException(it.description ?: "Couldn't create the folder") }
        m.refreshMailboxes().await()
    }

    suspend fun renameFolder(id: String, name: String) {
        val m = mua()
        val call = SetMailboxMethodCall.builder().accountId(m.accountId).update(mapOf(id to mapOf<String, Any>("name" to name))).build()
        val res = m.jmapClient.call(call).await().getMain(SetMailboxMethodResponse::class.java)
        res.notUpdated?.get(id)?.let { throw IllegalStateException(it.description ?: "Couldn't rename the folder") }
        m.refreshMailboxes().await()
    }

    suspend fun deleteFolder(id: String) {
        val m = mua()
        val call = SetMailboxMethodCall.builder().accountId(m.accountId).destroy(arrayOf(id)).onDestroyRemoveEmails(false).build()
        val res = m.jmapClient.call(call).await().getMain(SetMailboxMethodResponse::class.java)
        res.notDestroyed?.get(id)?.let { throw IllegalStateException(it.description ?: "Only empty folders can be deleted") }
        m.refreshMailboxes().await()
    }
}
