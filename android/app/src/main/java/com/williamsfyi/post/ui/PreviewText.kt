package com.williamsfyi.post.ui

/**
 * Turns a server's email preview into readable text.
 *
 * Some servers (Mailflare, for HTML-only mail) send the first 256 characters of the raw HTML as the JMAP preview:
 * `<!DOCTYPE html> <!--d5ca…-->`, `<head><style>…`. Those are stripped here: doctype, comments, head/style/script
 * blocks (also when the preview is cut off inside one), tags and entities. What's left may be empty, and an empty
 * preview simply shows no preview line.
 */
object PreviewText {
    private val HTML_HINT = Regex("""(?i)<!doctype|<!--|<\s*/?\s*(html|head|body|meta|style|div|table|tbody|tr|td|p|span|a|img|br|center|font)\b""")
    private val COMMENT = Regex("""(?s)<!--.*?(-->|$)""")
    private val DOCTYPE = Regex("""(?is)<!doctype[^>]*(>|$)""")
    private val BLOCK = Regex("""(?is)<\s*(head|style|script|title|xml)\b.*?(<\s*/\s*\1\s*>|$)""")
    private val CDATA = Regex("""(?s)<!\[CDATA\[.*?(]]>|$)""")
    private val TAG = Regex("""(?s)<[^>]*(>|$)""")
    private val SPACE = Regex("""\s+""")
    private val ENTITY = Regex("""&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);""")
    private val NAMED = mapOf(
        "nbsp" to " ", "amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "#39" to "'",
        "zwnj" to "", "zwj" to "", "shy" to "", "ndash" to "–", "mdash" to "—", "hellip" to "…",
        "rsquo" to "’", "lsquo" to "‘", "rdquo" to "”", "ldquo" to "“", "copy" to "©", "reg" to "®", "trade" to "™",
    )

    @JvmStatic
    fun clean(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        if (!HTML_HINT.containsMatchIn(raw)) return raw.replace(SPACE, " ").trim()
        val text = raw
            .replace(COMMENT, " ")
            .replace(CDATA, " ")
            .replace(DOCTYPE, " ")
            .replace(BLOCK, " ")
            .replace(TAG, " ")
        return decode(text).replace('‌', ' ').replace(SPACE, " ").trim()
    }

    private fun decode(text: String): String = ENTITY.replace(text) { m ->
        val e = m.groupValues[1]
        when {
            e.startsWith("#x") || e.startsWith("#X") -> e.substring(2).toIntOrNull(16)?.let { String(Character.toChars(it)) } ?: m.value
            e.startsWith("#") -> NAMED[e] ?: e.substring(1).toIntOrNull()?.let { String(Character.toChars(it)) } ?: m.value
            else -> NAMED[e.lowercase()] ?: m.value
        }
    }
}
