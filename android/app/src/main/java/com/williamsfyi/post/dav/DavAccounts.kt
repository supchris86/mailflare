package com.williamsfyi.post.dav

import android.accounts.Account
import android.accounts.AccountManager
import android.content.ContentResolver
import android.content.Context
import android.os.Bundle
import android.provider.CalendarContract
import android.provider.ContactsContract
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The Android account Post adds for calendar and contacts sync, one per Post mail account, named
 * by its email address. Calendar apps, the Contacts app and the Pebble app group what it syncs
 * under that address. Its password is a Mailflare app password with "Calendar and contacts" ticked.
 */
object DavAccounts {
    const val CALENDAR = CalendarContract.AUTHORITY
    const val CONTACTS = ContactsContract.AUTHORITY

    private const val KEY_POST_ACCOUNT = "post_account_id"
    private const val KEY_ORIGIN = "origin"
    /** How often Android syncs on its own, besides pushes and changes on the phone. */
    private const val PERIODIC_SECONDS = 30L * 60
    /** A new-mail push also checks the calendar (an invitation may have added an event), at most this often. */
    private const val MAIL_NUDGE_MS = 3 * 60 * 1000L

    private val lastNudge = ConcurrentHashMap<String, Long>()

    fun type(context: Context): String = context.getString(rs.ltt.android.R.string.dav_account_type)

    fun all(context: Context): List<Account> = AccountManager.get(context).getAccountsByType(type(context)).toList()

    fun forPostAccount(context: Context, postAccountId: Long): Account? {
        val am = AccountManager.get(context)
        return all(context).firstOrNull { am.getUserData(it, KEY_POST_ACCOUNT) == postAccountId.toString() }
    }

    fun origin(context: Context, account: Account): HttpUrl? = AccountManager.get(context).getUserData(account, KEY_ORIGIN)?.toHttpUrlOrNull()

    /** What the server offers to this app password: (calendar found, contacts found). Throws when neither works. */
    suspend fun check(origin: HttpUrl, email: String, password: String): Pair<Boolean, Boolean> = withContext(Dispatchers.IO) {
        val dav = DavClient(email, password)
        var error: DavException? = null
        val calendar = try { dav.homeSet(origin, DavClient.Kind.CALENDAR); true } catch (e: DavAuthException) { throw e } catch (e: DavException) { error = e; false }
        val contacts = try { dav.homeSet(origin, DavClient.Kind.CONTACTS); true } catch (e: DavAuthException) { throw e } catch (e: DavException) { error = error ?: e; false }
        if (!calendar && !contacts) throw error ?: DavException(404, "This server has no calendar or contacts sync")
        calendar to contacts
    }

    /** Adds (or updates) the account and turns sync on for what's wanted. */
    fun connect(context: Context, postAccountId: Long, email: String, origin: HttpUrl, password: String, calendar: Boolean, contacts: Boolean): Account {
        val am = AccountManager.get(context)
        // A different Post account under the same address (signed in again): take the existing one over.
        val account = forPostAccount(context, postAccountId) ?: all(context).firstOrNull { it.name.equals(email, true) } ?: Account(email, type(context))
        if (account !in all(context)) am.addAccountExplicitly(account, password, null) else am.setPassword(account, password)
        am.setUserData(account, KEY_POST_ACCOUNT, postAccountId.toString())
        am.setUserData(account, KEY_ORIGIN, origin.toString())
        setEnabled(context, account, CALENDAR, calendar)
        setEnabled(context, account, CONTACTS, contacts)
        return account
    }

    fun setPassword(context: Context, account: Account, password: String) {
        AccountManager.get(context).setPassword(account, password)
        SyncStatus.clearError(context, account)
        syncNow(context, account)
    }

    fun isEnabled(account: Account, authority: String) =
        ContentResolver.getIsSyncable(account, authority) > 0 && ContentResolver.getSyncAutomatically(account, authority)

    fun setEnabled(context: Context, account: Account, authority: String, on: Boolean) {
        if (on) {
            ContentResolver.setIsSyncable(account, authority, 1)
            ContentResolver.setSyncAutomatically(account, authority, true)
            ContentResolver.addPeriodicSync(account, authority, Bundle.EMPTY, PERIODIC_SECONDS)
            request(account, authority, manual = true)
        } else {
            ContentResolver.cancelSync(account, authority)
            ContentResolver.setSyncAutomatically(account, authority, false)
            ContentResolver.removePeriodicSync(account, authority, Bundle.EMPTY)
            ContentResolver.setIsSyncable(account, authority, 0)
            // Off means off this phone: what was synced goes (it's all still on the server).
            DataCleaner.clear(context, account, authority)
        }
    }

    /** Removes the account; Android deletes its calendars and contacts from the phone with it. */
    fun disconnect(context: Context, account: Account) {
        RawStore.clear(context, account.name + "|calendar")
        RawStore.clear(context, account.name + "|contacts")
        SyncStatus.forget(context, account)
        AccountManager.get(context).removeAccountExplicitly(account)
    }

    fun disconnect(context: Context, postAccountId: Long) { forPostAccount(context, postAccountId)?.let { disconnect(context, it) } }

    fun syncNow(context: Context, account: Account) {
        for (authority in listOf(CALENDAR, CONTACTS)) if (isEnabled(account, authority)) request(account, authority, manual = true)
    }

