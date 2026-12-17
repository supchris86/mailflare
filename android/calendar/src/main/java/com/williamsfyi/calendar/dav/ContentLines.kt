package com.williamsfyi.calendar.dav

/**
 * iCalendar (RFC 5545) and vCard (RFC 6350/2426) share one text format: content lines
 * `GROUP.NAME;PARAM=value:value`, folded at 75 octets, nested in BEGIN/END blocks. Post Calendar reads and
 * writes that format here, keeping every line it doesn't understand so nothing is lost on a round trip.
 */
class Property(
    var name: String,
    var value: String,
    val params: MutableList<Pair<String, String>> = mutableListOf(),
    var group: String? = null,
) {
    /** The line as read, written back unchanged while the property is untouched. */
    internal var raw: String? = null
    private var snapshot: String? = null
    internal fun remember(line: String) { raw = line; snapshot = fingerprint() }
    internal fun unchanged() = raw != null && snapshot == fingerprint()
    private fun fingerprint() = "$group|$name|$value|$params"

    /** A parameter's value (first match, case-insensitive name), without quotes. */
    fun param(name: String): String? = params.firstOrNull { it.first.equals(name, true) }?.second
    fun setParam(name: String, value: String?) {
        params.removeAll { it.first.equals(name, true) }
        if (value != null) params += name.uppercase() to value
    }
    /** TYPE values, upper case (TYPE=HOME,WORK or TYPE=home;TYPE=pref). */
    val types: Set<String> get() = params.filter { it.first.equals("TYPE", true) }.flatMap { it.second.split(',') }.map { it.trim().uppercase() }.filter { it.isNotEmpty() }.toSet()

    override fun toString() = "$name:$value"
}

class Component(val name: String) {
    val props = mutableListOf<Property>()
    val children = mutableListOf<Component>()

    fun prop(name: String): Property? = props.firstOrNull { it.name.equals(name, true) }
    fun all(name: String): List<Property> = props.filter { it.name.equals(name, true) }
    fun value(name: String): String? = prop(name)?.value
    fun remove(vararg names: String) { props.removeAll { p -> names.any { p.name.equals(it, true) } } }
    fun set(name: String, value: String?, vararg params: Pair<String, String>): Property? {
        val at = props.indexOfFirst { it.name.equals(name, true) }
        remove(name)
        if (value == null) return null
        val p = Property(name.uppercase(), value, params.toMutableList())
        if (at >= 0) props.add(at.coerceAtMost(props.size), p) else props += p
        return p
    }
    fun add(name: String, value: String, vararg params: Pair<String, String>): Property = Property(name.uppercase(), value, params.toMutableList()).also { props += it }
    fun components(name: String) = children.filter { it.name.equals(name, true) }
}

object ContentLines {
    /** The top-level components of a document (VCALENDAR, or one VCARD per contact). */
    fun parse(text: String): List<Component> {
        val roots = mutableListOf<Component>()
        val stack = ArrayDeque<Component>()
        for (line in unfold(text)) {
            val p = parseLine(line) ?: continue
            when {
                p.name.equals("BEGIN", true) -> {
                    val c = Component(p.value.trim().uppercase())
                    if (stack.isEmpty()) roots += c else stack.last().children += c
                    stack.addLast(c)
                }
                p.name.equals("END", true) -> if (stack.isNotEmpty()) stack.removeLast()
                else -> stack.lastOrNull()?.props?.add(p)
            }
        }
        return roots
    }

    private fun unfold(text: String): List<String> {
        val out = mutableListOf<String>()
        for (raw in text.replace("\r\n", "\n").replace('\r', '\n').split('\n')) {
            if ((raw.startsWith(" ") || raw.startsWith("\t")) && out.isNotEmpty()) out[out.size - 1] = out.last() + raw.substring(1)
            else if (raw.isNotEmpty()) out += raw
        }
        return out
    }

