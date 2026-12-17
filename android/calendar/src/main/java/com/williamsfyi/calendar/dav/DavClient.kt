package com.williamsfyi.calendar.dav

import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** A WebDAV answer Post Calendar can't use. [code] is the HTTP status (0: no answer). */
open class DavException(val code: Int, message: String) : IOException(message)

/** The app password was refused (revoked, or calendar and contacts sync was turned off on the server). */
class DavAuthException(code: Int, message: String) : DavException(code, message)

/** The server forgot the sync-token: list the collection again. */
class DavSyncTokenException : DavException(403, "The server no longer knows this sync position")

/** A calendar or address book on the server. */
data class DavCollection(
    val url: HttpUrl,
    val name: String,
    /** #RRGGBB or #RRGGBBAA, when the server gives one. */
    val color: String?,
    val readOnly: Boolean,
    val syncToken: String?,
    val ctag: String?,
)

/** What a PUT or DELETE answered: the status, and the new ETag when the server sent one. */
data class DavWrite(val code: Int, val etag: String?)

/**
 * A small CalDAV and CardDAV client (RFC 4918, 4791, 6352, 6578) over OkHttp, signing in with a
 * Mailflare app password (HTTP Basic; Mailflare ignores the user name). It follows the standard
 * discovery from the server's address, so it works with other CalDAV/CardDAV servers too.
 */
