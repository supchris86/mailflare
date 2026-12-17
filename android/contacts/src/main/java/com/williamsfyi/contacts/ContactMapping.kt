package com.williamsfyi.contacts

import com.williamsfyi.davsync.Component
import com.williamsfyi.davsync.ContentLines
import com.williamsfyi.davsync.Property
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Base64

/** A phone number, email address or postal address with its kind (Android's TYPE_* constants) and label. */
data class Typed<T>(val value: T, val type: Int, val label: String? = null)

data class PostalAddress(
    val street: String?, val poBox: String?, val city: String?, val region: String?, val postcode: String?, val country: String?,
)

/** One contact as Post Calendar moves it between a vCard and Android's contacts. */
data class ContactData(
    val uid: String?,
    val displayName: String?,
    val given: String?,
    val family: String?,
    val middle: String?,
    val prefix: String?,
    val suffix: String?,
    val nickname: String?,
    val emails: List<Typed<String>>,
    val phones: List<Typed<String>>,
    val addresses: List<Typed<PostalAddress>>,
    val company: String?,
    val jobTitle: String?,
    val note: String?,
    /** yyyy-MM-dd, or --MM-dd without a year (Android's form). */
    val birthday: String?,
    val websites: List<String>,
    val photo: ByteArray?,
)

/** Converts between vCards (3.0 and 4.0) and Android's contacts. */
object ContactMapping {
    // ContactsContract constants, copied so this runs in plain unit tests.
    const val EMAIL_CUSTOM = 0; const val EMAIL_HOME = 1; const val EMAIL_WORK = 2; const val EMAIL_OTHER = 3; const val EMAIL_MOBILE = 4
    const val PHONE_CUSTOM = 0; const val PHONE_HOME = 1; const val PHONE_MOBILE = 2; const val PHONE_WORK = 3; const val PHONE_FAX_WORK = 4
    const val PHONE_FAX_HOME = 5; const val PHONE_PAGER = 6; const val PHONE_OTHER = 7; const val PHONE_MAIN = 12
    const val POSTAL_CUSTOM = 0; const val POSTAL_HOME = 1; const val POSTAL_WORK = 2; const val POSTAL_OTHER = 3

