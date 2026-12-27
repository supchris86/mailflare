package com.williamsfyi.post.data

import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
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
private val quotaHttp by lazy { okhttp3.OkHttpClient.Builder().connectTimeout(15, java.util.concurrent.TimeUnit.SECONDS).readTimeout(20, java.util.concurrent.TimeUnit.SECONDS).build() }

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

    /** HTML bodies kept on the phone (app cache), so mail opened or downloaded in advance reads offline. */
    private val diskDir by lazy { java.io.File(app.cacheDir, "post-html/$accountId").apply { mkdirs() } }
    private fun diskFile(emailId: String) = java.io.File(diskDir, emailId.replace(Regex("[^A-Za-z0-9_-]"), "_") + ".json")
    private val gson by lazy { com.google.gson.Gson() }

    /** True if [emailId]'s HTML is already on the phone. */
    fun hasHtml(emailId: String): Boolean = diskFile(emailId).exists() || synchronized(htmlCache) { htmlCache.containsKey(emailId) }

    suspend fun htmlBody(emailId: String): HtmlBody? {
        synchronized(htmlCache) { htmlCache[emailId] }?.let { return it }
        runCatching { gson.fromJson(diskFile(emailId).readText(), HtmlBody::class.java) }.getOrNull()?.takeIf { it.html.isNotEmpty() }?.let { cached ->
            synchronized(htmlCache) { htmlCache[emailId] = cached }
            return cached
        }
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
        return HtmlBody(html, inline, remote).also {
            synchronized(htmlCache) { htmlCache[emailId] = it }
            runCatching { diskFile(emailId).writeText(gson.toJson(it)) }
        }
    }

    /** The whole message as it was received (RFC 822), for S/MIME. */
    suspend fun rawMessage(emailId: String): ByteArray? {
        val m = mua()
        val call = GetEmailMethodCall.builder().accountId(m.accountId).ids(arrayOf(emailId)).properties(arrayOf("id", "blobId", "size")).build()
        val e = m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.firstOrNull() ?: return null
        val blob = e.blobId ?: return null
        return download(rs.ltt.android.entity.MessageAttachment(blob, "message.eml", e.size))
    }

    /** Who sent an email and which conversation it's in. */
    data class Head(val id: String, val threadId: String, val from: String?)

    suspend fun heads(emailIds: List<String>): List<Head> {
        if (emailIds.isEmpty()) return emptyList()
        val m = mua()
        val call = GetEmailMethodCall.builder().accountId(m.accountId).ids(emailIds.toTypedArray()).properties(arrayOf("id", "threadId", "from")).build()
        return m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.orEmpty()
            .map { Head(it.id, it.threadId, it.from?.firstOrNull()?.email) }
    }

    /** Whether any of [from] has written since [since] with [subject] in the subject (a follow-up's reply). */
    suspend fun hasReplyFrom(from: List<String>, subject: String, since: Instant): Boolean {
        val m = mua()
        for (addr in from) {
            val filter = rs.ltt.jmap.common.entity.filter.EmailFilterCondition.builder().from(addr).after(since)
                .apply { if (subject.isNotBlank()) subject(subject) }.build()
            val call = rs.ltt.jmap.common.method.call.email.QueryEmailMethodCall.builder().accountId(m.accountId).filter(filter).limit(1L).build()
            val ids = m.jmapClient.call(call).await().getMain(rs.ltt.jmap.common.method.response.email.QueryEmailMethodResponse::class.java).ids
            if (!ids.isNullOrEmpty()) return true
        }
        return false
    }

    /** An attachment found in the account (Attachments view). */
    data class AttachmentHit(
        val emailId: String, val threadId: String, val from: String?, val fromName: String?, val subject: String?,
        val receivedAt: Instant?, val part: EmailBodyPart,
    )

    /** The newest messages with attachments (optionally matching [text]), newest first, each attachment once. */
    suspend fun attachments(text: String?, limit: Long = 80): List<AttachmentHit> {
        val m = mua()
        val filter = rs.ltt.jmap.common.entity.filter.EmailFilterCondition.builder().hasAttachment(true)
            .apply { if (!text.isNullOrBlank()) text(text.trim()) }.build()
        val q = rs.ltt.jmap.common.method.call.email.QueryEmailMethodCall.builder().accountId(m.accountId).filter(filter)
            .sort(arrayOf(rs.ltt.jmap.common.entity.Comparator("receivedAt", false)))
            .limit(limit).build()
        val ids = m.jmapClient.call(q).await().getMain(rs.ltt.jmap.common.method.response.email.QueryEmailMethodResponse::class.java).ids.orEmpty()
        if (ids.isEmpty()) return emptyList()
        val get = GetEmailMethodCall.builder().accountId(m.accountId).ids(ids)
            .properties(arrayOf("id", "threadId", "from", "subject", "receivedAt", "attachments")).build()
        val byId = m.jmapClient.call(get).await().getMain(GetEmailMethodResponse::class.java).list.orEmpty().associateBy { it.id }
        return ids.mapNotNull { byId[it] }.flatMap { e ->
            e.attachments.orEmpty()
                // Inline pictures (logos, signatures) aren't attachments to look for.
                .filter { a -> a.blobId != null && !com.williamsfyi.post.smime.SMime.isSigned(a.type) }
                .filter { a -> !(a.disposition.equals("inline", true) && a.type?.startsWith("image/") == true) }
                .map { a -> AttachmentHit(e.id, e.threadId, e.from?.firstOrNull()?.email, e.from?.firstOrNull()?.name, e.subject, e.receivedAt, a) }
        }
    }

    /** Every keyword set on any of these emails. */
    suspend fun keywordsOf(emailIds: List<String>): Set<String> {
        if (emailIds.isEmpty()) return emptySet()
        val m = mua()
        val call = GetEmailMethodCall.builder().accountId(m.accountId).ids(emailIds.toTypedArray()).properties(arrayOf("id", "keywords")).build()
        return m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.orEmpty()
            .flatMap { e -> e.keywords.orEmpty().filterValues { it }.keys }.toSet()
    }

    /** How to unsubscribe from a mailing (List-Unsubscribe, RFC 2369; one-click POST, RFC 8058). */
    data class Unsubscribe(val emailId: String, val sender: String?, val senderName: String?, val oneClick: String?, val mailto: String?, val link: String?)

    /**
     * The first of [emailIds] (newest first) that can be unsubscribed from. Mailflare doesn't hand out the
     * List-Unsubscribe header over JMAP, so for the newest message Post also reads it from the message as received,
     * and failing that looks for the unsubscribe link in the message itself.
     */
    suspend fun unsubscribe(emailIds: List<String>): Unsubscribe? {
        if (emailIds.isEmpty()) return null
        val m = mua()
        val call = GetEmailMethodCall.builder().accountId(m.accountId).ids(emailIds.toTypedArray()).properties(arrayOf("id", "from", "headers")).build()
        val byId = m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.orEmpty().associateBy { it.id }
        for (id in emailIds) {
            val e = byId[id] ?: continue
            val headers = e.headers.orEmpty().map { it.name to it.value }
            listUnsubscribe(id, e.from?.firstOrNull(), headers)?.let { return it }
        }
        // The newest message: its raw headers, then a link in its body.
        val id = emailIds.first()
        val from = byId[id]?.from?.firstOrNull()
        val raw = runCatching { kotlinx.coroutines.withTimeout(10_000) { rawMessage(id) } }.getOrNull()
        if (raw != null) listUnsubscribe(id, from, rawHeaders(raw))?.let { return it }
        val html = runCatching { htmlBody(id)?.html }.getOrNull()
        if (html != null) bodyLink(html)?.let { link -> return Unsubscribe(id, from?.email, from?.name, null, null, link) }
        return null
    }

    private fun listUnsubscribe(id: String, from: rs.ltt.jmap.common.entity.EmailAddress?, headers: List<Pair<String, String?>>): Unsubscribe? {
        val raw = headers.firstOrNull { it.first.equals("List-Unsubscribe", true) }?.second ?: return null
        val urls = Regex("<([^>]+)>").findAll(raw.replace(Regex("\\s+"), "")).map { it.groupValues[1] }.toList()
        val https = urls.firstOrNull { it.startsWith("https://", true) || it.startsWith("http://", true) }
        val mailto = urls.firstOrNull { it.startsWith("mailto:", true) }
        if (https == null && mailto == null) return null
        val post = headers.firstOrNull { it.first.equals("List-Unsubscribe-Post", true) }?.second?.contains("One-Click", true) == true
        return Unsubscribe(id, from?.email, from?.name, if (post && https?.startsWith("https", true) == true) https else null, mailto, https)
    }

    /** The header block of an RFC 822 message, unfolded. */
    private fun rawHeaders(bytes: ByteArray): List<Pair<String, String?>> {
        val text = String(bytes, 0, minOf(bytes.size, 128 * 1024), Charsets.ISO_8859_1)
        val end = text.indexOf("\r\n\r\n").takeIf { it >= 0 } ?: text.indexOf("\n\n").takeIf { it >= 0 } ?: text.length
        val unfolded = text.substring(0, end).replace(Regex("\r?\n[ \t]+"), " ")
        return unfolded.lines().mapNotNull { l -> l.indexOf(':').takeIf { it > 0 }?.let { l.substring(0, it).trim() to l.substring(it + 1).trim() } }
    }

    /** An "Unsubscribe" link in the message (its text or address says unsubscribe / opt out / manage preferences). */
    private fun bodyLink(html: String): String? {
        val a = Regex("""(?is)<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>""")
        val words = Regex("""(?i)unsubscribe|opt[ -]?out|email preferences|manage (your )?(email|subscription|preferences)""")
        val links = a.findAll(html).map { it.groupValues[1].replace("&amp;", "&") to it.groupValues[2].replace(Regex("<[^>]+>"), " ") }
            .filter { (href, _) -> href.startsWith("https://", true) || href.startsWith("http://", true) }.toList()
        return links.firstOrNull { (_, text) -> Regex("(?i)unsubscribe").containsMatchIn(text) }?.first
            ?: links.firstOrNull { (href, text) -> words.containsMatchIn(text) || Regex("(?i)unsubscribe|optout|opt-out").containsMatchIn(href) }?.first
    }

    /** Sends a short plain-text message, e.g. a mailto: unsubscribe request. */
    suspend fun sendPlain(to: String, subject: String, text: String, from: Identity) {
        val m = mua()
        val email = Email.builder()
            .from(rs.ltt.jmap.common.entity.EmailAddress.builder().email(from.email).name(from.name).build())
            .to(rs.ltt.jmap.common.entity.EmailAddress.builder().email(to).build())
            .subject(subject)
            .bodyValue("0", rs.ltt.jmap.common.entity.EmailBodyValue.builder().value(text).build())
            .textBody(EmailBodyPart.builder().partId("0").type("text/plain").build())
            .build()
        m.send(email, from).await()
    }

    /** A read receipt the sender asked for (Disposition-Notification-To) and that hasn't been answered yet. */
    data class ReceiptRequest(val emailId: String, val to: String, val subject: String, val keywords: Map<String, Boolean>)

    /** Which of these messages ask for a read receipt that hasn't been sent ($MDNSent). */
    suspend fun receiptRequests(emailIds: List<String>): List<ReceiptRequest> {
        if (emailIds.isEmpty()) return emptyList()
        val m = mua()
        val call = GetEmailMethodCall.builder().accountId(m.accountId).ids(emailIds.toTypedArray())
            .properties(arrayOf("id", "keywords", "subject", "headers")).build()
        val list = m.jmapClient.call(call).await().getMain(GetEmailMethodResponse::class.java).list.orEmpty()
        return list.mapNotNull { e ->
            val kw = e.keywords.orEmpty()
            if (kw["\$MDNSent"] == true || kw["\$mdnsent"] == true) return@mapNotNull null
            val raw = e.headers.orEmpty().firstOrNull { it.name.equals("Disposition-Notification-To", ignoreCase = true) }?.value ?: return@mapNotNull null
            val to = Regex("[^\\s<>\"]+@[^\\s<>\"]+").find(raw)?.value ?: return@mapNotNull null
            ReceiptRequest(e.id, to, e.subject.orEmpty(), kw)
        }
    }

    /** Sends a plain read receipt for [r] (Read: subject), and marks the message so it isn't asked again. */
    suspend fun sendReceipt(r: ReceiptRequest, from: Identity) {
        val m = mua()
        val text = "Your message\n\n  Subject: ${r.subject}\n\nwas read on ${java.time.ZonedDateTime.now().format(java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME)}."
        val email = Email.builder()
            .from(rs.ltt.jmap.common.entity.EmailAddress.builder().email(from.email).name(from.name).build())
            .to(rs.ltt.jmap.common.entity.EmailAddress.builder().email(r.to).build())
            .subject("Read: " + r.subject)
            .bodyValue("0", rs.ltt.jmap.common.entity.EmailBodyValue.builder().value(text).build())
            .textBody(EmailBodyPart.builder().partId("0").type("text/plain").build())
            .build()
        m.send(email, from).await()
        markReceiptHandled(r)
    }

    /** "Don't send": marks the request handled too, so it isn't asked again (that's what $MDNSent means). */
    suspend fun markReceiptHandled(r: ReceiptRequest) {
        val m = mua()
        val e = Email.builder().id(r.emailId).keywords(r.keywords).build()
        m.setKeyword(listOf(e), "\$MDNSent").await()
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

    /** How full the mailbox is (JMAP Quota, RFC 9425): used and limit in bytes, or null when the server doesn't say. */
    data class Quota(val used: Long, val limit: Long, val name: String?)

    suspend fun quota(): Quota? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        runCatching {
            val m = mua()
            val session = m.jmapClient.session.await()
            val account = rs.ltt.android.database.AppDatabase.getInstance(app).accountDao().getAccount(accountId) ?: return@runCatching null
            val req = org.json.JSONObject()
                .put("using", org.json.JSONArray(listOf("urn:ietf:params:jmap:core", "urn:ietf:params:jmap:quota")))
                .put("methodCalls", org.json.JSONArray().put(org.json.JSONArray().put("Quota/get").put(org.json.JSONObject().put("accountId", m.accountId).put("ids", org.json.JSONObject.NULL)).put("q")))
            val builder = okhttp3.Request.Builder().url(session.apiUrl)
                .post(req.toString().toRequestBody("application/json".toMediaType()))
            account.credentials.asHttpAuthentication().authenticate(builder)
            val body = quotaHttp.newCall(builder.build()).execute().use { if (it.isSuccessful) it.body?.string() else null } ?: return@runCatching null
            val call = org.json.JSONObject(body).optJSONArray("methodResponses")?.optJSONArray(0) ?: return@runCatching null
            if (call.optString(0) != "Quota/get") return@runCatching null
            val list = call.optJSONObject(1)?.optJSONArray("list") ?: return@runCatching null
            // The mail storage quota: octets, for Mail (or every type).
            val all = (0 until list.length()).map { list.getJSONObject(it) }.filter { it.optString("resourceType") == "octets" && it.has("hardLimit") }
            val q = all.firstOrNull { it.optJSONArray("types")?.toString()?.contains("Mail") == true } ?: all.firstOrNull() ?: return@runCatching null
            Quota(q.optLong("used"), q.optLong("hardLimit"), q.optString("name").ifBlank { null })
        }.getOrNull()
    }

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
