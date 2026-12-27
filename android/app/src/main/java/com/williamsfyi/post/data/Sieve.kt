package com.williamsfyi.post.data

import android.app.Application
import android.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.repository.MuaAccess

/**
 * Server-side filters for JMAP servers that offer Sieve over JMAP (RFC 9661): Stalwart, Fastmail's successors,
 * Cyrus and others. Scripts are listed, read, checked, saved, turned on and off, and deleted with raw JMAP calls.
 */
class SieveApi(private val app: Application, private val accountId: Long) {
    class Failed(message: String) : Exception(message)

    data class Script(val id: String, val name: String, val blobId: String, val active: Boolean)

    /** What the server says about its Sieve: null when it has none. */
    data class Info(val extensions: Set<String>, val maxScripts: Int?, val implementation: String?)

    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    private val JSON = "application/json".toMediaType()
    private val USING = JSONArray(listOf("urn:ietf:params:jmap:core", "urn:ietf:params:jmap:sieve"))

    private suspend fun mua() = MuaAccess(app, accountId).mua.await()
    private suspend fun account() = AppDatabase.getInstance(app).accountDao().getAccount(accountId) ?: throw Failed("No such account")

    private suspend fun authed(builder: Request.Builder): Request {
        account().credentials.asHttpAuthentication().authenticate(builder)
        return builder.build()
    }

    /** Reads the session document itself, since Ltt.rs doesn't know the Sieve capability. */
    suspend fun info(): Info? = withContext(Dispatchers.IO) {
        runCatching {
            val m = mua()
            val session = m.jmapClient.session.await()
            val body = http.newCall(authed(Request.Builder().url(session.base).get())).execute().use { if (it.isSuccessful) it.body?.string() else null }
                ?: return@runCatching null
            val caps = JSONObject(body).optJSONObject("accounts")?.optJSONObject(m.accountId)?.optJSONObject("accountCapabilities")
                ?: return@runCatching null
            val sieve = caps.optJSONObject("urn:ietf:params:jmap:sieve") ?: return@runCatching null
            val ext = sieve.optJSONArray("sieveExtensions")?.let { a -> (0 until a.length()).map { a.getString(it).lowercase() }.toSet() } ?: emptySet()
            Info(ext, sieve.optInt("maxNumberScripts").takeIf { sieve.has("maxNumberScripts") && !sieve.isNull("maxNumberScripts") }, sieve.optString("implementation").ifBlank { null })
        }.getOrNull()
    }

    private suspend fun call(vararg calls: JSONArray): JSONArray = withContext(Dispatchers.IO) {
        val session = mua().jmapClient.session.await()
        val req = JSONObject().put("using", USING).put("methodCalls", JSONArray().apply { calls.forEach { put(it) } })
        val body = http.newCall(authed(Request.Builder().url(session.apiUrl).post(req.toString().toRequestBody(JSON)))).execute().use { r ->
            val text = r.body?.string()
            if (!r.isSuccessful) throw Failed("The server answered ${r.code}" + (text?.let { t -> runCatching { JSONObject(t).optString("detail") }.getOrNull()?.ifBlank { null }?.let { ": $it" } } ?: ""))
            text ?: throw Failed("The server sent nothing back")
        }
        val responses = JSONObject(body).optJSONArray("methodResponses") ?: throw Failed("The server sent no responses")
        for (i in 0 until responses.length()) {
            val r = responses.getJSONArray(i)
            if (r.optString(0) == "error") {
                val e = r.optJSONObject(1)
                throw Failed(e?.optString("description")?.ifBlank { null } ?: e?.optString("type") ?: "The server refused")
            }
        }
        responses
    }

    private suspend fun accountJmapId() = mua().accountId

    suspend fun scripts(): List<Script> {
        val r = call(JSONArray().put("SieveScript/get").put(JSONObject().put("accountId", accountJmapId()).put("ids", JSONObject.NULL)).put("g"))
        val list = r.getJSONArray(0).getJSONObject(1).optJSONArray("list") ?: return emptyList()
        return (0 until list.length()).map { list.getJSONObject(it) }.map {
            Script(it.getString("id"), it.optString("name").ifBlank { "Untitled" }, it.optString("blobId"), it.optBoolean("isActive"))
        }.sortedWith(compareByDescending<Script> { it.active }.thenBy { it.name.lowercase() })
    }