    private val REV = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC)
    /** Properties Post Calendar writes itself; everything else on the card is kept as the server had it. */
    private val MANAGED = setOf("FN", "N", "NICKNAME", "EMAIL", "TEL", "ADR", "ORG", "TITLE", "NOTE", "BDAY", "URL")

    fun read(vcf: String): ContactData? {
        val card = ContentLines.parse(vcf).firstOrNull { it.name == "VCARD" } ?: return null
        val labels = card.props.filter { it.name == "X-ABLABEL" && it.group != null }.associate { it.group!!.lowercase() to ContentLines.unescape(it.value).removePrefix("_\$!<").removeSuffix(">!\$_") }
        fun label(p: Property) = p.group?.lowercase()?.let { labels[it] }
        val n = card.prop("N")?.value?.let { ContentLines.parts(it) }.orEmpty()
        val org = card.prop("ORG")?.value?.let { ContentLines.parts(it) }.orEmpty()
        return ContactData(
            uid = card.value("UID")?.trim()?.ifEmpty { null },
            displayName = card.value("FN")?.let(ContentLines::unescape)?.trim()?.ifEmpty { null },
            family = n.getOrNull(0)?.ifBlank { null },
            given = n.getOrNull(1)?.ifBlank { null },
            middle = n.getOrNull(2)?.ifBlank { null },
            prefix = n.getOrNull(3)?.ifBlank { null },
            suffix = n.getOrNull(4)?.ifBlank { null },
            nickname = card.value("NICKNAME")?.let { ContentLines.parts(it, ',').firstOrNull()?.ifBlank { null } },
            emails = card.all("EMAIL").mapNotNull { p ->
                val v = ContentLines.unescape(p.value).trim().removePrefix("mailto:").ifEmpty { null } ?: return@mapNotNull null
                val t = p.types
                val l = label(p)
                Typed(v, when { l != null -> EMAIL_CUSTOM; "HOME" in t -> EMAIL_HOME; "WORK" in t -> EMAIL_WORK; "CELL" in t -> EMAIL_MOBILE; else -> EMAIL_OTHER }, l)
            },
            phones = card.all("TEL").mapNotNull { p ->
                val v = ContentLines.unescape(p.value).trim().removePrefix("tel:").ifEmpty { null } ?: return@mapNotNull null
                val t = p.types
                val l = label(p)
                Typed(v, when {
                    l != null -> PHONE_CUSTOM
                    "FAX" in t && "HOME" in t -> PHONE_FAX_HOME
                    "FAX" in t -> PHONE_FAX_WORK
                    "CELL" in t || "IPHONE" in t -> PHONE_MOBILE
                    "PAGER" in t -> PHONE_PAGER
                    "WORK" in t -> PHONE_WORK
                    "HOME" in t -> PHONE_HOME
                    "MAIN" in t -> PHONE_MAIN
                    else -> PHONE_OTHER
                }, l)
            },
            addresses = card.all("ADR").map { p ->
                val a = ContentLines.parts(p.value)
                val street = listOfNotNull(a.getOrNull(2)?.ifBlank { null }, a.getOrNull(1)?.ifBlank { null }).joinToString("\n").ifEmpty { null }
                val t = p.types
                val l = label(p)
                Typed(PostalAddress(street, a.getOrNull(0)?.ifBlank { null }, a.getOrNull(3)?.ifBlank { null }, a.getOrNull(4)?.ifBlank { null }, a.getOrNull(5)?.ifBlank { null }, a.getOrNull(6)?.ifBlank { null }),
                    when { l != null -> POSTAL_CUSTOM; "HOME" in t -> POSTAL_HOME; "WORK" in t -> POSTAL_WORK; else -> POSTAL_OTHER }, l)
            },
            company = org.getOrNull(0)?.ifBlank { null },
            jobTitle = card.value("TITLE")?.let(ContentLines::unescape)?.ifBlank { null },
            note = card.value("NOTE")?.let(ContentLines::unescape)?.ifBlank { null },
            birthday = card.value("BDAY")?.let(::birthday),
            websites = card.all("URL").mapNotNull { ContentLines.unescape(it.value).trim().ifEmpty { null } },
            photo = card.prop("PHOTO")?.let(::photo),
        )
    }

    /** BDAY as Android keeps it: 1986-03-04, or --03-04 without a year. */
    fun birthday(value: String): String? {
        val v = value.trim().substringBefore('T')
        Regex("""^(\d{4})-?(\d{2})-?(\d{2})$""").matchEntire(v)?.let { val (y, m, d) = it.destructured; return "$y-$m-$d" }
        Regex("""^--(\d{2})-?(\d{2})$""").matchEntire(v)?.let { val (m, d) = it.destructured; return "--$m-$d" }
        return null
    }

    private fun photo(p: Property): ByteArray? = runCatching {
        val v = p.value.trim()
        when {
            v.startsWith("data:", true) -> Base64.getMimeDecoder().decode(v.substringAfter(","))
            p.param("ENCODING").equals("b", true) || p.param("ENCODING").equals("BASE64", true) -> Base64.getMimeDecoder().decode(v)
            else -> null // a link to a picture elsewhere: not fetched
        }
    }.getOrNull()

    /**
     * The vCard for [c]. With the server's [original], Post Calendar replaces only the fields it shows (names,
     * phones, emails, addresses, company, note, birthday, websites) and keeps everything else, the
     * server's photo included.
     */
    fun write(c: ContactData, original: String?, now: Instant = Instant.now()): String {
        val card = original?.let { ContentLines.parse(it).firstOrNull { x -> x.name == "VCARD" } } ?: Component("VCARD").apply { add("VERSION", "3.0") }
        val v4 = card.value("VERSION")?.trim() == "4.0"
        val removedGroups = card.props.filter { it.name in MANAGED && it.group != null }.map { it.group!!.lowercase() }.toSet()
        card.props.removeAll { it.name in MANAGED || (it.name == "X-ABLABEL" && it.group?.lowercase() in removedGroups) }
        val e = ContentLines::escape

        card.set("UID", c.uid ?: card.value("UID") ?: java.util.UUID.randomUUID().toString())
        val name = c.displayName?.ifBlank { null }
            ?: listOfNotNull(c.prefix, c.given, c.middle, c.family, c.suffix).joinToString(" ").ifBlank { null }
            ?: c.company ?: c.emails.firstOrNull()?.value ?: c.phones.firstOrNull()?.value ?: ""
        card.add("FN", e(name))
        card.add("N", listOf(c.family, c.given, c.middle, c.prefix, c.suffix).joinToString(";") { e(it ?: "") })
        c.nickname?.let { card.add("NICKNAME", e(it)) }
        var item = 0
        fun labelled(p: Property, label: String?) {
            if (label == null) return
            item++
            p.group = "item$item"
            card.props += Property("X-ABLABEL", e(label), group = "item$item")
        }
        for (m in c.emails) {
            val type = when (m.type) { EMAIL_HOME -> "HOME"; EMAIL_WORK -> "WORK"; EMAIL_MOBILE -> "CELL"; else -> null }
            val p = card.add("EMAIL", m.value, *listOfNotNull(if (v4) null else "TYPE" to "INTERNET", type?.let { "TYPE" to it }).toTypedArray())
            labelled(p, m.label.takeIf { m.type == EMAIL_CUSTOM })
        }
        for (t in c.phones) {
            val type = when (t.type) {
                PHONE_HOME -> "HOME"; PHONE_MOBILE -> "CELL"; PHONE_WORK -> "WORK"; PHONE_FAX_WORK -> "WORK,FAX"; PHONE_FAX_HOME -> "HOME,FAX"
                PHONE_PAGER -> "PAGER"; PHONE_MAIN -> "MAIN"; else -> null
            }
            val params = listOfNotNull(type?.let { "TYPE" to it }, if (v4) "VALUE" to "text" else null).toTypedArray()
            labelled(card.add("TEL", t.value, *params), t.label.takeIf { t.type == PHONE_CUSTOM })
        }
        for (a in c.addresses) {
            val v = a.value
            val type = when (a.type) { POSTAL_HOME -> "HOME"; POSTAL_WORK -> "WORK"; else -> null }
            val value = listOf(v.poBox, "", v.street, v.city, v.region, v.postcode, v.country).joinToString(";") { e(it ?: "") }
            labelled(card.add("ADR", value, *listOfNotNull(type?.let { "TYPE" to it }).toTypedArray()), a.label.takeIf { a.type == POSTAL_CUSTOM })
        }
        c.company?.let { card.add("ORG", e(it)) }
        c.jobTitle?.let { card.add("TITLE", e(it)) }
        c.note?.let { card.add("NOTE", e(it)) }
        c.birthday?.let { b ->
            if (b.startsWith("--")) card.add("BDAY", if (v4) b.replace("-", "").let { "--$it" } else b) else card.add("BDAY", b, *(if (v4) emptyArray<Pair<String, String>>() else arrayOf("VALUE" to "date")))
        }
        for (w in c.websites) card.add("URL", w)
        if (card.prop("PHOTO") == null && c.photo != null) {
            val data = Base64.getEncoder().encodeToString(c.photo)
            if (v4) card.add("PHOTO", "data:image/jpeg;base64,$data") else card.add("PHOTO", data, "ENCODING" to "b", "TYPE" to "JPEG")
        }
        card.set("REV", REV.format(now))
        // VERSION first, as vCard requires.
        card.props.sortBy { if (it.name == "VERSION") 0 else 1 }
        return ContentLines.write(card)
    }
}
