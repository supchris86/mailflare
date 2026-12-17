package com.williamsfyi.calendar

import com.williamsfyi.calendar.dav.ContactMapping
import com.williamsfyi.calendar.dav.ContentLines
import com.williamsfyi.calendar.dav.DavAuthException
import com.williamsfyi.calendar.dav.DavClient
import com.williamsfyi.calendar.dav.DavSyncTokenException
import com.williamsfyi.calendar.dav.EventMapping
import com.williamsfyi.calendar.dav.ICalTimes
import com.williamsfyi.calendar.push.CalendarPush
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Post Calendar: the iCalendar and vCard handling, and the CalDAV/CardDAV
 * client against a server that answers like Mailflare's /dav (src/lib/dav in Mailflare).
 */
@RunWith(RobolectricTestRunner::class)
class DavSyncTest {
    private val chicago = ZoneId.of("America/Chicago")

    // ---------------------------------------------------------------------------------------------
    // iCalendar
    // ---------------------------------------------------------------------------------------------

    private val meeting = """
        BEGIN:VCALENDAR
        VERSION:2.0
        PRODID:-//Mailflare//Calendar//EN
        BEGIN:VEVENT
        UID:abc-123
        DTSTAMP:20261201T120000Z
        DTSTART;TZID=America/Chicago:20261218T090000
        DTEND;TZID=America/Chicago:20261218T100000
        SUMMARY:Stand-up\, team A
        LOCATION:Kitchen
        DESCRIPTION:Line one\nLine two
        X-MAILFLARE-COLOR:#ff0000
        ATTACH:https://example.com/agenda.pdf
        BEGIN:VALARM
        ACTION:DISPLAY
        TRIGGER:-PT15M
        END:VALARM
        BEGIN:VALARM
        ACTION:EMAIL
        TRIGGER;VALUE=DATE-TIME:20261217T120000Z
        END:VALARM
        END:VEVENT
        END:VCALENDAR
    """.trimIndent().replace("\n", "\r\n")

    @Test fun readsATimedEvent() {
        val e = EventMapping.read(meeting, chicago).single()
        assertEquals("Stand-up, team A", e.title)
        assertEquals("Kitchen", e.location)
        assertEquals("Line one\nLine two", e.description)
        assertEquals(ZonedDateTime.of(2026, 12, 18, 9, 0, 0, 0, chicago).toInstant().toEpochMilli(), e.start)
        assertEquals(e.start + 3_600_000, e.end)
        assertEquals("America/Chicago", e.zone)
        assertFalse(e.allDay)
        // The 15-minute alarm, and the absolute one (21 hours before) as a reminder too.
        assertTrue(15 in e.reminders)
    }

    @Test fun writingKeepsWhatPostDoesNotShow() {
        val e = EventMapping.read(meeting, chicago).single()
        val out = EventMapping.write(e.copy(title = "Stand-up moved", reminders = listOf(30)), emptyList(), meeting, "chris@example.com", Instant.parse("2026-12-17T17:00:00Z"))
        assertTrue(out.contains("SUMMARY:Stand-up moved"))
        assertTrue("unknown properties survive", out.contains("X-MAILFLARE-COLOR:#ff0000"))
        assertTrue(out.contains("ATTACH:https://example.com/agenda.pdf"))
        assertTrue("an email alarm Post didn't import stays", out.contains("ACTION:EMAIL"))
        assertTrue(out.contains("TRIGGER:-PT30M"))
        assertFalse("the replaced alarm is gone", out.contains("TRIGGER:-PT15M"))
        assertTrue(out.contains("UID:abc-123"))
        assertTrue("the zone is defined", out.contains("BEGIN:VTIMEZONE") && out.contains("TZID:America/Chicago"))
        assertTrue(out.contains("DTSTART;TZID=America/Chicago:20261218T090000"))
        // Every line folded at 75 octets and ended with CRLF.
        assertTrue(out.split("\r\n").all { it.toByteArray().size <= 75 })
        // And it reads back the same.
        val again = EventMapping.read(out, chicago).single()
        assertEquals(e.start, again.start)
        assertEquals("Stand-up moved", again.title)
    }

