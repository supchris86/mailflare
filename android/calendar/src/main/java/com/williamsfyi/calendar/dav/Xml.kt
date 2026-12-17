package com.williamsfyi.calendar.dav

import android.util.Xml
import java.io.StringReader
import org.xmlpull.v1.XmlPullParser

/** WebDAV, CalDAV and CardDAV namespaces. */
object NS {
    const val DAV = "DAV:"
    const val CALDAV = "urn:ietf:params:xml:ns:caldav"
    const val CARDDAV = "urn:ietf:params:xml:ns:carddav"
    const val APPLE = "http://apple.com/ns/ical/"
    const val CS = "http://calendarserver.org/ns/"
}

/** One element of a parsed WebDAV answer: its namespace, local name, text and children. */
class XmlElement(val ns: String, val name: String, val attrs: Map<String, String> = emptyMap()) {
    val children = mutableListOf<XmlElement>()
    var text: String = ""
        internal set

    fun child(ns: String, name: String): XmlElement? = children.firstOrNull { it.ns == ns && it.name == name }
    fun all(ns: String, name: String): List<XmlElement> = children.filter { it.ns == ns && it.name == name }
    fun has(ns: String, name: String) = child(ns, name) != null

    /** The first element with this name anywhere below (depth first). */
    fun find(ns: String, name: String): XmlElement? {
        for (c in children) {
            if (c.ns == ns && c.name == name) return c
            c.find(ns, name)?.let { return it }
        }
        return null
    }

    /** All the text below, trimmed (an `href` inside a property, say). */
    fun hrefs(): List<String> = buildList {
        fun walk(e: XmlElement) { if (e.ns == NS.DAV && e.name == "href") add(e.text.trim()) else e.children.forEach(::walk) }
        children.forEach(::walk)
    }

    override fun toString() = "{$ns}$name"
}

object XmlTree {
    /** Parses an XML document into elements. Null when it isn't XML. */
    fun parse(text: String): XmlElement? = runCatching {
        val p = Xml.newPullParser()
        p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true)
        p.setInput(StringReader(text))
        val stack = ArrayDeque<XmlElement>()
        var root: XmlElement? = null
        val texts = ArrayDeque<StringBuilder>()
        while (true) {
            when (p.next()) {
                XmlPullParser.START_TAG -> {
                    val attrs = (0 until p.attributeCount).associate { p.getAttributeName(it) to p.getAttributeValue(it) }
                    val e = XmlElement(p.namespace ?: "", p.name, attrs)
                    stack.lastOrNull()?.children?.add(e)
                    if (root == null) root = e
                    stack.addLast(e)
                    texts.addLast(StringBuilder())
                }
                XmlPullParser.TEXT, XmlPullParser.CDSECT, XmlPullParser.ENTITY_REF -> texts.lastOrNull()?.append(p.text ?: "")
                XmlPullParser.END_TAG -> {
                    val e = stack.removeLast()
                    e.text = texts.removeLast().toString()
                }
                XmlPullParser.END_DOCUMENT -> break
            }
        }
        root
    }.getOrNull()

    fun escape(s: String): String = buildString(s.length) {
        for (c in s) when (c) {
            '&' -> append("&amp;"); '<' -> append("&lt;"); '>' -> append("&gt;"); '"' -> append("&quot;")
            else -> append(c)
        }
    }
}

/** A `<D:response>` of a multistatus answer: the href, and per property its value when found (200). */
data class DavResponse(
    val href: String,
    /** The status of the response itself (sync-collection: 404 for a member that's gone), or null. */
    val status: Int?,
    /** Properties that came back with 200. */
    val props: List<XmlElement>,
) {
    fun prop(ns: String, name: String): XmlElement? = props.firstOrNull { it.ns == ns && it.name == name }
    fun text(ns: String, name: String): String? = prop(ns, name)?.text?.trim()?.ifEmpty { null }
}

/** A parsed `<D:multistatus>`: the responses and the sync-token, when there is one. */
data class MultiStatus(val responses: List<DavResponse>, val syncToken: String?)

object MultiStatusParser {
    private val STATUS = Regex("""HTTP/\S+\s+(\d{3})""")

    fun statusCode(line: String?): Int? = line?.let { STATUS.find(it)?.groupValues?.get(1)?.toIntOrNull() }

    fun parse(text: String): MultiStatus? {
        val root = XmlTree.parse(text) ?: return null
        if (root.ns != NS.DAV || root.name != "multistatus") return null
        val responses = root.all(NS.DAV, "response").mapNotNull { r ->
            val href = r.child(NS.DAV, "href")?.text?.trim() ?: return@mapNotNull null
            val status = statusCode(r.child(NS.DAV, "status")?.text)
            val props = r.all(NS.DAV, "propstat")
                .filter { (statusCode(it.child(NS.DAV, "status")?.text) ?: 200) in 200..299 }
                .flatMap { it.child(NS.DAV, "prop")?.children.orEmpty() }
            DavResponse(href, status, props)
        }
        return MultiStatus(responses, root.child(NS.DAV, "sync-token")?.text?.trim()?.ifEmpty { null })
    }
}