    /** One unfolded line, or null when it isn't a content line. */
    fun parseLine(line: String): Property? {
        var i = 0
        val n = line.length
        while (i < n && line[i] != ';' && line[i] != ':') i++
        if (i >= n || i == 0) return null
        var name = line.substring(0, i)
        var group: String? = null
        name.lastIndexOf('.').takeIf { it > 0 }?.let { group = name.substring(0, it); name = name.substring(it + 1) }
        val params = mutableListOf<Pair<String, String>>()
        while (i < n && line[i] == ';') {
            i++
            val eq = i
            while (i < n && line[i] != '=' && line[i] != ';' && line[i] != ':') i++
            val pname = line.substring(eq, i)
            if (i < n && line[i] == '=') {
                i++
                val value = StringBuilder()
                while (i < n && line[i] != ';' && line[i] != ':') {
                    if (line[i] == '"') {
                        i++
                        while (i < n && line[i] != '"') { value.append(line[i]); i++ }
                        if (i < n) i++
                    } else { value.append(line[i]); i++ }
                }
                params += pname to value.toString()
            } else {
                // vCard 2.1 style: a bare TYPE value (";HOME").
                params += "TYPE" to pname
            }
        }
        if (i >= n || line[i] != ':') return null
        return Property(name.uppercase(), line.substring(i + 1), params, group).also { it.remember(line) }
    }

    fun write(c: Component): String = StringBuilder().also { write(c, it) }.toString()

    private fun write(c: Component, out: StringBuilder) {
        fold("BEGIN:${c.name}", out)
        for (p in c.props) fold(line(p), out)
        for (child in c.children) write(child, out)
        fold("END:${c.name}", out)
    }

    fun line(p: Property): String = if (p.unchanged()) p.raw!! else buildString {
        p.group?.let { append(it).append('.') }
        append(p.name)
        for ((k, v) in p.params) {
            append(';').append(k.uppercase()).append('=')
            val quote = v.isEmpty() || v.contains(':') || v.contains(';') || (v.contains(',') && !k.equals("TYPE", true))
            if (quote) append('"').append(v.replace("\"", "")).append('"') else append(v)
        }
        append(':').append(p.value)
    }

    /** Folds a line at 75 octets without splitting a UTF-8 character, ending it with CRLF. */
    private fun fold(line: String, out: StringBuilder) {
        var octets = 0
        var first = true
        for (ch in line.codePoints().toArray()) {
            val s = String(Character.toChars(ch))
            val size = s.toByteArray(Charsets.UTF_8).size
            if (octets + size > (if (first) 75 else 74)) {
                out.append("\r\n ")
                octets = 0
                first = false
            }
            out.append(s)
            octets += size
        }
        out.append("\r\n")
    }

    /** TEXT values: `\n`, `\,`, `\;` and `\\` (RFC 5545 section 3.3.11). */
    fun unescape(value: String): String {
        if (!value.contains('\\')) return value
        val sb = StringBuilder(value.length)
        var i = 0
        while (i < value.length) {
            val c = value[i]
            if (c == '\\' && i + 1 < value.length) {
                when (val next = value[i + 1]) { 'n', 'N' -> sb.append('\n'); else -> sb.append(next) }
                i += 2
            } else { sb.append(c); i++ }
        }
        return sb.toString()
    }

    fun escape(value: String): String = buildString(value.length + 8) {
        for (c in value.replace("\r\n", "\n")) when (c) {
            '\\' -> append("\\\\"); ';' -> append("\\;"); ',' -> append("\\,"); '\n' -> append("\\n"); '\r' -> {}
            else -> append(c)
        }
    }

    /** A structured value split at unescaped `;` (vCard N and ADR), each part unescaped. */
    fun parts(value: String, separator: Char = ';'): List<String> {
        val out = mutableListOf<String>()
        val cur = StringBuilder()
        var i = 0
        while (i < value.length) {
            val c = value[i]
            if (c == '\\' && i + 1 < value.length) { cur.append(c).append(value[i + 1]); i += 2; continue }
            if (c == separator) { out += unescape(cur.toString()); cur.clear() } else cur.append(c)
            i++
        }
        out += unescape(cur.toString())
        return out
    }
}
