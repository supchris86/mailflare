package com.williamsfyi.calendar

import com.williamsfyi.davsync.appUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Test

class AppUrlTest {
    @Test fun linksGoToEachAppsOwnHost() {
        for (server in listOf("https://mail.williamsfyi.com/", "https://calendar.williamsfyi.com/", "https://contacts.williamsfyi.com/")) {
            val o = server.toHttpUrl()
            assertEquals("https://calendar.williamsfyi.com/", appUrl(o, "calendar", "/").toString())
            assertEquals("https://contacts.williamsfyi.com/", appUrl(o, "contacts", "/").toString())
            assertEquals("https://mail.williamsfyi.com/settings/app-passwords", appUrl(o, "mail", "/settings/app-passwords").toString())
        }
        assertEquals("https://calendar.example.com/", appUrl("https://example.com/".toHttpUrl(), "calendar", "/").toString())
    }
}