    suspend fun content(script: Script): String = withContext(Dispatchers.IO) {
        val m = mua()
        val url = m.jmapClient.session.await().getDownloadUrl(m.accountId, script.blobId, script.name + ".sieve", "application/sieve")
        http.newCall(authed(Request.Builder().url(url).get())).execute().use { r ->
            if (!r.isSuccessful) throw Failed("Couldn't download the script (${r.code})")
            r.body?.string().orEmpty()
        }
    }

    private suspend fun upload(text: String): String = withContext(Dispatchers.IO) {
        val m = mua()
        val url = m.jmapClient.session.await().getUploadUrl(m.accountId)
        http.newCall(authed(Request.Builder().url(url).post(text.toByteArray(Charsets.UTF_8).toRequestBody("application/sieve".toMediaType())))).execute().use { r ->
            val body = r.body?.string()
            if (!r.isSuccessful || body == null) throw Failed("Couldn't upload the script (${r.code})")
            JSONObject(body).getString("blobId")
        }
    }

    /** Null when the script is fine, else the server's explanation. */
    suspend fun validate(text: String): String? {
        val blob = upload(text)
        val r = call(JSONArray().put("SieveScript/validate").put(JSONObject().put("accountId", accountJmapId()).put("blobId", blob)).put("v"))
        val res = r.getJSONArray(0).getJSONObject(1)
        val err = res.optJSONObject("error") ?: return null
        return err.optString("description").ifBlank { err.optString("type").ifBlank { "The script has a mistake" } }
    }

    /** Creates (id == null) or replaces a script; [activate] true turns it on (and any other off), false turns all off. */
    suspend fun save(id: String?, name: String, text: String, activate: Boolean?): String {
        val blob = upload(text)
        val args = JSONObject().put("accountId", accountJmapId())
        val obj = JSONObject().put("name", name).put("blobId", blob)
        if (id == null) args.put("create", JSONObject().put("s", obj)) else args.put("update", JSONObject().put(id, obj))
        when (activate) {
            true -> args.put("onSuccessActivateScript", id ?: "#s")
            false -> args.put("onSuccessDeactivateScript", true)
            null -> {}
        }
        val res = call(JSONArray().put("SieveScript/set").put(args).put("s")).getJSONArray(0).getJSONObject(1)
        res.optJSONObject("notCreated")?.optJSONObject("s")?.let { throw Failed(it.optString("description").ifBlank { it.optString("type") }) }
        id?.let { i -> res.optJSONObject("notUpdated")?.optJSONObject(i)?.let { throw Failed(it.optString("description").ifBlank { it.optString("type") }) } }
        return id ?: res.optJSONObject("created")?.optJSONObject("s")?.optString("id") ?: throw Failed("The server didn't create the script")
    }

    suspend fun setActive(id: String?) {
        val args = JSONObject().put("accountId", accountJmapId())
        if (id != null) args.put("onSuccessActivateScript", id) else args.put("onSuccessDeactivateScript", true)
        call(JSONArray().put("SieveScript/set").put(args).put("a"))
    }

    suspend fun delete(script: Script) {
        // An active script can't be destroyed: turn it off in the same request first.
        val args = JSONObject().put("accountId", accountJmapId()).put("destroy", JSONArray().put(script.id))
        if (script.active) call(JSONArray().put("SieveScript/set").put(JSONObject().put("accountId", accountJmapId()).put("onSuccessDeactivateScript", true)).put("d0"))
        val res = call(JSONArray().put("SieveScript/set").put(args).put("d")).getJSONArray(0).getJSONObject(1)
        res.optJSONObject("notDestroyed")?.optJSONObject(script.id)?.let { throw Failed(it.optString("description").ifBlank { it.optString("type") }) }
    }

    companion object {
        /** The script Post writes from its rule builder. */
        const val POST_SCRIPT = "Post rules"
    }
}

