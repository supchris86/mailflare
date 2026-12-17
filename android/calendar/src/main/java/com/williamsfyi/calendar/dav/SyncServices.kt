package com.williamsfyi.calendar.dav

import android.accounts.AbstractAccountAuthenticator
import android.accounts.Account
import android.accounts.AccountAuthenticatorResponse
import android.accounts.AccountManager
import android.app.Service
import android.content.AbstractThreadedSyncAdapter
import android.content.ContentProviderClient
import android.content.Context
import android.content.Intent
import android.content.SyncResult
import android.os.Bundle
import android.os.IBinder
import android.util.Log

/**
 * Lets the sync account appear in Settings → Accounts ("Post Calendar"). Adding one from there
 * opens Post Calendar, where the app password is entered.
 */
class DavAuthenticatorService : Service() {
    private val authenticator by lazy { Authenticator(this) }
    override fun onBind(intent: Intent?): IBinder? = authenticator.iBinder

    private class Authenticator(private val context: Context) : AbstractAccountAuthenticator(context) {
        override fun addAccount(response: AccountAuthenticatorResponse?, accountType: String?, authTokenType: String?, requiredFeatures: Array<out String>?, options: Bundle?): Bundle {
            val intent = Intent(context, com.williamsfyi.calendar.MainActivity::class.java)
                .setAction(ACTION_OPEN_SYNC_SETTINGS)
                .putExtra(AccountManager.KEY_ACCOUNT_AUTHENTICATOR_RESPONSE, response)
            return Bundle().apply { putParcelable(AccountManager.KEY_INTENT, intent) }
        }
        override fun editProperties(response: AccountAuthenticatorResponse?, accountType: String?): Bundle? = null
        override fun confirmCredentials(response: AccountAuthenticatorResponse?, account: Account?, options: Bundle?): Bundle? = null
        override fun getAuthToken(response: AccountAuthenticatorResponse?, account: Account?, authTokenType: String?, options: Bundle?): Bundle? = null
        override fun getAuthTokenLabel(authTokenType: String?): String? = null
        override fun updateCredentials(response: AccountAuthenticatorResponse?, account: Account?, authTokenType: String?, options: Bundle?): Bundle? = null
        override fun hasFeatures(response: AccountAuthenticatorResponse?, account: Account?, features: Array<out String>?): Bundle =
            Bundle().apply { putBoolean(AccountManager.KEY_BOOLEAN_RESULT, false) }
    }

    companion object {
        const val ACTION_OPEN_SYNC_SETTINGS = "com.williamsfyi.calendar.SETUP"
    }
}

/** The calendar sync adapter (com.android.calendar). */
class CalendarSyncService : Service() {
    private val adapter by lazy { DavSyncAdapter(applicationContext) }
    override fun onBind(intent: Intent?): IBinder? = adapter.syncAdapterBinder
}

/** The contacts sync adapter (com.android.contacts). */
class ContactsSyncService : Service() {
    private val adapter by lazy { DavSyncAdapter(applicationContext) }
    override fun onBind(intent: Intent?): IBinder? = adapter.syncAdapterBinder
}

class DavSyncAdapter(context: Context) : AbstractThreadedSyncAdapter(context, true, false) {
    override fun onPerformSync(account: Account, extras: Bundle, authority: String, provider: ContentProviderClient, result: SyncResult) {
        val am = AccountManager.get(context)
        val password = am.getPassword(account)
        val origin = DavAccounts.origin(context, account)
        if (password.isNullOrEmpty() || origin == null) {
            result.stats.numAuthExceptions++
            SyncStatus.record(context, account, authority, "Open Post Calendar and connect again")
            return
        }
        val stats = SyncStats()
        val dav = DavClient(account.name, password)
        // Keeps this phone registered for the Worker's wake-ups (weekly, or when Firebase gives a new token).
        runCatching { com.williamsfyi.calendar.push.CalendarPush.ensure(context, account) }
        try {
            if (authority == DavAccounts.CALENDAR) CalendarSync(context, account, provider, dav, origin, stats).sync()
            else ContactsSync(context, account, provider, dav, origin, ContactTokens(context, account), stats).sync()
            result.stats.numInserts += stats.inserted
            result.stats.numUpdates += stats.updated + stats.uploaded
            result.stats.numDeletes += stats.deleted
            SyncStatus.record(context, account, authority, if (stats.errors > 0) "${stats.errors} item(s) couldn't sync; they'll be tried again" else null)
        } catch (e: DavAuthException) {
            result.stats.numAuthExceptions++
            SyncStatus.record(context, account, authority,
                if (e.code == 401) "The app password stopped working. Create a new one in Mailflare and enter it here."
                else e.message ?: "The server refused")
        } catch (e: DavException) {
            if (e.code == 0 || e.code >= 500 || e.code == 429) result.stats.numIoExceptions++ else result.databaseError = true
            SyncStatus.record(context, account, authority, e.message ?: "Sync failed")
        } catch (e: SecurityException) {
            // Calendar or contacts permission taken away in Android's settings.
            result.databaseError = true
            SyncStatus.record(context, account, authority, "Post Calendar needs permission to use your ${if (authority == DavAccounts.CALENDAR) "calendar" else "contacts"}")
        } catch (e: Exception) {
            Log.e("PostDavSync", "Sync of $authority failed", e)
            result.databaseError = true
            SyncStatus.record(context, account, authority, e.message ?: e.javaClass.simpleName)
        }
    }
}