class DavClient(
    username: String,
    password: String,
    base: OkHttpClient = DEFAULT_HTTP,
) {
    companion object {
        private val DEFAULT_HTTP: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .build()
        private val XML = "application/xml; charset=utf-8".toMediaType()
        const val ICS = "text/calendar; charset=utf-8"
        const val VCF = "text/vcard; charset=utf-8"
        private const val USER_AGENT = "Post Calendar (Android) CalDAV/CardDAV"

        fun quoteEtag(etag: String) = if (etag.startsWith("\"") || etag.startsWith("W/")) etag else "\"$etag\""
    }

    private val auth = Credentials.basic(username.ifBlank { "post" }, password.filterNot { it.isWhitespace() }, Charsets.UTF_8)
    // Redirects only within the same host: the password must not follow a redirect to another server.
    private val http = base.newBuilder().followRedirects(false).followSslRedirects(false).build()

    private fun request(url: HttpUrl) = Request.Builder().url(url)
        .header("Authorization", auth)
        .header("User-Agent", USER_AGENT)

    /** Runs a request, following up to five same-host redirects (keeping the method, as WebDAV needs). */
    private fun call(first: HttpUrl, build: (HttpUrl) -> Request): Pair<Response, HttpUrl> {
        var url = first
        repeat(6) {
            val res = try { http.newCall(build(url)).execute() } catch (e: IOException) {
                throw DavException(0, "Couldn't reach ${url.host}: ${e.message ?: e.javaClass.simpleName}")
            }
            if (res.code in setOf(301, 302, 303, 307, 308)) {
                val to = res.header("Location")?.let { url.resolve(it) }
                res.close()
                if (to == null || to.host != url.host || (url.isHttps && !to.isHttps)) throw DavException(res.code, "The server sent Post Calendar somewhere else")
                url = to
                return@repeat
            }
            if (res.code == 401) { res.close(); throw DavAuthException(401, "The app password wasn't accepted") }
            return res to url
        }
        throw DavException(0, "Too many redirects")
    }

    private fun multistatus(method: String, url: HttpUrl, depth: String, body: String): Pair<MultiStatus, HttpUrl> {
        val (res, at) = call(url) { u -> request(u).header("Depth", depth).method(method, body.toRequestBody(XML)).build() }
        res.use {
            val text = it.body?.string().orEmpty()
            if (it.code == 207) return (MultiStatusParser.parse(text) ?: throw DavException(it.code, "The server's answer couldn't be read")) to at
            if (text.contains("valid-sync-token") && (it.code == 403 || it.code == 409)) throw DavSyncTokenException()
            if (it.code == 403) throw DavAuthException(403, text.take(200).ifBlank { "The server refused (403)" })
            throw DavException(it.code, "The server answered $method with ${it.code}")
        }
    }

    fun propfind(url: HttpUrl, depth: Int, vararg props: Pair<String, String>): Pair<MultiStatus, HttpUrl> {
        val prefixes = mapOf(NS.DAV to "d", NS.CALDAV to "c", NS.CARDDAV to "cr", NS.APPLE to "a", NS.CS to "cs")
        val body = buildString {
            append("""<?xml version="1.0" encoding="utf-8"?><d:propfind""")
            prefixes.forEach { (ns, p) -> append(""" xmlns:$p="$ns"""") }
            append("><d:prop>")
            props.forEach { (ns, name) -> append("<${prefixes[ns]}:$name/>") }
            append("</d:prop></d:propfind>")
        }
        return multistatus("PROPFIND", url, depth.toString(), body)
    }

    fun report(url: HttpUrl, depth: Int, body: String): MultiStatus = multistatus("REPORT", url, depth.toString(), body).first

    /** GET of one resource: its body and ETag. Null when it's gone. */
    fun get(url: HttpUrl): Pair<String, String?>? {
        val (res, _) = call(url) { u -> request(u).get().build() }
        return res.use {
            if (it.code == 404 || it.code == 410) return null
            if (!it.isSuccessful) throw DavException(it.code, "The server answered GET with ${it.code}")
            it.body?.string().orEmpty() to it.header("ETag")
        }
    }

    /** PUT: a new resource with [ifNoneMatch], or a change to the one with [ifMatch] (412 when it changed on the server). */
    fun put(url: HttpUrl, body: String, contentType: String, ifMatch: String? = null, ifNoneMatch: Boolean = false): DavWrite {
        val (res, _) = call(url) { u ->
            request(u).put(body.toRequestBody(contentType.toMediaType())).apply {
                if (ifMatch != null) header("If-Match", quoteEtag(ifMatch))
                if (ifNoneMatch) header("If-None-Match", "*")
            }.build()
        }
        return res.use { DavWrite(it.code, it.header("ETag")) }
    }

    fun delete(url: HttpUrl, ifMatch: String?): DavWrite {
        val (res, _) = call(url) { u -> request(u).delete().apply { if (ifMatch != null) header("If-Match", quoteEtag(ifMatch)) }.build() }
        return res.use { DavWrite(it.code, null) }
    }

    // --------------------------------------------------------------------------------------------
    // Discovery (RFC 6764): /.well-known, the principal, its home set, the collections in it
    // --------------------------------------------------------------------------------------------

    enum class Kind(val wellKnown: String, val homeNs: String, val home: String, val typeNs: String, val type: String) {
        CALENDAR("/.well-known/caldav", NS.CALDAV, "calendar-home-set", NS.CALDAV, "calendar"),
        CONTACTS("/.well-known/carddav", NS.CARDDAV, "addressbook-home-set", NS.CARDDAV, "addressbook"),
    }

    /** The home set (where the calendars or address books are) for the account at [origin]. */
    fun homeSet(origin: HttpUrl, kind: Kind): HttpUrl {
        val starts = listOfNotNull(origin.resolve(kind.wellKnown), origin.resolve("/dav/"), origin.resolve("/"))
        var lastError: DavException? = null
        for (start in starts) {
            try {
                val (ms, at) = propfind(start, 0, NS.DAV to "current-user-principal", kind.homeNs to kind.home)
                val r = ms.responses.firstOrNull() ?: continue
                r.prop(kind.homeNs, kind.home)?.hrefs()?.firstOrNull()?.let { return at.resolve(it)!! }
                val principal = r.prop(NS.DAV, "current-user-principal")?.hrefs()?.firstOrNull()?.let { at.resolve(it) } ?: continue
                val (pms, pat) = propfind(principal, 0, kind.homeNs to kind.home)
                pms.responses.firstOrNull()?.prop(kind.homeNs, kind.home)?.hrefs()?.firstOrNull()?.let { return pat.resolve(it)!! }
            } catch (e: DavAuthException) {
                throw e
            } catch (e: DavException) {
                lastError = e
            }
        }
        throw lastError ?: DavException(404, if (kind == Kind.CALENDAR) "This server has no calendar sync (CalDAV)" else "This server has no contacts sync (CardDAV)")
    }

    /** The calendars (that hold events) or address books in [home]. */
    fun collections(home: HttpUrl, kind: Kind): List<DavCollection> {
        val (ms, at) = propfind(
            home, 1,
            NS.DAV to "resourcetype", NS.DAV to "displayname", NS.DAV to "sync-token", NS.CS to "getctag",
            NS.APPLE to "calendar-color", NS.CALDAV to "supported-calendar-component-set", NS.DAV to "current-user-privilege-set",
        )
        return ms.responses.mapNotNull { r ->
            val type = r.prop(NS.DAV, "resourcetype") ?: return@mapNotNull null
            if (!type.has(kind.typeNs, kind.type)) return@mapNotNull null
            if (kind == Kind.CALENDAR) {
                // A calendar for tasks only (VTODO) has no events to show.
                val comps = r.prop(NS.CALDAV, "supported-calendar-component-set")?.all(NS.CALDAV, "comp")?.mapNotNull { it.attrs["name"]?.uppercase() }
                if (!comps.isNullOrEmpty() && "VEVENT" !in comps) return@mapNotNull null
            }
            val privileges = r.prop(NS.DAV, "current-user-privilege-set")
            val writable = privileges == null || privileges.find(NS.DAV, "write") != null || privileges.find(NS.DAV, "write-content") != null || privileges.find(NS.DAV, "all") != null
            val url = at.resolve(r.href) ?: return@mapNotNull null
            DavCollection(
                url = url,
                name = r.text(NS.DAV, "displayname") ?: url.pathSegments.lastOrNull { it.isNotEmpty() } ?: "Calendar",
                color = r.text(NS.APPLE, "calendar-color"),
                readOnly = !writable,
                syncToken = r.text(NS.DAV, "sync-token"),
                ctag = r.text(NS.CS, "getctag"),
            )
        }
    }

    /** The current sync-token and ctag of one collection. */
    fun position(collection: HttpUrl): Pair<String?, String?> {
        val (ms, _) = propfind(collection, 0, NS.DAV to "sync-token", NS.CS to "getctag")
        val r = ms.responses.firstOrNull()
        return r?.text(NS.DAV, "sync-token") to r?.text(NS.CS, "getctag")
    }

    /** Every member of a collection with its ETag (name → etag), for a full comparison. */
    fun etags(collection: HttpUrl): Map<String, String?> {
        val (ms, at) = propfind(collection, 1, NS.DAV to "getetag", NS.DAV to "resourcetype")
        val base = collection.encodedPath
        return ms.responses.mapNotNull { r ->
            val url = at.resolve(r.href) ?: return@mapNotNull null
            if (url.encodedPath.trimEnd('/') == base.trimEnd('/')) return@mapNotNull null
            if (r.prop(NS.DAV, "resourcetype")?.children?.isNotEmpty() == true) return@mapNotNull null
            memberName(collection, url)?.let { it to r.text(NS.DAV, "getetag") }
        }.toMap()
    }

    /** What changed since [token]: changed members (name → etag), removed names, and the new token. */
    data class Changes(val changed: Map<String, String?>, val removed: Set<String>, val token: String?, val more: Boolean)

    fun changes(collection: HttpUrl, token: String): Changes {
        val body = """<?xml version="1.0" encoding="utf-8"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>${XmlTree.escape(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>"""
        val ms = report(collection, 1, body)
        val changed = mutableMapOf<String, String?>()
        val removed = mutableSetOf<String>()
        var more = false
        for (r in ms.responses) {
            val url = collection.resolve(r.href) ?: continue
            if (url.encodedPath.trimEnd('/') == collection.encodedPath.trimEnd('/')) { if (r.status == 507) more = true; continue }
            val name = memberName(collection, url) ?: continue
            if (r.status == 404 || r.status == 410) removed += name else changed[name] = r.text(NS.DAV, "getetag")
        }
        return Changes(changed, removed, ms.syncToken, more)
    }

    /** The bodies of these members (name → body and ETag), via calendar-multiget or addressbook-multiget. */
    fun multiget(collection: HttpUrl, kind: Kind, names: Collection<String>): Map<String, Pair<String, String?>> {
        val out = mutableMapOf<String, Pair<String, String?>>()
        for (chunk in names.chunked(50)) {
            val (ns, reportName, data) = if (kind == Kind.CALENDAR) Triple(NS.CALDAV, "calendar-multiget", "calendar-data") else Triple(NS.CARDDAV, "addressbook-multiget", "address-data")
            val body = buildString {
                append("""<?xml version="1.0" encoding="utf-8"?><x:$reportName xmlns:d="DAV:" xmlns:x="$ns"><d:prop><d:getetag/><x:$data/></d:prop>""")
                chunk.forEach { append("<d:href>").append(XmlTree.escape(collection.resolve(it)!!.encodedPath)).append("</d:href>") }
                append("</x:$reportName>")
            }
            val ms = report(collection, 1, body)
            for (r in ms.responses) {
                val url = collection.resolve(r.href) ?: continue
                val name = memberName(collection, url) ?: continue
                val text = r.prop(ns, data)?.text ?: continue
                out[name] = text to r.text(NS.DAV, "getetag")
            }
        }
        return out
    }

    /** A member's name in its collection ("abc.ics"), or null for anything outside it. */
    fun memberName(collection: HttpUrl, member: HttpUrl): String? {
        val base = collection.encodedPath.let { if (it.endsWith("/")) it else "$it/" }
        val path = member.encodedPath
        if (!path.startsWith(base)) return null
        val rest = path.removePrefix(base).trimEnd('/')
        if (rest.isEmpty() || rest.contains('/')) return null
        return HttpUrl.Builder().scheme("https").host("x").addEncodedPathSegment(rest).build().pathSegments.first()
    }
}
