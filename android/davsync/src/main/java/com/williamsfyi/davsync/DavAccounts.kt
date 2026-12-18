package com.williamsfyi.davsync

import android.accounts.Account
import android.accounts.AccountManager
import android.content.ContentProviderClient
import android.content.ContentResolver
import android.content.Context
import android.os.Bundle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * What one app syncs. Post Calendar and Post Contacts each set this in their Application, before
 * Android starts their sync adapter or screen; this library does the rest (the account, sign-in,
 * the sync adapter around [sync], the Worker's wake-ups and the setup screen).
 */
class DavApp(
    /** The Android account type (the app's own, so each app has its own account in Settings → Accounts). */
    val accountType: String,
    /** CalendarContract.AUTHORITY or ContactsContract.AUTHORITY. */
    val authority: String,
    val kind: DavClient.Kind,
    val appName: String,
    /** "calendar" or "contacts", for the screen's words. */
    val noun: String,
    /** Mailflare's web app for this, opened from the screen ("/calendar", "/contacts"). */
    /** The web app's own host label: "calendar" opens calendar.<your domain>. */
    val webHost: String,
    val webLabel: String,
    /** The Worker's registration address for wake-ups ("/__post-calendar-push"). */
    val pushPath: String,
    /** Whether this build has the Firebase project (wake-ups need it). */
    val firebase: Boolean,
    /** Android permissions the sync needs. */
    val permissions: Array<String>,
    /** One sync of [account]: up, then down. Throws DavException when the server can't be used. */
    val sync: (context: Context, account: Account, provider: ContentProviderClient, dav: DavClient, origin: HttpUrl, stats: SyncStats) -> Unit,
    /** Removes what was synced (sync switched off); the provider deletes it with the account otherwise. */
    val clear: (context: Context, account: Account) -> Unit,
    /**
     * Set by apps that also use Mailflare's own API (Post Calendar's Tasks & Notes, in Mailflare Drive): signing in with
     * the password then keeps its session (good for 30 days) and hands it here, instead of signing it out.
     */
    val onSignedIn: ((context: Context, account: Account, session: String) -> Unit)? = null,
) {
    companion object {
        @Volatile private var current: DavApp? = null
        fun set(app: DavApp) { current = app }
        val config: DavApp get() = current ?: error("DavApp.set wasn't called in the Application")
    }
}

/** What one sync did, for the sync framework and the app's screen. */
class SyncStats {
    var inserted = 0
    var updated = 0
    var deleted = 0
    var uploaded = 0
    var errors = 0
}

/**
 * The Android account the app adds, named by the email address. Calendar apps, the Contacts app
 * and the Pebble app group what it syncs under that address. Its password is a Mailflare app
 * password with "Calendar and contacts" on.
 */
object DavAccounts {
    private const val KEY_ORIGIN = "origin"
    /** How often Android syncs on its own, besides wake-ups and changes on the phone. */
    private const val PERIODIC_SECONDS = 30L * 60

    private val app get() = DavApp.config

    fun all(context: Context): List<Account> = AccountManager.get(context).getAccountsByType(app.accountType).toList()

    /** The account this phone syncs (each app keeps one). */
    fun current(context: Context): Account? = all(context).firstOrNull()

    fun origin(context: Context, account: Account): HttpUrl? = AccountManager.get(context).getUserData(account, KEY_ORIGIN)?.toHttpUrlOrNull()

    /** Checks the app password and that the server offers this app's kind of sync. Throws a DavException when not. */
    suspend fun check(origin: HttpUrl, email: String, password: String) = withContext(Dispatchers.IO) {
        DavClient(email, password).homeSet(origin, app.kind)
        Unit
    }

    /** Adds (or updates) the account and turns sync on. */
    fun connect(context: Context, email: String, origin: HttpUrl, password: String, enable: Boolean): Account {
        val am = AccountManager.get(context)
        // One account: connecting another address replaces it.
        all(context).filterNot { it.name.equals(email, true) }.forEach { disconnect(context, it) }
        val account = all(context).firstOrNull() ?: Account(email.trim(), app.accountType)
        if (account !in all(context)) am.addAccountExplicitly(account, password, null) else am.setPassword(account, password)
        am.setUserData(account, KEY_ORIGIN, origin.toString())
        setEnabled(context, account, enable)
        return account
    }

    fun setPassword(context: Context, account: Account, password: String) {
        AccountManager.get(context).setPassword(account, password)
        SyncStatus.clearError(context, account)
        syncNow(account)
    }

    fun isEnabled(account: Account) =
        ContentResolver.getIsSyncable(account, app.authority) > 0 && ContentResolver.getSyncAutomatically(account, app.authority)

    fun setEnabled(context: Context, account: Account, on: Boolean) {
        val authority = app.authority
        if (on) {
            ContentResolver.setIsSyncable(account, authority, 1)
            ContentResolver.setSyncAutomatically(account, authority, true)
            ContentResolver.addPeriodicSync(account, authority, Bundle.EMPTY, PERIODIC_SECONDS)
            request(account, manual = true)
        } else {
            ContentResolver.cancelSync(account, authority)
            ContentResolver.setSyncAutomatically(account, authority, false)
            ContentResolver.removePeriodicSync(account, authority, Bundle.EMPTY)
            ContentResolver.setIsSyncable(account, authority, 0)
            // Off means off this phone: what was synced goes (it's all still on the server).
            runCatching { app.clear(context, account) }
            RawStore.clear(context, account.name)
            SyncStatus.forget(context, account)
        }
    }

    /** Removes the account; Android deletes what it synced from the phone with it. */
    fun disconnect(context: Context, account: Account) {
        RawStore.clear(context, account.name)
        SyncStatus.forget(context, account)
        AccountManager.get(context).removeAccountExplicitly(account)
    }

    fun syncNow(account: Account) { if (isEnabled(account)) request(account, manual = true) }

    private fun request(account: Account, manual: Boolean) {
        val extras = Bundle().apply {
            if (manual) {
                putBoolean(ContentResolver.SYNC_EXTRAS_MANUAL, true)
                putBoolean(ContentResolver.SYNC_EXTRAS_EXPEDITED, true)
            }
        }
        ContentResolver.requestSync(account, app.authority, extras)
    }

    /** A wake-up from the Worker: this app's data changed in Mailflare. Syncs it right away. */
    fun onServerChange(context: Context) { all(context).forEach { syncNow(it) } }
}

/** The last result of the sync, and sync positions, kept in the account's own data. */
object SyncStatus {
    data class Result(val at: Long, val error: String?)

    fun record(context: Context, account: Account, error: String?) {
        val am = AccountManager.get(context)
        am.setUserData(account, "sync:at", System.currentTimeMillis().toString())
        am.setUserData(account, "sync:error", error)
    }

    fun read(context: Context, account: Account): Result? {
        val am = AccountManager.get(context)
        val at = am.getUserData(account, "sync:at")?.toLongOrNull() ?: return null
        return Result(at, am.getUserData(account, "sync:error"))
    }

    fun clearError(context: Context, account: Account) { AccountManager.get(context).setUserData(account, "sync:error", null) }

    fun forget(context: Context, account: Account) {
        val am = AccountManager.get(context)
        for (key in listOf("sync:at", "sync:error", SyncTokens.KEY)) am.setUserData(account, key, null)
    }
}

/** Sync positions (per collection URL), kept together in the account's data so switching sync off forgets them all. */
class SyncTokens(context: Context, private val account: Account) {
    companion object { const val KEY = "sync_tokens" }
    private val am = AccountManager.get(context)

    private fun all(): org.json.JSONObject = runCatching { org.json.JSONObject(am.getUserData(account, KEY) ?: "{}") }.getOrDefault(org.json.JSONObject())
    fun get(key: String): String? = all().optString(key, "").ifEmpty { null }
    fun set(key: String, value: String?) {
        val o = all()
        if (value == null) o.remove(key) else o.put(key, value)
        am.setUserData(account, KEY, o.toString())
    }
}
