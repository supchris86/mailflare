package com.williamsfyi.post.compose

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration

/**
 * Formatting while writing (Sterna): the message is written with light marks — **bold**, *italic*, ~~struck~~,
 * `code`, [links](https://…), "- " lists, "1. " lists and "> " quotes — shown styled as you type, and sent as a
 * formatted (HTML) message with a plain-text version alongside.
 */
object RichText {
    private val BOLD = Regex("""\*\*(?=\S)(.+?)(?<=\S)\*\*""")
    private val ITALIC = Regex("""(?<![*\w])[*_](?=\S)(.+?)(?<=\S)[*_](?![*\w])""")
    private val STRIKE = Regex("""~~(?=\S)(.+?)(?<=\S)~~""")
    private val CODE = Regex("""`([^`\n]+)`""")
    private val LINK = Regex("""\[([^\]\n]+)]\((https?://[^)\s]+|mailto:[^)\s]+)\)""")
    private val URL = Regex("""(?<!["'=(\w])(https?://[^\s<]+[^\s<.,;:!?)\]'"])""")
    private val LIST = Regex("""^\s*([-*•]|\d+[.)])\s+""")

    /** Whether the text uses any formatting (otherwise it goes as plain text only). */
    @JvmStatic
    fun hasFormatting(text: String): Boolean = !text.contains("-----BEGIN PGP") && (
        BOLD.containsMatchIn(text) || STRIKE.containsMatchIn(text) || LINK.containsMatchIn(text) || CODE.containsMatchIn(text) ||
            ITALIC.containsMatchIn(text) || text.lineSequence().any { LIST.containsMatchIn(it) && !it.trimStart().startsWith("-- ") })

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun inline(raw: String): String {
        // Code first, so marks inside it stay as typed.
        val codes = mutableListOf<String>()
        var s = CODE.replace(raw) { m -> codes += m.groupValues[1]; "\u0000${codes.size - 1}\u0000" }
        val links = mutableListOf<Pair<String, String>>()
        s = LINK.replace(s) { m -> links += m.groupValues[1] to m.groupValues[2]; "\u0001${links.size - 1}\u0001" }
        s = esc(s)
        s = URL.replace(s) { m -> "<a href=\"${m.value}\">${m.value}</a>" }
        s = BOLD.replace(s) { "<b>${it.groupValues[1]}</b>" }
        s = STRIKE.replace(s) { "<s>${it.groupValues[1]}</s>" }
        s = ITALIC.replace(s) { "<i>${it.groupValues[1]}</i>" }
        s = Regex("\u0001(\\d+)\u0001").replace(s) { m -> links[m.groupValues[1].toInt()].let { (t, u) -> "<a href=\"${esc(u)}\">${esc(t)}</a>" } }
        s = Regex("\u0000(\\d+)\u0000").replace(s) { m -> "<code style=\"font-family:monospace;background:#8882;padding:0 3px;border-radius:3px\">${esc(codes[m.groupValues[1].toInt()])}</code>" }
        return s
    }

    /** The message as HTML. */
    @JvmStatic
    fun toHtml(text: String): String {
        val out = StringBuilder("<div dir=\"auto\" style=\"font-family:sans-serif\">")
        val lines = text.replace("\r\n", "\n").split('\n')
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            when {
                line.startsWith(">") -> {
                    val quoted = mutableListOf<String>()
                    while (i < lines.size && lines[i].startsWith(">")) { quoted += lines[i].removePrefix(">").removePrefix(" "); i++ }
                    out.append("<blockquote style=\"margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex\">")
                        .append(toHtml(quoted.joinToString("\n")).removePrefix("<div dir=\"auto\" style=\"font-family:sans-serif\">").removeSuffix("</div>"))
                        .append("</blockquote>")
                    continue
                }
                LIST.containsMatchIn(line) && line.trimStart() != "-- " -> {
                    val ordered = line.trimStart().first().isDigit()
                    out.append(if (ordered) "<ol>" else "<ul>")
                    while (i < lines.size && LIST.containsMatchIn(lines[i]) && lines[i].trimStart().first().isDigit() == ordered) {
                        out.append("<li>").append(inline(lines[i].replaceFirst(LIST, ""))).append("</li>")
                        i++
                    }
                    out.append(if (ordered) "</ol>" else "</ul>")
                    continue
                }
                line.isBlank() -> out.append("<br>")
                else -> out.append(inline(line)).append("<br>")
            }
            i++
        }
        return out.append("</div>").toString()
    }

    /** The plain-text version: marks taken out, links written as "text (address)". */
    @JvmStatic
    fun toPlain(text: String): String = text.lineSequence().joinToString("\n") { l ->
        var s = LINK.replace(l) { "${it.groupValues[1]} (${it.groupValues[2]})" }
        s = BOLD.replace(s) { it.groupValues[1] }
        s = STRIKE.replace(s) { it.groupValues[1] }
        s = ITALIC.replace(s) { it.groupValues[1] }
        CODE.replace(s) { it.groupValues[1] }
    }

    /** Shows the formatting while typing: styled text, with the marks themselves faded. */
    class Styled(private val mark: Color, private val link: Color) : VisualTransformation {
        override fun filter(text: AnnotatedString): TransformedText {
            val s = text.text
            val b = AnnotatedString.Builder(s)
            fun fade(a: Int, z: Int) = b.addStyle(SpanStyle(color = mark), a, z)
            BOLD.findAll(s).forEach { m -> b.addStyle(SpanStyle(fontWeight = FontWeight.Bold), m.range.first, m.range.last + 1); fade(m.range.first, m.range.first + 2); fade(m.range.last - 1, m.range.last + 1) }
            ITALIC.findAll(s).forEach { m -> b.addStyle(SpanStyle(fontStyle = FontStyle.Italic), m.range.first, m.range.last + 1); fade(m.range.first, m.range.first + 1); fade(m.range.last, m.range.last + 1) }
            STRIKE.findAll(s).forEach { m -> b.addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), m.range.first, m.range.last + 1); fade(m.range.first, m.range.first + 2); fade(m.range.last - 1, m.range.last + 1) }
            CODE.findAll(s).forEach { m -> b.addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = mark.copy(alpha = 0.15f)), m.range.first, m.range.last + 1) }
            LINK.findAll(s).forEach { m ->
                val t = m.groups[1]!!.range
                b.addStyle(SpanStyle(color = link, textDecoration = TextDecoration.Underline), t.first, t.last + 1)
                fade(m.range.first, t.first); fade(t.last + 1, m.range.last + 1)
            }
            var at = 0
            s.split('\n').forEach { line ->
                LIST.find(line)?.let { m -> b.addStyle(SpanStyle(color = link, fontWeight = FontWeight.Bold), at + m.range.first, at + m.range.last + 1) }
                if (line.startsWith(">")) b.addStyle(SpanStyle(color = mark), at, at + line.length)
                at += line.length + 1
            }
            return TransformedText(b.toAnnotatedString(), OffsetMapping.Identity)
        }
    }
}
