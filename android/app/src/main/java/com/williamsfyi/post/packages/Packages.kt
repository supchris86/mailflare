package com.williamsfyi.post.packages

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.williamsfyi.post.MainActivity
import com.williamsfyi.post.data.AppPrefs
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import rs.ltt.android.R
import rs.ltt.android.database.AppDatabase
import rs.ltt.jmap.client.http.HttpAuthentication

/**
 * Package Tracking in Post, like Gmail's: the packages the Worker finds in your shipping emails (mail.williamsfyi.com
 * /packages, the same list as the web app and Post for Windows), and a notification when one goes out for delivery,
 * is delivered or is delayed. Post signs in to it with the account's Mailflare device key.
 */
data class PkgEvent(val at: Long, val status: String?, val text: String)

data class Pkg(
    val id: String, val carrier: String, val carrierName: String, val number: String, val title: String,
    val store: String, val status: String, val statusText: String, val eta: Long?, val updated: Long,
    val deliveredAt: Long?, val archived: Boolean, val url: String, val events: List<PkgEvent>,
) {
    val delivered get() = status == "delivered"
    /** Out for delivery, or expected today. */
    val arrivingToday get() = !delivered && !archived && (status == "out_for_delivery" || eta?.let { etaDay(it) == LocalDate.now() } == true)
    /** How far along: ordered, on the way, out for delivery, delivered. */
    val progress get() = when (status) { "ordered" -> 0.15f; "in_transit", "exception" -> 0.5f; "out_for_delivery" -> 0.8f; "delivered" -> 1f; else -> 0.3f }
}

/** An ETA is a calendar day, sent as UTC midnight of that day. */
fun etaDay(eta: Long): LocalDate = Instant.ofEpochMilli(eta).atOffset(ZoneOffset.UTC).toLocalDate()

/** "Arriving today", "Arriving tomorrow", "Arriving Fri, Dec 26", "Delivered Wed, Dec 24", or "". */
fun dayText(p: Pkg): String {
    val fmt = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.getDefault())
    if (p.delivered) {
        val at = p.deliveredAt ?: p.updated
        val d = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).toLocalDate()
        return if (d == LocalDate.now()) "Delivered today" else "Delivered " + d.format(fmt)
    }
    if (p.status == "out_for_delivery") return "Arriving today"
    val eta = p.eta ?: return ""
    val d = etaDay(eta)
    val today = LocalDate.now()
    return when {
        d == today -> "Arriving today"
        d == today.plusDays(1) -> "Arriving tomorrow"
        d.isBefore(today) -> "Was expected " + d.format(fmt)
        else -> "Arriving " + d.format(fmt)
    }
}

class PackagesException(message: String, val signedOut: Boolean = false) : Exception(message)

object Packages {
    private const val PREFS = "post_packages"
    private const val CHANNEL = "packages"
    const val ACTION_OPEN = "com.williamsfyi.post.OPEN_PACKAGES"
    private const val PERIODIC = "post-packages"
    private const val SOON = "post-packages-soon"
    private val JSON = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Whether this account can have packages: a Mailflare account signed in with a device key. */
    suspend fun available(ctx: Context, accountId: Long): Boolean = withContext(Dispatchers.IO) { target(ctx, accountId) != null }

    private suspend fun target(ctx: Context, accountId: Long): Pair<String, String>? {
        val origin = AppPrefs.get(ctx).mailflareOrigin(accountId)?.trimEnd('/') ?: return null
        val account = AppDatabase.getInstance(ctx).accountDao().getAccount(accountId) ?: return null
        if (account.credentials.authenticationScheme != HttpAuthentication.Scheme.BEARER) return null
        return origin to account.credentials.password
    }

    /** list, add, update or delete. Returns the whole list after the change. */
    suspend fun call(ctx: Context, accountId: Long, op: String, body: JsonObject? = null): List<Pkg> = withContext(Dispatchers.IO) {
        val (origin, key) = target(ctx, accountId) ?: throw PackagesException("Packages work with a Mailflare account.", signedOut = true)
        val url = "$origin/packages/api/$op"
        // X-Post-Client: while Post looks, it notifies you itself, so the Worker's Chrome/ntfy alerts step aside.
        val req = Request.Builder().url(url).header("Authorization", "Bearer $key").header("Accept", "application/json").header("X-Post-Client", "android")
        if (op == "list") req.get() else req.post((body ?: JsonObject()).toString().toRequestBody(JSON))
        val (code, text) = try {
            http.newCall(req.build()).execute().use { it.code to it.body?.string().orEmpty() }
        } catch (e: Exception) {
            throw PackagesException("Couldn't reach Package Tracking. Check your connection.")
        }
        val json = runCatching { JsonParser.parseString(text) }.getOrNull()?.takeIf { it.isJsonObject }?.asJsonObject
        if (code == 401 || code == 403) throw PackagesException("Package Tracking didn't accept this account's sign-in.", signedOut = true)
        if (code !in 200..299) throw PackagesException(json?.str("error") ?: "Package Tracking answered $code.")
        val list = parse(json)
        if (op != "match") remember(ctx, accountId, list)
        list
    }

    private val SHIPPY = Regex("(?i)track|ship|deliver|package|parcel|order|ups|usps|fedex|dhl|amazon")
    private val matched = HashMap<String, List<Pkg>>()

    /**
     * The packages a shipping email is about, for the card at the top of the conversation (empty for other mail).
     * Only email that looks like shipping mail is asked about, once per email while Post is open.
     */
    suspend fun match(ctx: Context, accountId: Long, emailId: String, subject: String, from: String, text: String): List<Pkg> {
        synchronized(matched) { matched["$accountId/$emailId"] }?.let { return it }
        if (!SHIPPY.containsMatchIn(subject + "\n" + text.take(20000))) return emptyList()
        val list = call(ctx, accountId, "match", body("subject" to subject, "from" to from, "text" to text.take(60000)))
        synchronized(matched) { matched["$accountId/$emailId"] = list }
        return list
    }

