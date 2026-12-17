package com.williamsfyi.calendar

import android.Manifest
import android.app.Application
import android.provider.CalendarContract
import com.williamsfyi.davsync.DavApp
import com.williamsfyi.davsync.DavClient

/** Post Calendar: Mailflare's calendar on the phone, its calendar apps and the Pebble app. */
class CalendarApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DavApp.set(DavApp(
            accountType = getString(R.string.dav_account_type),
            authority = CalendarContract.AUTHORITY,
            kind = DavClient.Kind.CALENDAR,
            appName = getString(R.string.app_name),
            noun = "calendar",
            webPath = "/calendar",
            webLabel = "Open Calendar",
            pushPath = "/__post-calendar-push",
            firebase = BuildConfig.FIREBASE,
            permissions = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR),
            sync = { context, account, provider, dav, origin, stats -> CalendarSync(context, account, provider, dav, origin, stats).sync() },
            clear = { context, account ->
                context.contentResolver.delete(
                    CalendarContract.Calendars.CONTENT_URI.buildUpon()
                        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
                        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, account.name)
                        .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, account.type).build(),
                    "${CalendarContract.Calendars.ACCOUNT_NAME}=? AND ${CalendarContract.Calendars.ACCOUNT_TYPE}=?", arrayOf(account.name, account.type))
            },
        ))
    }
}