    @Test fun repeatingEventsWithExceptions() {
        val ics = """
            BEGIN:VCALENDAR
            VERSION:2.0
            BEGIN:VEVENT
            UID:weekly
            DTSTART;VALUE=DATE:20261207
            DTEND;VALUE=DATE:20261208
            RRULE:FREQ=WEEKLY;BYDAY=MO
            EXDATE;VALUE=DATE:20261214
            SUMMARY:Bins out
            END:VEVENT
            BEGIN:VEVENT
            UID:weekly
            RECURRENCE-ID;VALUE=DATE:20261221
            DTSTART;VALUE=DATE:20261222
            DTEND;VALUE=DATE:20261223
            SUMMARY:Bins out (holiday)
            END:VEVENT
            END:VCALENDAR
        """.trimIndent()
        val events = EventMapping.read(ics, chicago)
        assertEquals(2, events.size)
        val master = events[0]
        assertTrue(master.allDay)
        assertEquals("UTC", master.zone)
        assertNull("repeating events use DURATION", master.end)
        assertEquals("P1D", master.duration)
        assertEquals("FREQ=WEEKLY;BYDAY=MO", master.rrule)
        assertEquals("20261214", master.exdate)
        assertNotNull(events[1].recurrenceId)
        assertEquals("Bins out (holiday)", events[1].title)

        // An occurrence deleted on the phone becomes an EXDATE.
        val cancelled = events[1].copy(status = EventMapping.STATUS_CANCELED)
        val out = EventMapping.write(master, listOf(cancelled), ics, null)
        assertTrue(out.contains("EXDATE;VALUE=DATE:20261221"))
        assertFalse(out.contains("RECURRENCE-ID"))
    }

    @Test fun timesAndDurations() {
        assertEquals("America/Chicago", ICalTimes.zone("Central Standard Time")?.id)
        assertEquals("Europe/Berlin", ICalTimes.zone("/mozilla.org/20050126_1/Europe/Berlin")?.id)
        assertEquals(-900L, ICalTimes.duration("-PT15M")?.seconds)
        assertEquals(8 * 86400L + 3600, ICalTimes.duration("P1W1DT1H")?.seconds)
        assertEquals("Android's own form", 3600L, ICalTimes.duration("P3600S")?.seconds)
        assertEquals("-PT15M", ICalTimes.formatDuration(java.time.Duration.ofMinutes(-15)))
        val utc = ICalTimes.parse("20261218T150000Z", null, null)!!
        assertEquals(Instant.parse("2026-12-18T15:00:00Z").toEpochMilli(), utc.millis)
        assertEquals("UTC", utc.androidZone())
    }

