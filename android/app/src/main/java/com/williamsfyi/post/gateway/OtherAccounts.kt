package com.williamsfyi.post.gateway

import android.app.Application
import com.williamsfyi.post.data.await
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import rs.ltt.android.LttrsApplication
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.repository.MainRepository
import rs.ltt.jmap.client.JmapClient
import rs.ltt.jmap.client.http.BasicAuthHttpAuthentication
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.common.entity.capability.MailAccountCapability

/** Adding an IMAP mailbox: its servers (found for you where possible), a test, then it shows up as a Post account. */
object OtherAccounts {
    data class Endpoint(val host: String, val port: Int, val tls: String)
    data class Detected(val imap: Endpoint, val smtp: Endpoint, val source: String, val note: String)

    /** Known providers, as in Post for Windows. */
    fun preset(domain: String): Detected? {
        fun d(i: Endpoint, s: Endpoint, note: String = "") = Detected(i, s, "preset", note)
        return when (domain) {
            "gmail.com", "googlemail.com" -> d(Endpoint("imap.gmail.com", 993, "tls"), Endpoint("smtp.gmail.com", 465, "tls"),
                "Gmail needs an app password: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.")
            "outlook.com", "hotmail.com", "live.com", "msn.com" -> d(Endpoint("outlook.office365.com", 993, "tls"), Endpoint("smtp-mail.outlook.com", 587, "starttls"),
                "Outlook.com no longer accepts passwords from other apps. Sign in with Microsoft is coming to Post.")
            "icloud.com", "me.com", "mac.com" -> d(Endpoint("imap.mail.me.com", 993, "tls"), Endpoint("smtp.mail.me.com", 587, "starttls"),
                "iCloud needs an app-specific password from account.apple.com (Sign-In and Security).")
            "yahoo.com", "ymail.com", "rocketmail.com" -> d(Endpoint("imap.mail.yahoo.com", 993, "tls"), Endpoint("smtp.mail.yahoo.com", 465, "tls"),
                "Yahoo needs an app password from Account security in your Yahoo account.")
            "aol.com" -> d(Endpoint("imap.aol.com", 993, "tls"), Endpoint("smtp.aol.com", 465, "tls"), "AOL needs an app password from Account security in your AOL account.")
            "fastmail.com", "fastmail.fm" -> d(Endpoint("imap.fastmail.com", 993, "tls"), Endpoint("smtp.fastmail.com", 465, "tls"), "Fastmail needs an app password from Settings → Privacy & Security.")
            "zoho.com", "zohomail.com" -> d(Endpoint("imap.zoho.com", 993, "tls"), Endpoint("smtp.zoho.com", 465, "tls"))
            "gmx.com", "gmx.net", "gmx.de" -> d(Endpoint("imap.gmx.com", 993, "tls"), Endpoint("mail.gmx.com", 587, "starttls"))
            "mail.com" -> d(Endpoint("imap.mail.com", 993, "tls"), Endpoint("smtp.mail.com", 587, "starttls"))
            else -> null
        }
    }

    private val http = OkHttpClient.Builder().callTimeout(12, TimeUnit.SECONDS).build()

    /** The servers for an address: a known provider, Thunderbird's directory, or the usual names. */
    suspend fun detect(email: String): Detected = withContext(Dispatchers.IO) {
        val domain = email.substringAfterLast('@', "").trim().lowercase()
        preset(domain)?.let { return@withContext it }
        if (domain.isNotEmpty() && domain.all { it.isLetterOrDigit() || it == '.' || it == '-' }) {
            runCatching {
                http.newCall(Request.Builder().url("https://autoconfig.thunderbird.net/v1.1/$domain").build()).execute().use { r ->
                    if (r.isSuccessful) parseIspdb(r.body?.string().orEmpty()) else null
                }
            }.getOrNull()?.let { return@withContext it }
        }
        Detected(Endpoint("imap.$domain", 993, "tls"), Endpoint("smtp.$domain", 465, "tls"), "guess",
            "These are the usual names; check them with your provider if the test fails.")
    }

    fun parseIspdb(xml: String): Detected? {
        fun server(tag: String, type: String): Endpoint? {
            val block = Regex("<$tag[^>]*type=\"$type\"[^>]*>(.*?)</$tag>", RegexOption.DOT_MATCHES_ALL).find(xml)?.groupValues?.get(1) ?: return null
            fun f(n: String) = Regex("<$n>(.*?)</$n>").find(block)?.groupValues?.get(1)?.trim()
            val tls = when (f("socketType")?.uppercase()) { "SSL" -> "tls"; "STARTTLS" -> "starttls"; else -> return null }
            return Endpoint(f("hostname") ?: return null, f("port")?.toIntOrNull() ?: return null, tls)
        }
        val i = server("incomingServer", "imap") ?: return null
        val s = server("outgoingServer", "smtp") ?: return null
        return Detected(i, s, "ispdb", "")
    }

