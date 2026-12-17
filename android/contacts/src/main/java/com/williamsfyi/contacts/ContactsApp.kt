package com.williamsfyi.contacts

import android.Manifest
import android.app.Application
import android.provider.ContactsContract
import com.williamsfyi.davsync.DavApp
import com.williamsfyi.davsync.DavClient
import com.williamsfyi.davsync.SyncTokens

/** Post Contacts: Mailflare's contacts on the phone, in the Contacts app and everywhere a contact is picked. */
class ContactsApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DavApp.set(DavApp(
            accountType = getString(R.string.dav_account_type),
            authority = ContactsContract.AUTHORITY,
            kind = DavClient.Kind.CONTACTS,
            appName = getString(R.string.app_name),
            noun = "contacts",
            webPath = "/contacts",
            webLabel = "Open Contacts",
            pushPath = "/__post-contacts-push",
            firebase = BuildConfig.FIREBASE,
            permissions = arrayOf(Manifest.permission.READ_CONTACTS, Manifest.permission.WRITE_CONTACTS),
            sync = { context, account, provider, dav, origin, stats -> ContactsSync(context, account, provider, dav, origin, SyncTokens(context, account), stats).sync() },
            clear = { context, account ->
                context.contentResolver.delete(
                    ContactsContract.RawContacts.CONTENT_URI.buildUpon()
                        .appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true")
                        .appendQueryParameter(ContactsContract.RawContacts.ACCOUNT_NAME, account.name)
                        .appendQueryParameter(ContactsContract.RawContacts.ACCOUNT_TYPE, account.type).build(),
                    "${ContactsContract.RawContacts.ACCOUNT_NAME}=? AND ${ContactsContract.RawContacts.ACCOUNT_TYPE}=?", arrayOf(account.name, account.type))
            },
        ))
    }
}