    fun parse(json: JsonObject?): List<Pkg> = json?.getAsJsonArray("packages")?.mapNotNull { e ->
        val o = e.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
        val id = o.str("id") ?: return@mapNotNull null
        Pkg(
            id = id, carrier = o.str("carrier").orEmpty(), carrierName = o.str("carrierName").orEmpty(),
            number = o.str("number").orEmpty(), title = o.str("title")?.ifBlank { null } ?: "Package", store = o.str("store").orEmpty(),
            status = o.str("status").orEmpty(), statusText = o.str("statusText").orEmpty(), eta = o.long("eta"),
            updated = o.long("updated") ?: 0, deliveredAt = o.long("deliveredAt"), archived = o.get("archived")?.takeIf { !it.isJsonNull }?.asBoolean == true,
            url = o.str("url").orEmpty(),
            events = o.getAsJsonArray("events")?.mapNotNull { ev ->
                val x = ev.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                PkgEvent(x.long("at") ?: 0, x.str("status"), x.str("text").orEmpty())
            }.orEmpty(),
        )
    }.orEmpty()

    private fun JsonObject.str(k: String): String? = get(k)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asString
    private fun JsonObject.long(k: String): Long? = get(k)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.let { runCatching { it.asLong }.getOrNull() }

    // ----- what this phone has seen, and the drawer's count -----

    private fun seen(ctx: Context, accountId: Long): Map<String, String>? =
        prefs(ctx).getString("seen_$accountId", null)?.let { raw ->
            runCatching { JsonParser.parseString(raw).asJsonObject.entrySet().associate { it.key to it.value.asString } }.getOrNull()
        }

    /** Remembers each package's status (what the screen shows counts as seen) and how many arrive today. */
    private fun remember(ctx: Context, accountId: Long, list: List<Pkg>) {
        val o = JsonObject()
        list.forEach { o.addProperty(it.id, it.status) }
        prefs(ctx).edit().putString("seen_$accountId", o.toString()).putInt("today_$accountId", list.count { it.arrivingToday }).apply()
    }

    fun arrivingTodayCount(ctx: Context, accountId: Long): Int = prefs(ctx).getInt("today_$accountId", 0)

    // ----- notifications -----

    /** The notification a change to [status] calls for (title, text), or null. */
    fun alert(status: String, title: String, carrier: String): Pair<String, String>? {
        fun with(s: String) = if (carrier.isEmpty()) s else "$s · $carrier"
        return when (status) {
            "out_for_delivery" -> "Out for delivery" to with("$title · arriving today")
            "delivered" -> "Delivered" to with("$title was delivered")
            "exception" -> "Package delayed" to with("$title is delayed")
            else -> null
        }
    }

    /** Looks at every Mailflare account's packages and tells the person what changed since the last look. */
    fun check(ctx: Context) = runBlocking {
        val ids = AppDatabase.getInstance(ctx).accountDao().getAccounts().get().map { it.id }
        for (id in ids) {
            if (target(ctx, id) == null) continue
            val before = seen(ctx, id)
            val list = runCatching { call(ctx, id, "list") }.getOrNull() ?: continue
            // The first look ever only remembers: no notifications for packages that were already there.
            if (before == null) continue
            for (p in list) {
                if (p.archived || before[p.id] == p.status) continue
                val (title, text) = alert(p.status, p.title, p.carrierName) ?: continue
                notify(ctx, id, p, title, text)
            }
        }
    }

    private fun notify(ctx: Context, accountId: Long, p: Pkg, title: String, text: String) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Packages", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "When a package goes out for delivery, is delivered or is delayed"
            })
        }
        val open = Intent(ctx, MainActivity::class.java).setAction(ACTION_OPEN)
            .putExtra(rs.ltt.android.ui.Intents.EXTRA_ACCOUNT_ID, accountId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val pi = PendingIntent.getActivity(ctx, p.id.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_package_24dp)
            .setContentTitle(title).setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(pi).setAutoCancel(true)
            .setWhen(System.currentTimeMillis())
            .build()
        // One notification per package: Delivered replaces its Out for delivery.
        runCatching { NotificationManagerCompat.from(ctx).notify("package:$accountId", p.id.hashCode(), n) }
    }

    // ----- when to look -----

    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** Every 15 minutes (Android's shortest), and kept across restarts by WorkManager. */
    fun schedule(ctx: Context) {
        val req = PeriodicWorkRequest.Builder(CheckWorker::class.java, 15, TimeUnit.MINUTES).setConstraints(online).build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    /** New mail arrived: shipping emails are read as they arrive, so look again shortly. */
    fun checkSoon(ctx: Context) {
        val req = OneTimeWorkRequest.Builder(CheckWorker::class.java).setInitialDelay(20, TimeUnit.SECONDS).setConstraints(online).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(SOON, ExistingWorkPolicy.REPLACE, req)
    }

    class CheckWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
        override fun doWork(): Result {
            runCatching { check(applicationContext) }.onFailure { android.util.Log.w("Packages", "Check failed", it) }
            return Result.success()
        }
    }

    /** For the add, rename and archive calls. */
    fun body(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject().apply {
        pairs.forEach { (k, v) ->
            when (v) {
                null -> Unit
                is Boolean -> addProperty(k, v)
                is Number -> addProperty(k, v)
                is JsonElement -> add(k, v)
                else -> addProperty(k, v.toString())
            }
        }
    }
}