    /** What the gateway wants for a new IMAP + SMTP mailbox. */
    fun body(name: String, email: String, user: String, password: String, imap: Endpoint, smtp: Endpoint): JSONObject {
        fun ep(e: Endpoint) = JSONObject().put("host", e.host.trim()).put("port", e.port).put("tls", gatewayTls(e.tls)).put("username", user.trim().ifEmpty { email.trim() }).put("password", password)
        return JSONObject().put("name", name.trim().ifEmpty { email.trim() }).put("email", email.trim()).put("imap", ep(imap)).put("smtp", ep(smtp))
    }

    /** Where Post's POP3 store listens (gateway-pop3: POP3 mail served to the gateway as IMAP on this phone). */
    const val POP3_STORE_HOST = "127.0.0.1"
    const val POP3_STORE_PORT = 47824
    const val MICROSOFT_RELAY_PORT = 47825

    /** Whether a POP3 server is Microsoft's (Microsoft 365, Outlook.com), which takes only Microsoft's sign-in. */
    fun isMicrosoftHost(host: String) = host.trim().lowercase().let { it.endsWith("office365.com") || it.endsWith("outlook.com") }

    /**
     * A Microsoft 365 mailbox over POP3 with Microsoft's sign-in: POP3 from outlook.office365.com, sending through Post's
     * relay on this phone, both with the sign-in's key as the password.
     */
    fun microsoftPop3Body(name: String, email: String, key: String): JSONObject {
        val imap = JSONObject().put("host", POP3_STORE_HOST).put("port", POP3_STORE_PORT).put("tls", "plain")
            .put("username", "${email.trim()}|outlook.office365.com|995|tls").put("password", key)
        val out = JSONObject().put("host", POP3_STORE_HOST).put("port", MICROSOFT_RELAY_PORT).put("tls", "plain").put("username", email.trim()).put("password", key)
        return JSONObject().put("name", name.trim().ifEmpty { email.trim() }).put("email", email.trim()).put("imap", imap).put("smtp", out)
    }

    fun isPop3Port(port: Int) = port == 110 || port == 995

    /** The gateway's names for connection security: "tls", "starttls", or "plain" (no encryption). */
    fun gatewayTls(t: String) = if (t == "none") "plain" else t

    /**
     * A POP3 mailbox: the gateway's IMAP side points at Post's POP3 store, with the POP3 server in the user name
     * (user|host|port|tls) and the POP3 password; sending goes to the real SMTP server.
     */
    fun pop3Body(name: String, email: String, user: String, password: String, pop3: Endpoint, smtp: Endpoint): JSONObject {
        val login = user.trim().ifEmpty { email.trim() }
        val imap = JSONObject().put("host", POP3_STORE_HOST).put("port", POP3_STORE_PORT).put("tls", "plain")
            .put("username", "$login|${pop3.host.trim()}|${pop3.port}|${pop3.tls}").put("password", password)
        val out = JSONObject().put("host", smtp.host.trim()).put("port", smtp.port).put("tls", gatewayTls(smtp.tls)).put("username", login).put("password", password)
        return JSONObject().put("name", name.trim().ifEmpty { email.trim() }).put("email", email.trim()).put("imap", imap).put("smtp", out)
    }

    /**
     * Adds the mailbox to the gateway, then to Post: the gateway's JMAP session gains an account for it, which Post signs
     * in to (with the gateway's app password). Returns Post's id for the new account.
     */
    suspend fun add(app: Application, body: JSONObject): Long = withContext(Dispatchers.IO) {
        val added = Gateway.add(app, body) as? JSONObject
        val newId = added?.optString("id")?.ifBlank { null }
        linkAccounts(app, newId)
    }

    /** Makes sure every mailbox the gateway serves is an account in Post (and returns the one for [prefer], if given). */
    suspend fun linkAccounts(app: Application, prefer: String? = null): Long = withContext(Dispatchers.IO) {
        val owner = Gateway.ensure(app)
        val resource = (Gateway.BASE + "/.well-known/jmap").toHttpUrl()
        val auth = BasicAuthHttpAuthentication(owner.email, owner.appPassword)
        val session = JmapClient(auth, resource).session.await()
        val accounts = session.getAccounts(MailAccountCapability::class.java)
        val known = AppDatabase.getInstance(app).accountDao().accounts.await()
            .filter { it.credentials.username.equals(owner.email, ignoreCase = true) }
        val fresh = accounts.filterKeys { id -> known.none { it.accountId == id } }
        val repo = MainRepository(app)
        val id = if (fresh.isNotEmpty()) {
            val primary = prefer?.takeIf { it in fresh.keys } ?: fresh.keys.first()
            repo.insertAccountDiscoverSetupMessage(HttpAuthentication.Scheme.BASIC, owner.email, owner.appPassword, resource, primary, fresh).await().id
        } else known.firstOrNull { it.accountId == prefer }?.id ?: known.firstOrNull()?.id ?: throw Gateway.Failure("The mailbox was added, but no account appeared yet. Try again in a moment.")
        LttrsApplication.get(app).invalidateMostRecentlySelectedAccountId()
        repo.setSelectedAccount(id)
        id
    }
}
