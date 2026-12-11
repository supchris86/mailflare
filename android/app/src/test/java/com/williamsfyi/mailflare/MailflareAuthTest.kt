package com.williamsfyi.mailflare

import com.williamsfyi.mailflare.signin.MailflareAuth
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Mailflare's /api/auth/device answers, as in its source (src/app/api/auth/device/route.ts). */
@RunWith(RobolectricTestRunner::class)
class MailflareAuthTest {
    private lateinit var server: MockWebServer
    private val bodies = mutableListOf<String>()

    @Before fun start() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = request.body.readUtf8()
                bodies += body
                if (request.path != "/api/auth/device") return MockResponse().setResponseCode(404)
                if (request.method == "DELETE") return json(200, """{"ok":true}""")
                return when {
                    body == "{}" -> json(400, """{"error":"Invalid sign-in request"}""")
                    body.contains("\"password\":\"right\"") && body.contains("two@") ->
                        json(200, """{"ok":true,"mfaRequired":true,"challengeToken":"fake-chal-1"}""")
                    body.contains("\"password\":\"right\"") ->
                        json(200, """{"ok":true,"key":"mfk_device_key","keyId":"k1","email":"chris@example.com","sessionUrl":"https://0.0.0.0:3000/jmap/session"}""")
                    body.contains("\"code\":\"123456\"") ->
                        json(200, """{"ok":true,"key":"mfk_after_2fa","keyId":"k2","email":"two@example.com"}""")
                    body.contains("\"code\"") -> json(401, """{"error":"That code did not match"}""")
                    else -> json(401, """{"error":"Invalid credentials"}""")
                }
            }
        }
        server.start()
    }

    @After fun stop() = server.shutdown()

    private fun json(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
    private val origin get() = server.url("/")

    @Test fun detectsMailflareWithoutSendingCredentials() = runBlocking {
        assertTrue(MailflareAuth.isMailflare(origin))
        assertEquals("{}", bodies.single())
    }

    @Test fun otherServersAreNotMailflare() = runBlocking {
        server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = MockResponse().setResponseCode(404) }
        assertFalse(MailflareAuth.isMailflare(origin))
    }

    @Test fun passwordSignInReturnsADeviceKey() = runBlocking {
        val r = MailflareAuth.signIn(origin, "Chris@Example.com ", "right")
        assertTrue(r is MailflareAuth.Result.SignedIn)
        r as MailflareAuth.Result.SignedIn
        assertEquals("mfk_device_key", r.key)
        // The leaked sessionUrl isn't used: the app keeps the server it signed in to.
        assertEquals(origin, r.origin)
        assertTrue(bodies.last().contains("\"email\":\"chris@example.com\""))
        assertTrue(bodies.last().contains("\"deviceName\""))
    }

    @Test fun twoStepSignInAsksForACodeThenFinishes() = runBlocking {
        val first = MailflareAuth.signIn(origin, "two@example.com", "right")
        assertTrue(first is MailflareAuth.Result.NeedsCode)
        val wrong = MailflareAuth.verifyCode(origin, (first as MailflareAuth.Result.NeedsCode).challengeToken, "000 000")
        assertTrue(wrong is MailflareAuth.Result.Failed)
        assertEquals("That code did not match", (wrong as MailflareAuth.Result.Failed).message)
        val ok = MailflareAuth.verifyCode(origin, first.challengeToken, "123 456")
        assertEquals("mfk_after_2fa", (ok as MailflareAuth.Result.SignedIn).key)
    }

    @Test fun wrongPasswordSaysSo() = runBlocking {
        val r = MailflareAuth.signIn(origin, "chris@example.com", "wrong")
        assertEquals("Wrong email or password.", (r as MailflareAuth.Result.Failed).message)
    }

    @Test fun serverAddressesAreHttpsOnly() {
        assertEquals("https://mail.example.com/", MailflareAuth.origin("mail.example.com")?.toString())
        assertEquals("https://mail.example.com/", MailflareAuth.origin("https://mail.example.com/inbox?x=1")?.toString())
        assertEquals(null, MailflareAuth.origin("http://mail.example.com"))
        assertEquals(listOf("mail.williamsfyi.com", "williamsfyi.com", "webmail.williamsfyi.com"), MailflareAuth.guesses("you@example.com").map { it.host })
    }
}
