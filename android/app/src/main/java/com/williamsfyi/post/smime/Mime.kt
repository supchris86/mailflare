package com.williamsfyi.post.smime

import java.nio.charset.Charset
import java.util.Base64

/**
 * Just enough MIME to read S/MIME messages on the phone: headers, multipart parts (keeping each part's exact bytes,
 * which a signature covers), and the text inside (base64 or quoted-printable, any charset).
 */
class MimePart(val raw: ByteArray) {
    val headerEnd: Int = findHeaderEnd(raw)
    val headers: List<Pair<String, String>> = parseHeaders(String(raw, 0, headerEnd, Charsets.ISO_8859_1))
    val body: ByteArray get() = raw.copyOfRange(minOf(bodyStart(), raw.size), raw.size)

    fun header(name: String): String? = headers.firstOrNull { it.first.equals(name, ignoreCase = true) }?.second
    val contentType: String get() = header("Content-Type")?.substringBefore(';')?.trim()?.lowercase() ?: "text/plain"
    fun param(header: String, name: String): String? = header(header)?.let { paramOf(it, name) }

    /** The parts of a multipart, each with its exact bytes. */
    fun parts(): List<MimePart> {
        val boundary = param("Content-Type", "boundary") ?: return emptyList()
        return splitMultipart(body, boundary).map { MimePart(it) }
    }

    /** The body with its transfer encoding undone. */
    fun decoded(): ByteArray = when (header("Content-Transfer-Encoding")?.trim()?.lowercase()) {
        "base64" -> runCatching { Base64.getMimeDecoder().decode(body) }.getOrDefault(ByteArray(0))
        "quoted-printable" -> quotedPrintable(body)
        else -> body
    }

    fun text(): String {
        val cs = param("Content-Type", "charset")?.let { runCatching { Charset.forName(it) }.getOrNull() } ?: Charsets.UTF_8
        return String(decoded(), cs)
    }

    val isAttachment: Boolean get() = header("Content-Disposition")?.trim()?.lowercase()?.startsWith("attachment") == true

    /** The best thing to show: HTML if there is some, else plain text (escaped into HTML). */
    fun displayHtml(): String? {
        val leaves = mutableListOf<MimePart>()
        fun walk(p: MimePart) { if (p.contentType.startsWith("multipart/")) p.parts().forEach(::walk) else if (!p.isAttachment) leaves += p }
        walk(this)
        leaves.firstOrNull { it.contentType == "text/html" }?.let { return it.text() }
        leaves.firstOrNull { it.contentType == "text/plain" }?.let { p ->
            val t = p.text().replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            return "<pre style=\"white-space:pre-wrap;font-family:inherit\">$t</pre>"
        }
        return null
    }

    /** Names of attachments inside (shown as a note; opening them isn't offered for S/MIME messages yet). */
    fun attachmentNames(): List<String> {
        val out = mutableListOf<String>()
        fun walk(p: MimePart) {
            if (p.contentType.startsWith("multipart/")) p.parts().forEach(::walk)
            else if (p.isAttachment) out += (p.param("Content-Disposition", "filename") ?: p.param("Content-Type", "name") ?: "attachment")
        }
        walk(this)
        return out
    }

    private fun bodyStart(): Int {
        var i = headerEnd
        if (i < raw.size && raw[i] == '\r'.code.toByte()) i++
        if (i < raw.size && raw[i] == '\n'.code.toByte()) i++
        if (i < raw.size && raw[i] == '\r'.code.toByte()) i++
        if (i < raw.size && raw[i] == '\n'.code.toByte()) i++
        return i
    }

    companion object {
        private fun findHeaderEnd(b: ByteArray): Int {
            for (i in 0 until b.size - 1) {
                if (b[i] == '\n'.code.toByte() && b[i + 1] == '\n'.code.toByte()) return i
                if (i + 3 < b.size && b[i] == '\r'.code.toByte() && b[i + 1] == '\n'.code.toByte() && b[i + 2] == '\r'.code.toByte() && b[i + 3] == '\n'.code.toByte()) return i
            }
            return b.size
        }

        private fun parseHeaders(text: String): List<Pair<String, String>> {
            val unfolded = text.replace(Regex("\r?\n[ \t]+"), " ")
            return unfolded.split(Regex("\r?\n")).mapNotNull { l -> l.indexOf(':').takeIf { it > 0 }?.let { l.substring(0, it).trim() to l.substring(it + 1).trim() } }
        }

        fun paramOf(header: String, name: String): String? =
            Regex("(?i)(?:^|;)\\s*" + Regex.escape(name) + "\\s*=\\s*(\"([^\"]*)\"|[^;\\s]+)").find(header)?.let { it.groupValues[2].ifEmpty { it.groupValues[1] } }

        /** Splits a multipart body on its boundary, keeping each part's bytes exactly (without the CRLF before the next delimiter). */
        fun splitMultipart(body: ByteArray, boundary: String): List<ByteArray> {
            val delim = "--$boundary".toByteArray(Charsets.ISO_8859_1)
            val starts = mutableListOf<Int>()
            var i = 0
            while (i <= body.size - delim.size) {
                val atLineStart = i == 0 || body[i - 1] == '\n'.code.toByte()
                if (atLineStart && (delim.indices).all { body[i + it] == delim[it] }) starts += i
                i++
            }
            val parts = mutableListOf<ByteArray>()
            for (k in 0 until starts.size - 1) {
                var s = starts[k] + delim.size
                while (s < body.size && body[s] != '\n'.code.toByte()) s++ // rest of the delimiter line
                s++
                var e = starts[k + 1]
                if (e > 0 && body[e - 1] == '\n'.code.toByte()) e--
                if (e > 0 && body[e - 1] == '\r'.code.toByte()) e--
                if (e > s) parts += body.copyOfRange(s, e)
            }
            return parts
        }

        private fun quotedPrintable(b: ByteArray): ByteArray {
            val out = java.io.ByteArrayOutputStream()
            var i = 0
            while (i < b.size) {
                val c = b[i]
                if (c == '='.code.toByte()) {
                    if (i + 1 < b.size && (b[i + 1] == '\r'.code.toByte() || b[i + 1] == '\n'.code.toByte())) {
                        i += if (i + 2 < b.size && b[i + 1] == '\r'.code.toByte() && b[i + 2] == '\n'.code.toByte()) 3 else 2
                        continue
                    }
                    if (i + 2 < b.size) {
                        val hex = String(byteArrayOf(b[i + 1], b[i + 2]), Charsets.ISO_8859_1).toIntOrNull(16)
                        if (hex != null) { out.write(hex); i += 3; continue }
                    }
                }
                out.write(c.toInt()); i++
            }
            return out.toByteArray()
        }
    }
}