    private fun request(account: Account, authority: String, manual: Boolean) {
        val extras = Bundle().apply {
            if (manual) {
                putBoolean(ContentResolver.SYNC_EXTRAS_MANUAL, true)
                putBoolean(ContentResolver.SYNC_EXTRAS_EXPEDITED, true)
            }
        }
        ContentResolver.requestSync(account, authority, extras)
    }

    /**
     * A push from the Worker: the calendar or contacts changed in Mailflare (the web app, another
     * phone, the assistant). Syncs what changed right away, on every Post sync account.
     */
    fun onServerChange(context: Context, calendar: Boolean, contacts: Boolean) {
        for (account in all(context)) {
            if (calendar && isEnabled(account, CALENDAR)) request(account, CALENDAR, manual = true)
            if (contacts && isEnabled(account, CONTACTS)) request(account, CONTACTS, manual = true)
        }
    }

    /** New mail came in: an invitation may have added an event, so the calendar syncs too (at most every few minutes). */
    fun onMail(context: Context) {
        val now = System.currentTimeMillis()
        for (account in all(context)) {
            if (!isEnabled(account, CALENDAR)) continue
            val last = lastNudge[account.name] ?: 0L
            if (now - last < MAIL_NUDGE_MS) continue
            lastNudge[account.name] = now
            request(account, CALENDAR, manual = true)
        }
    }
}

/** Removes what one authority synced for an account, when its sync is switched off. */
internal object DataCleaner {
    fun clear(context: Context, account: Account, authority: String) {
        runCatching {
            when (authority) {
                DavAccounts.CALENDAR -> context.contentResolver.delete(
                    CalendarContract.Calendars.CONTENT_URI.buildUpon()
                        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
                        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, account.name)
                        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, account.type).build(),
                    "${CalendarContract.Calendars.ACCOUNT_NAME}=? AND ${CalendarContract.Calendars.ACCOUNT_TYPE}=?", arrayOf(account.name, account.type))
                DavAccounts.CONTACTS -> context.contentResolver.delete(
                    ContactsContract.RawContacts.CONTENT_URI.buildUpon()
                        .appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true")
                        .appendQueryParameter(ContactsContract.RawContacts.ACCOUNT_NAME, account.name)
                        .appendQueryParameter(ContactsContract.RawContacts.ACCOUNT_TYPE, account.type).build(),
                    "${ContactsContract.RawContacts.ACCOUNT_NAME}=? AND ${ContactsContract.RawContacts.ACCOUNT_TYPE}=?", arrayOf(account.name, account.type))
            }
            RawStore.clear(context, account.name + if (authority == DavAccounts.CALENDAR) "|calendar" else "|contacts")
            if (authority == DavAccounts.CALENDAR) SyncStatus.forgetCalendarTokens(context, account)
            else SyncStatus.forgetContactTokens(context, account)
        }
    }
}

/** The last result of each sync, for Settings → Calendar and contacts. Kept in the account's own data. */
object SyncStatus {
    data class Result(val at: Long, val error: String?)

    private fun k(authority: String) = if (authority == DavAccounts.CALENDAR) "cal" else "card"

    fun record(context: Context, account: Account, authority: String, error: String?) {
        val am = AccountManager.get(context)
        am.setUserData(account, "${k(authority)}:at", System.currentTimeMillis().toString())
        am.setUserData(account, "${k(authority)}:error", error)
    }

    fun read(context: Context, account: Account, authority: String): Result? {
        val am = AccountManager.get(context)
        val at = am.getUserData(account, "${k(authority)}:at")?.toLongOrNull() ?: return null
        return Result(at, am.getUserData(account, "${k(authority)}:error"))
    }

    fun clearError(context: Context, account: Account) {
        val am = AccountManager.get(context)
        am.setUserData(account, "cal:error", null)
        am.setUserData(account, "card:error", null)
    }

    fun forget(context: Context, account: Account) {
        val am = AccountManager.get(context)
        for (key in listOf("cal:at", "cal:error", "card:at", "card:error")) am.setUserData(account, key, null)
    }

    fun forgetCalendarTokens(context: Context, account: Account) {
        val am = AccountManager.get(context)
        am.setUserData(account, "cal:at", null); am.setUserData(account, "cal:error", null)
    }

    fun forgetContactTokens(context: Context, account: Account) {
        val am = AccountManager.get(context)
        am.setUserData(account, "card:at", null); am.setUserData(account, "card:error", null)
        am.setUserData(account, ContactTokens.KEY, null)
    }
}

/** Each address book's sync position, kept together in the account's data (so switching contacts off forgets them all). */
class ContactTokens(context: Context, private val account: Account) : ContactsSync.TokenStore {
    companion object { const val KEY = "card_tokens" }
    private val am = AccountManager.get(context)

    private fun all(): org.json.JSONObject = runCatching { org.json.JSONObject(am.getUserData(account, KEY) ?: "{}") }.getOrDefault(org.json.JSONObject())
    override fun get(key: String): String? = all().optString(key, "").ifEmpty { null }
    override fun set(key: String, value: String?) {
        val o = all()
        if (value == null) o.remove(key) else o.put(key, value)
        am.setUserData(account, KEY, o.toString())
    }
}
