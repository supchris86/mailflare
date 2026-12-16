package com.williamsfyi.post

import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import rs.ltt.jmap.common.entity.Email
import rs.ltt.jmap.common.entity.EmailAddress
import rs.ltt.jmap.common.entity.EmailBodyPart
import rs.ltt.jmap.common.entity.EmailBodyValue
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mock.server.MockMailServer

/**
 * Ltt.rs's mock JMAP server, filled with a believable inbox for tests and store screenshots.
 * Every name and address here is made up.
 */
class DemoMailServer : MockMailServer(0) {

    val me: EmailAddress = account

    private var n = 0
    private val now = Instant.parse("2026-12-11T15:42:00Z")

    fun mailboxId(role: Role): String = (mailboxes.values.firstOrNull { it.role == role } ?: mailboxes.values.first { it.role == Role.INBOX }).id
    /** New mail has arrived: the server's state moves on. */
    fun bump() = incrementState()

    fun roles(): List<Role?> = mailboxes.values.map { it.role }

    /** The mailboxes an email is in now, on the server. */
    fun mailboxIdsOf(emailId: String): Set<String> = emails[emailId]!!.mailboxIds.filterValues { it }.keys

    fun emailIds(): Set<String> = emails.keys.toSet()

    /** Subjects of the emails the server holds as unread (no \$seen keyword). */
    fun unreadSubjects(): List<String> = emails.values.filter { it.keywords?.get("\$seen") != true }.map { it.subject }

    fun threadIdOf(emailId: String): String = emails[emailId]!!.threadId

    /** Sent end-to-end encrypted: a multipart/encrypted body (RFC 3156), as Autocrypt clients send. */
    fun isEncrypted(emailId: String): Boolean = emails[emailId]!!.bodyStructure?.type.equals("multipart/encrypted", ignoreCase = true)

    /** Everything the server keeps about the message, as text: for checking what it can read. */
    fun rawText(emailId: String): String = emails[emailId]!!.toString()

    private fun person(name: String, email: String): EmailAddress = EmailAddress.builder().name(name).email(email).build()

    fun add(
        from: EmailAddress, subject: String, text: String, minutesAgo: Long,
        unread: Boolean = false, starred: Boolean = false, thread: String? = null,
        role: Role = Role.INBOX, html: String? = null, to: EmailAddress = me, live: Boolean = false, keywords: List<String> = emptyList(),
        labels: List<String> = emptyList(),
    ): Email {
        n++
        val id = "demo-$n"
        val textPart = EmailBodyPart.builder().partId("t$n").type("text/plain").charset("utf-8").build()
        val b = Email.builder()
            .id(id).threadId(thread ?: "thread-$n").blobId("blob-$n")
            .mailboxId(mailboxId(role), true)
            .also { e -> labels.forEach { e.mailboxId(it, true) } }
            .receivedAt(now.minus(minutesAgo, ChronoUnit.MINUTES))
            .sentAt(now.minus(minutesAgo, ChronoUnit.MINUTES).atOffset(ZoneOffset.UTC))
            .from(from).to(to).subject(subject)
            .messageId("<$id@example.org>")
            .preview(text.replace('\n', ' ').take(240))
            .textBody(textPart)
            .bodyValue("t$n", EmailBodyValue.builder().value(text).build())
            .size(2048L + text.length)
        if (!unread) b.keyword("\$seen", true)
        if (starred) b.keyword("\$flagged", true)
        keywords.forEach { b.keyword(it, true) }
        if (html != null) {
            val htmlPart = EmailBodyPart.builder().partId("h$n").type("text/html").charset("utf-8").build()
            b.htmlBody(htmlPart).bodyValue("h$n", EmailBodyValue.builder().value(html).build())
            b.bodyStructure(EmailBodyPart.builder().type("multipart/alternative").subParts(listOf(textPart, htmlPart)).build())
        } else {
            b.htmlBody(textPart).bodyStructure(textPart)
        }
        val email = b.build()
        if (live) {
            // Like new mail arriving: recorded in the server's change log, so Email/changes sees it.
            val old = state
            emails[id] = email
            incrementState()
            updates[old] = rs.ltt.jmap.mock.server.Update.created(email, state)
        } else {
            emails[id] = email
        }
        return email
    }