/** A rule made in Post's builder, turned into Sieve by [SieveRules.script]. */
data class SieveRule(
    val field: String = "from",          // from, to, subject, any (header name otherwise)
    val op: String = "contains",          // contains, is, starts, ends
    val value: String = "",
    val action: String = "move",          // move, read, flag, trash, forward, discard
    val folder: String? = null,           // mailbox id for move (and trash)
    val folderPath: String? = null,       // mailbox name path, used when the server lacks :mailboxid
    val forwardTo: String? = null,
    val keepCopy: Boolean = true,
    val stop: Boolean = true,
) {
    fun toJson(): JSONObject = JSONObject().put("field", field).put("op", op).put("value", value).put("action", action)
        .put("folder", folder ?: JSONObject.NULL).put("folderPath", folderPath ?: JSONObject.NULL).put("forwardTo", forwardTo ?: JSONObject.NULL)
        .put("keepCopy", keepCopy).put("stop", stop)

    companion object {
        fun from(o: JSONObject) = SieveRule(
            o.optString("field", "from"), o.optString("op", "contains"), o.optString("value"), o.optString("action", "move"),
            o.optString("folder").takeIf { o.has("folder") && !o.isNull("folder") }, o.optString("folderPath").takeIf { o.has("folderPath") && !o.isNull("folderPath") },
            o.optString("forwardTo").takeIf { o.has("forwardTo") && !o.isNull("forwardTo") }, o.optBoolean("keepCopy", true), o.optBoolean("stop", true),
        )
    }
}

object SieveRules {
    private const val MARK = "# post-rules: "

    private fun q(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

    /** Writes the rules as Sieve. The rules themselves ride along in a comment, so Post can open them again. */
    fun script(rules: List<SieveRule>, extensions: Set<String>): String {
        val useId = "mailboxid" in extensions
        val needs = linkedSetOf<String>()
        val body = StringBuilder()
        rules.filter { it.value.isNotBlank() }.forEach { r ->
            val match = when (r.op) { "is" -> ":is"; "starts", "ends" -> ":matches"; else -> ":contains" }
            val pattern = when (r.op) {
                "starts" -> r.value.replace("\\", "\\\\").replace("*", "\\*").replace("?", "\\?") + "*"
                "ends" -> "*" + r.value.replace("\\", "\\\\").replace("*", "\\*").replace("?", "\\?")
                else -> r.value
            }
            val test = when (r.field) {
                "from" -> "address $match \"from\" ${q(pattern)}"
                "to" -> "address $match [\"to\", \"cc\"] ${q(pattern)}"
                "subject" -> "header $match \"subject\" ${q(pattern)}"
                "any" -> "anyof (address $match [\"from\", \"to\", \"cc\"] ${q(pattern)}, header $match \"subject\" ${q(pattern)})"
                else -> "header $match ${q(r.field)} ${q(pattern)}"
            }
            fun into(): String? {
                if (useId && r.folder != null) { needs += "fileinto"; needs += "mailboxid"; return "fileinto :mailboxid ${q(r.folder)};" }
                val path = r.folderPath ?: return null
                needs += "fileinto"; return "fileinto ${q(path)};"
            }
            val actions = buildList {
                when (r.action) {
                    "move", "trash" -> into()?.let { add(it) }
                    "read" -> { needs += "imap4flags"; add("addflag \"\\\\Seen\";") }
                    "flag" -> { needs += "imap4flags"; add("addflag \"\\\\Flagged\";") }
                    "forward" -> r.forwardTo?.takeIf { it.isNotBlank() }?.let { to ->
                        if (r.keepCopy) { needs += "copy"; add("redirect :copy ${q(to.trim())};") } else add("redirect ${q(to.trim())};")
                    }
                    "discard" -> add("discard;")
                }
                if (r.stop && r.action !in setOf("read", "flag")) add("stop;")
            }
            if (actions.isEmpty()) return@forEach
            body.append("if ").append(test).append(" {\n")
            actions.forEach { body.append("    ").append(it).append("\n") }
            body.append("}\n\n")
        }
        val json = JSONArray().apply { rules.forEach { put(it.toJson()) } }.toString()
        val meta = MARK + Base64.encodeToString(json.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        val head = StringBuilder()
        head.append("# Made by Post. Edit the rules in Post (Settings → Filter rules); changes made here by hand are replaced.\n")
        head.append(meta).append("\n")
        if (needs.isNotEmpty()) head.append("require [").append(needs.joinToString(", ") { q(it) }).append("];\n")
        head.append("\n")
        return head.toString() + body.toString().trimEnd() + "\n"
    }

    /** The builder's rules inside a script Post wrote, or null for a script written by hand. */
    fun parse(text: String): List<SieveRule>? {
        val line = text.lineSequence().firstOrNull { it.startsWith(MARK) } ?: return null
        return runCatching {
            val arr = JSONArray(String(Base64.decode(line.removePrefix(MARK).trim(), Base64.DEFAULT), Charsets.UTF_8))
            (0 until arr.length()).map { SieveRule.from(arr.getJSONObject(it)) }
        }.getOrNull()
    }
}
