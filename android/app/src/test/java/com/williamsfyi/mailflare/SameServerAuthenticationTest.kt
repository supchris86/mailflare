package com.williamsfyi.mailflare

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Test
import rs.ltt.android.util.SameServerAuthentication

class SameServerAuthenticationTest {
    private val session = "https://mail.williamsfyi.com/jmap/session".toHttpUrl()

    @Test fun leakedInternalAddressIsMovedToTheSessionServer() {
        // What Mailflare without APP_URL answers with behind a reverse proxy.
        val fixed = SameServerAuthentication.fix("https://0.0.0.0:3000/jmap/api".toHttpUrl(), session)
        assertEquals("https://mail.williamsfyi.com/jmap/api", fixed.toString())
    }

    @Test fun loopbackAndPrivateAddressesAreMoved() {
        assertEquals("mail.williamsfyi.com", SameServerAuthentication.fix("http://127.0.0.1:3000/jmap/download/a/b/c".toHttpUrl(), session).host)
        assertEquals("mail.williamsfyi.com", SameServerAuthentication.fix("https://localhost/jmap/api".toHttpUrl(), session).host)
        assertEquals("mail.williamsfyi.com", SameServerAuthentication.fix("https://10.0.0.5/jmap/api".toHttpUrl(), session).host)
        assertEquals("https", SameServerAuthentication.fix("http://127.0.0.1:3000/x".toHttpUrl(), session).scheme)
    }

    @Test fun publicServersAreLeftAlone() {
        // Fastmail's session and API live on different public hosts; that's allowed by JMAP.
        val api = "https://api.fastmail.com/jmap/api/".toHttpUrl()
        assertEquals(api, SameServerAuthentication.fix(api, "https://www.fastmail.com/.well-known/jmap".toHttpUrl()))
        val same = "https://mail.williamsfyi.com/jmap/api".toHttpUrl()
        assertEquals(same, SameServerAuthentication.fix(same, session))
    }

    @Test fun aServerOnAPrivateNetworkKeepsItsAddresses() {
        val home = "https://192.168.1.20/jmap/session".toHttpUrl()
        val api = "https://192.168.1.21/jmap/api".toHttpUrl()
        assertEquals(api, SameServerAuthentication.fix(api, home))
    }
}