    /** Labels: mailboxes without a role. */
    val family = "label-family"
    val receipts = "label-receipts"

    init {
        // The mock server has no Sent mailbox of its own; the sent reply below needs one.
        if (mailboxes.values.none { it.role == Role.SENT }) mailboxes["mb-sent"] = MailboxInfo("mb-sent", "Sent", Role.SENT)
        mailboxes[family] = MailboxInfo(family, "Family", null)
        mailboxes[receipts] = MailboxInfo(receipts, "Receipts", null)
        val maya = person("Maya Okafor", "maya.okafor@example.org")
        val leo = person("Leo Hartmann", "leo@hartmann.example")
        val bookshop = person("Corner Bookshop", "orders@cornerbooks.example")
        val ana = person("Ana Souza", "ana.souza@example.net")
        val city = person("Riverside Library", "news@riversidelibrary.example")
        val dev = person("Priya Nair", "priya@studio.example")
        val bank = person("Northwind Energy", "billing@northwind.example")
        val sam = person("Sam Whitfield", "sam.w@example.com")

        add(maya, "Saturday hike: trail and timing",
            "Hi!\n\nThe forecast looks clear for Saturday. Let's meet at the north trailhead at 8:30 and do the ridge loop, about 11 km with a lunch stop at the lake.\n\nBring layers, it's windy at the top. I'll bring coffee.\n\nMaya",
            minutesAgo = 12, unread = true, starred = true, thread = "hike")
        add(leo, "Re: Kitchen renovation quote",
            "Thanks for sending the measurements. I've attached the updated quote with the oak countertop option. We can start the week of January 12 if that works for you.\n\nBest,\nLeo",
            minutesAgo = 48, unread = true, thread = "kitchen")
        add(bookshop, "Your order has shipped",
            "Good news: your order #20481 is on its way.\n\nThe Overstory — Richard Powers\nA Field Guide to Getting Lost — Rebecca Solnit\n\nExpected delivery: Monday.",
            minutesAgo = 95,
            html = "<html><body><img src=\"https://cornerbooks.example/logo.png\" alt=\"Corner Bookshop\"><h2>Good news: your order #20481 is on its way.</h2><ul><li>The Overstory</li><li>A Field Guide to Getting Lost</li></ul><p>Expected delivery: <b>Monday</b>.</p></body></html>")
        add(ana, "Photos from Lisbon",
            "Finally sorted through the trip photos! My favourite is the one at the miradouro at sunset. Shared album link is in the next message.\n\nMiss you all,\nAna",
            minutesAgo = 180, starred = true, keywords = listOf("\$answered"), labels = listOf(family))
        add(dev, "Design review notes",
            "Here are the notes from today's review:\n\n• Move search to the top bar\n• Bigger touch targets in the list\n• Try the new expressive buttons on the compose screen\n\nLet's sync on Thursday.\n\nPriya",
            minutesAgo = 300, unread = true)
        add(city, "Winter reading challenge starts Monday",
            "Join the Riverside Library winter reading challenge: read five books by February and earn a tote bag. Sign up at the front desk or online.",
            minutesAgo = 26 * 60, keywords = listOf("\$forwarded"))
        add(bank, "Your December statement is ready",
            "Your statement for December is ready to view. Amount due: see your account. Payment is collected automatically on the 28th.",
            minutesAgo = 2 * 24 * 60)
        add(sam, "Board games on Friday?",
            "We're hosting game night on Friday from 7. I'll make chili. Can you bring Wingspan?\n\nSam",
            minutesAgo = 3 * 24 * 60, thread = "games")
        add(me, "Re: Board games on Friday?",
            "Count me in! I'll bring Wingspan and some bread.", minutesAgo = 3 * 24 * 60 - 30, thread = "games", to = sam, role = Role.SENT)
        add(maya, "Re: Saturday hike: trail and timing",
            "Also: the parking lot fills up early, so carpooling is a good idea. I can pick you up at 8.",
            minutesAgo = 5, unread = true, thread = "hike")
        add(person("Mailflare", "noreply@mailflare.example"), "Welcome to Mailflare",
            "Your mail, on your own server. This app works with Mailflare and any JMAP mail server.",
            minutesAgo = 9 * 24 * 60, role = Role.ARCHIVE)
        incrementState()
    }
}