    @Test fun newEventsGetGuestsAndAnOrganizer() {
        val e = EventMapping.read(meeting, chicago).single().copy(uid = "new-1", attendees = listOf(
            com.williamsfyi.calendar.dav.EventAttendee("sarah@example.com", "Sarah", EventMapping.ATTENDEE_INVITED, EventMapping.TYPE_REQUIRED, EventMapping.RELATIONSHIP_ATTENDEE),
            com.williamsfyi.calendar.dav.EventAttendee("chris@example.com", "Chris", EventMapping.ATTENDEE_ACCEPTED, EventMapping.TYPE_REQUIRED, EventMapping.RELATIONSHIP_ORGANIZER),
        ))
        val out = EventMapping.write(e, emptyList(), null, "chris@example.com").replace("\r\n ", "") // unfolded
        assertTrue(out.contains("ORGANIZER:mailto:chris@example.com"))
        assertTrue(out.contains("ATTENDEE;CN=Sarah;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:sarah@example.com"))
        assertFalse(out.contains("mailto:chris@example.com\r\n") && out.contains("ATTENDEE;CN=Chris"))
        assertTrue(out.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0"))
    }

    // ---------------------------------------------------------------------------------------------
    // vCard
    // ---------------------------------------------------------------------------------------------

    private val card = """
        BEGIN:VCARD
        VERSION:3.0
        UID:c-1
        FN:Sarah Williams
        N:Williams;Sarah;;;
        EMAIL;TYPE=INTERNET;TYPE=HOME:sarah@example.com
        item1.TEL:+1 555 0100
        item1.X-ABLabel:Grandma's
        TEL;TYPE=CELL:+1 555 0101
        ADR;TYPE=HOME:;;1 Main St;Kansas City;MO;64105;USA
        BDAY:1988-04-05
        PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ
        X-SOCIALPROFILE:twitter:sarah
        END:VCARD
    """.trimIndent()

    @Test fun readsAndWritesContacts() {
        val c = ContactMapping.read(card)!!
        assertEquals("Sarah Williams", c.displayName)
        assertEquals("Sarah", c.given)
        assertEquals("Williams", c.family)
        assertEquals(ContactMapping.EMAIL_HOME, c.emails.single().type)
        assertEquals("Grandma's", c.phones[0].label)
        assertEquals(ContactMapping.PHONE_CUSTOM, c.phones[0].type)
        assertEquals(ContactMapping.PHONE_MOBILE, c.phones[1].type)
        assertEquals("Kansas City", c.addresses.single().value.city)
        assertEquals("1988-04-05", c.birthday)
        assertNotNull(c.photo)

        val out = ContactMapping.write(c.copy(nickname = "Sare", phones = c.phones.drop(1)), card)
        assertTrue(out.contains("NICKNAME:Sare"))
        assertTrue("other properties stay", out.contains("X-SOCIALPROFILE:twitter:sarah"))
        assertTrue("the server's photo stays", out.contains("PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ"))
        assertFalse("a removed number goes, with its label", out.contains("Grandma"))
        assertTrue(out.contains("TEL;TYPE=CELL:+1 555 0101"))
        assertTrue(out.startsWith("BEGIN:VCARD\r\nVERSION:3.0"))
        assertEquals("--04-05", ContactMapping.birthday("--0405"))
    }

    @Test fun contentLinesKeepParametersAndFolding() {
        val long = "DESCRIPTION:" + "é".repeat(80)
        val c = ContentLines.parse("BEGIN:X\r\n$long\r\nATTENDEE;CN=\"Doe, Jane\":mailto:j@example.com\r\nEND:X\r\n").single()
        assertEquals("Doe, Jane", c.prop("ATTENDEE")!!.param("CN"))
        val out = ContentLines.write(c)
        assertTrue(out.contains("ATTENDEE;CN=\"Doe, Jane\":mailto:j@example.com"))
        assertEquals("é".repeat(80), ContentLines.parse(out).single().value("DESCRIPTION"))
    }

    // ---------------------------------------------------------------------------------------------
    // CalDAV / CardDAV, against a server that answers like Mailflare
    // ---------------------------------------------------------------------------------------------

    private lateinit var server: MockWebServer
    private val requests = mutableListOf<RecordedRequest>()
    private var token = "https://mail.example.com/dav/sync/cal-u1/1/5"

    @Before fun start() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val body = request.body.readUtf8()
                if (request.getHeader("Authorization") != okhttp3.Credentials.basic("chris@example.com", "abcdefghijklmnop")) return MockResponse().setResponseCode(401)
                val path = request.path!!
                return when {
                    path == "/.well-known/caldav" || path == "/.well-known/carddav" -> MockResponse().setResponseCode(301).setHeader("Location", "/dav/")
                    request.method == "PROPFIND" && path == "/dav/" -> ms("""<d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/dav/principals/u1/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><c:calendar-home-set/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>""")
                    request.method == "PROPFIND" && path == "/dav/principals/u1/" -> ms("""<d:response><d:href>/dav/principals/u1/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/dav/calendars/u1/</d:href></c:calendar-home-set><cr:addressbook-home-set><d:href>/dav/addressbooks/u1/</d:href></cr:addressbook-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>""")
                    request.method == "PROPFIND" && path == "/dav/calendars/u1/" -> ms("""
                        <d:response><d:href>/dav/calendars/u1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
                        <d:response><d:href>/dav/calendars/u1/default/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Mailflare</d:displayname><d:sync-token>$token</d:sync-token><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>""")
                    request.method == "PROPFIND" && path == "/dav/calendars/u1/default/" && request.getHeader("Depth") == "1" -> ms("""
                        <d:response><d:href>/dav/calendars/u1/default/</d:href><d:propstat><d:prop><d:getetag/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>
                        <d:response><d:href>/dav/calendars/u1/default/abc-123.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>""")
                    request.method == "REPORT" && body.contains("sync-collection") ->
                        if (body.contains("stale")) MockResponse().setResponseCode(403).setBody("""<?xml version="1.0"?><d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>""")
                        else ms("""
                        <d:response><d:href>/dav/calendars/u1/default/abc-123.ics</d:href><d:propstat><d:prop><d:getetag>"e2"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
                        <d:response><d:href>/dav/calendars/u1/default/gone.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>""", syncToken = "https://mail.example.com/dav/sync/cal-u1/1/6")
                    request.method == "REPORT" && body.contains("calendar-multiget") -> ms("""<d:response><d:href>/dav/calendars/u1/default/abc-123.ics</d:href><d:propstat><d:prop><d:getetag>"e2"</d:getetag><c:calendar-data>${com.williamsfyi.calendar.dav.XmlTree.escape(meeting)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>""")
                    request.method == "PUT" && request.getHeader("If-None-Match") == "*" -> MockResponse().setResponseCode(201).setHeader("ETag", "\"new\"")
                    request.method == "PUT" && request.getHeader("If-Match") == "\"old\"" -> MockResponse().setResponseCode(412)
                    request.method == "DELETE" -> MockResponse().setResponseCode(204)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
    }

    @After fun stop() = server.shutdown()

    private fun ms(responses: String, syncToken: String? = null) = MockResponse().setResponseCode(207).setHeader("Content-Type", "application/xml; charset=utf-8")
        .setBody("""<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cr="urn:ietf:params:xml:ns:carddav">$responses${syncToken?.let { "<d:sync-token>$it</d:sync-token>" } ?: ""}</d:multistatus>""")

    private val dav get() = DavClient("chris@example.com", "abcd efgh ijkl mnop")
    private val origin get() = server.url("/")

    @Test fun findsTheCalendarTheStandardWay() {
        val home = dav.homeSet(origin, DavClient.Kind.CALENDAR)
        assertEquals("/dav/calendars/u1/", home.encodedPath)
        // The redirect kept the method: PROPFIND all the way.
        assertTrue(requests.filter { it.path!!.startsWith("/dav") }.all { it.method == "PROPFIND" })
        val cals = dav.collections(home, DavClient.Kind.CALENDAR)
        assertEquals(1, cals.size)
        assertEquals("Mailflare", cals[0].name)
        assertFalse(cals[0].readOnly)
        assertEquals(token, cals[0].syncToken)
        assertEquals("/dav/addressbooks/u1/", dav.homeSet(origin, DavClient.Kind.CONTACTS).encodedPath)
    }

    @Test fun changesSinceASyncToken() {
        val cal = origin.resolve("/dav/calendars/u1/default/")!!
        val ch = dav.changes(cal, token)
        assertEquals(mapOf("abc-123.ics" to "\"e2\""), ch.changed)
        assertEquals(setOf("gone.ics"), ch.removed)
        assertEquals("https://mail.example.com/dav/sync/cal-u1/1/6", ch.token)
        val got = dav.multiget(cal, DavClient.Kind.CALENDAR, ch.changed.keys)
        assertEquals("Stand-up, team A", EventMapping.read(got.getValue("abc-123.ics").first, chicago).single().title)
        assertEquals(mapOf("abc-123.ics" to "\"e1\""), dav.etags(cal))
    }

    @Test fun aForgottenTokenMeansListingAgain() {
        val cal = origin.resolve("/dav/calendars/u1/default/")!!
        try { dav.changes(cal, "stale"); throw AssertionError("expected the token to be refused") } catch (_: DavSyncTokenException) {}
    }

    @Test fun writesUseEtags() {
        val cal = origin.resolve("/dav/calendars/u1/default/")!!
        val created = dav.put(cal.resolve("x.ics")!!, meeting, DavClient.ICS, ifNoneMatch = true)
        assertEquals(201, created.code)
        assertEquals("\"new\"", created.etag)
        assertEquals(412, dav.put(cal.resolve("abc-123.ics")!!, meeting, DavClient.ICS, ifMatch = "old").code)
        assertEquals(204, dav.delete(cal.resolve("abc-123.ics")!!, "\"e2\"").code)
    }

    @Test fun aWrongAppPasswordIsAnAuthError() {
        try {
            DavClient("chris@example.com", "wrong").homeSet(origin, DavClient.Kind.CALENDAR)
            throw AssertionError("expected 401")
        } catch (e: DavAuthException) {
            assertEquals(401, e.code)
        }
    }

    @Test fun theWorkersCalendarWakeUp() {
        assertEquals(true to false, CalendarPush.davChange("""{"@type":"PostDavChange","calendar":true,"contacts":false}""".toByteArray()))
        assertNull(CalendarPush.davChange("""{"@type":"StateChange","changed":{}}""".toByteArray()))
    }
}
