package com.williamsfyi.calendar

import android.accounts.Account
import android.content.ContentProviderClient
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.provider.CalendarContract
import android.provider.CalendarContract.Attendees
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import android.provider.CalendarContract.Reminders
import android.util.Log
import com.williamsfyi.davsync.DavAuthException
import com.williamsfyi.davsync.DavClient
import com.williamsfyi.davsync.DavCollection
import com.williamsfyi.davsync.DavException
import com.williamsfyi.davsync.DavSyncTokenException
import com.williamsfyi.davsync.RawStore
import com.williamsfyi.davsync.SyncStats
import okhttp3.HttpUrl

/**
 * Two-way sync between the server's calendars (CalDAV) and Android's calendar, for the Post Calendar account.
 * Each calendar on the server is a calendar under the email address on the phone, so every calendar
 * app, and the Pebble app's calendar pins, show it. Local changes go up first (with If-Match, so a
 * change made elsewhere in the meantime wins), then the server's changes come down (sync-collection).
 */
class CalendarSync(
    private val context: Context,
    private val account: Account,
    private val provider: ContentProviderClient,
    private val dav: DavClient,
    private val origin: HttpUrl,
    private val stats: SyncStats = SyncStats(),
) {
    private val store = RawStore(context, account.name)
    private val TAG = "PostCalendarSync"

    private fun Uri.asSyncAdapter(): Uri = buildUpon()
        .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(Calendars.ACCOUNT_NAME, account.name)
        .appendQueryParameter(Calendars.ACCOUNT_TYPE, account.type)
        .build()

    private val calendarsUri get() = Calendars.CONTENT_URI.asSyncAdapter()
    private val eventsUri get() = Events.CONTENT_URI.asSyncAdapter()

    fun sync() {
        val home = dav.homeSet(origin, DavClient.Kind.CALENDAR)
        val remote = dav.collections(home, DavClient.Kind.CALENDAR)
        val local = localCalendars()
        // Calendars removed on the server go from the phone too (with their events).
        for ((url, id) in local) if (remote.none { it.url.toString() == url }) {
            provider.delete(ContentUris.withAppendedId(calendarsUri, id), null, null)
        }
        for (cal in remote) {
            val id = local[cal.url.toString()] ?: createCalendar(cal)
            updateCalendar(id, cal)
            try {
                syncCalendar(id, cal)
            } catch (e: DavAuthException) {
                throw e
            } catch (e: DavException) {
                Log.w(TAG, "Calendar ${cal.name}: ${e.message}")
                stats.errors++
                if (e.code == 0) throw e
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Calendars
    // ---------------------------------------------------------------------------------------------

    private fun localCalendars(): Map<String, Long> {
        val out = mutableMapOf<String, Long>()
        provider.query(calendarsUri, arrayOf(Calendars._ID, Calendars._SYNC_ID), "${Calendars.ACCOUNT_NAME}=? AND ${Calendars.ACCOUNT_TYPE}=?", arrayOf(account.name, account.type), null)?.use { c ->
            while (c.moveToNext()) c.getString(1)?.let { out[it] = c.getLong(0) }
        }
        return out
    }

    private fun color(cal: DavCollection): Int {
        val hex = cal.color?.trim()?.removePrefix("#")
        return runCatching {
            when (hex?.length) {
                6 -> (0xFF000000 or hex.toLong(16)).toInt()
                8 -> (0xFF000000 or (hex.substring(0, 6).toLong(16))).toInt()
                else -> null
            }
        }.getOrNull() ?: DEFAULT_COLOR
    }

    private fun createCalendar(cal: DavCollection): Long {
        val v = ContentValues().apply {
            put(Calendars.ACCOUNT_NAME, account.name)
            put(Calendars.ACCOUNT_TYPE, account.type)
            put(Calendars._SYNC_ID, cal.url.toString())
            put(Calendars.NAME, cal.url.toString())
            put(Calendars.OWNER_ACCOUNT, account.name)
            put(Calendars.SYNC_EVENTS, 1)
            put(Calendars.VISIBLE, 1)
            put(Calendars.CALENDAR_TIME_ZONE, java.util.TimeZone.getDefault().id)
            put(Calendars.ALLOWED_REMINDERS, "${Reminders.METHOD_DEFAULT},${Reminders.METHOD_ALERT}")
            put(Calendars.ALLOWED_AVAILABILITY, "${Events.AVAILABILITY_BUSY},${Events.AVAILABILITY_FREE}")
            put(Calendars.ALLOWED_ATTENDEE_TYPES, "${Attendees.TYPE_NONE},${Attendees.TYPE_REQUIRED},${Attendees.TYPE_OPTIONAL},${Attendees.TYPE_RESOURCE}")
        }
        return ContentUris.parseId(provider.insert(calendarsUri, v)!!)
    }

    private fun updateCalendar(id: Long, cal: DavCollection) {
        val v = ContentValues().apply {
            put(Calendars.CALENDAR_DISPLAY_NAME, cal.name)
            put(Calendars.CALENDAR_COLOR, color(cal))
            put(Calendars.CALENDAR_ACCESS_LEVEL, if (cal.readOnly) Calendars.CAL_ACCESS_READ else Calendars.CAL_ACCESS_OWNER)
            put(Calendars.CAN_ORGANIZER_RESPOND, 0)
        }
        provider.update(ContentUris.withAppendedId(calendarsUri, id), v, null, null)
    }

    private fun syncToken(id: Long): String? =
        provider.query(ContentUris.withAppendedId(calendarsUri, id), arrayOf(Calendars.CAL_SYNC1), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }

    private fun saveSyncToken(id: Long, token: String?) {
        provider.update(ContentUris.withAppendedId(calendarsUri, id), ContentValues().apply { put(Calendars.CAL_SYNC1, token) }, null, null)
    }

    // ---------------------------------------------------------------------------------------------
    // One calendar
    // ---------------------------------------------------------------------------------------------

    private fun key(cal: DavCollection, name: String) = cal.url.toString() + name

    private fun syncCalendar(id: Long, cal: DavCollection) {
        val refetch = mutableSetOf<String>()
        if (!cal.readOnly) {
            uploadDeletions(id, cal)
            refetch += uploadChanges(id, cal)
        } else {
            // Read-only calendar: changes made on the phone can't go up, so the server's copy comes back.
            refetch += discardLocalChanges(id)
        }

        var token = syncToken(id)
        var done = false
        if (token != null) {
            try {
                var rounds = 0
                do {
                    val ch = dav.changes(cal.url, token!!)
                    removeNames(id, cal, ch.removed)
                    download(id, cal, ch.changed.keys + refetch.filter { it !in ch.removed })
                    refetch.clear()
                    if (ch.token != null) { token = ch.token; saveSyncToken(id, token) }
                    rounds++
                } while (ch.more && rounds < 20)
                done = true
            } catch (e: DavSyncTokenException) {
                Log.i(TAG, "Sync position forgotten for ${cal.name}; listing it again")
            }
        }
        if (!done) {
            val (position, _) = dav.position(cal.url)
            val remote = dav.etags(cal.url)
            val local = localEtags(id)
            val gone = local.keys - remote.keys
            removeNames(id, cal, gone)
            val wanted = remote.filter { (name, etag) -> etag == null || local[name] != etag || name in refetch }.keys
            download(id, cal, wanted)
            saveSyncToken(id, position)
        }
    }

    /** name → ETag of this calendar's events as last synced (changed occurrences aren't listed). */
    private fun localEtags(id: Long): Map<String, String?> {
        val out = mutableMapOf<String, String?>()
        provider.query(eventsUri, arrayOf(Events._SYNC_ID, Events.SYNC_DATA1), "${Events.CALENDAR_ID}=? AND ${Events._SYNC_ID} IS NOT NULL AND ${Events.ORIGINAL_SYNC_ID} IS NULL", arrayOf(id.toString()), null)?.use { c ->
            while (c.moveToNext()) out[c.getString(0)] = c.getString(1)
        }
        return out
    }

    private fun removeNames(id: Long, cal: DavCollection, names: Collection<String>) {
        for (name in names) {
            provider.delete(eventsUri, "${Events.CALENDAR_ID}=? AND (${Events._SYNC_ID}=? OR ${Events.ORIGINAL_SYNC_ID}=?)", arrayOf(id.toString(), name, name))
            store.delete(key(cal, name))
            stats.deleted++
        }
    }

    private fun download(id: Long, cal: DavCollection, names: Collection<String>) {
        if (names.isEmpty()) return
        val got = dav.multiget(cal.url, DavClient.Kind.CALENDAR, names)
        for ((name, pair) in got) {
            val (ics, etag) = pair
            try {
                apply(id, cal, name, ics, etag)
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't save $name: ${e.message}")
                stats.errors++
            }
        }
        // Asked for but not sent back: gone in the meantime.
        removeNames(id, cal, names.filter { it !in got })
    }

    /** Puts one resource from the server into the calendar: the master event, its reminders, guests and changed occurrences. */
    private fun apply(id: Long, cal: DavCollection, name: String, ics: String, etag: String?) {
        val events = EventMapping.read(ics)
        val master = events.firstOrNull()
        if (master == null) { removeNames(id, cal, listOf(name)); return }
        store.put(key(cal, name), ics)
        val existing = provider.query(eventsUri, arrayOf(Events._ID), "${Events.CALENDAR_ID}=? AND ${Events._SYNC_ID}=?", arrayOf(id.toString(), name), null)?.use { c ->
            if (c.moveToFirst()) c.getLong(0) else null
        }
        val values = values(master).apply {
            put(Events.CALENDAR_ID, id)
            put(Events._SYNC_ID, name)
            put(Events.SYNC_DATA1, etag)
            put(Events.DIRTY, 0)
        }
        val eventId = if (existing != null) {
            provider.update(ContentUris.withAppendedId(eventsUri, existing), values, null, null)
            stats.updated++
            existing
        } else {
            stats.inserted++
            ContentUris.parseId(provider.insert(eventsUri, values)!!)
        }
        writeExtras(eventId, master)
        // Changed occurrences are written again each time (they're few).
        provider.delete(eventsUri, "${Events.CALENDAR_ID}=? AND ${Events.ORIGINAL_SYNC_ID}=?", arrayOf(id.toString(), name))
        for (ex in events.drop(1)) {
            val rid = ex.recurrenceId ?: continue
            val v = values(ex).apply {
                put(Events.CALENDAR_ID, id)
                put(Events.ORIGINAL_SYNC_ID, name)
                put(Events.ORIGINAL_ID, eventId)
                put(Events.ORIGINAL_INSTANCE_TIME, rid.millis)
                put(Events.ORIGINAL_ALL_DAY, if (master.allDay) 1 else 0)
                put(Events.DIRTY, 0)
            }
            val exId = ContentUris.parseId(provider.insert(eventsUri, v)!!)
            writeExtras(exId, ex)
        }
    }

    private fun values(e: EventData) = ContentValues().apply {
        put(Events.UID_2445, e.uid)
        put(Events.TITLE, e.title)
        put(Events.EVENT_LOCATION, e.location)
        put(Events.DESCRIPTION, e.description)
        put(Events.DTSTART, e.start)
        put(Events.DTEND, e.end)
        put(Events.DURATION, e.duration)
        put(Events.ALL_DAY, if (e.allDay) 1 else 0)
        put(Events.EVENT_TIMEZONE, e.zone)
        put(Events.EVENT_END_TIMEZONE, if (e.end != null) e.zone else null)
        put(Events.RRULE, e.rrule)
        put(Events.RDATE, e.rdate)
        put(Events.EXRULE, e.exrule)
        put(Events.EXDATE, e.exdate)
        if (e.status != null) put(Events.STATUS, e.status) else putNull(Events.STATUS)
        put(Events.AVAILABILITY, e.availability)
        put(Events.ACCESS_LEVEL, e.access)
        put(Events.ORGANIZER, e.organizer ?: account.name)
        put(Events.HAS_ATTENDEE_DATA, 1)
        put(Events.GUESTS_CAN_MODIFY, 0)
        put(Events.HAS_ALARM, if (e.reminders.isNotEmpty()) 1 else 0)
    }

    private fun writeExtras(eventId: Long, e: EventData) {
        val remindersUri = Reminders.CONTENT_URI.asSyncAdapter()
        val attendeesUri = Attendees.CONTENT_URI.asSyncAdapter()
        provider.delete(remindersUri, "${Reminders.EVENT_ID}=?", arrayOf(eventId.toString()))
        for (m in e.reminders) provider.insert(remindersUri, ContentValues().apply {
            put(Reminders.EVENT_ID, eventId); put(Reminders.MINUTES, m); put(Reminders.METHOD, Reminders.METHOD_ALERT)
        })
        provider.delete(attendeesUri, "${Attendees.EVENT_ID}=?", arrayOf(eventId.toString()))
        for (a in e.attendees) provider.insert(attendeesUri, ContentValues().apply {
            put(Attendees.EVENT_ID, eventId)
            put(Attendees.ATTENDEE_EMAIL, a.email)
            put(Attendees.ATTENDEE_NAME, a.name)
            put(Attendees.ATTENDEE_STATUS, a.status)
            put(Attendees.ATTENDEE_TYPE, a.type)
            put(Attendees.ATTENDEE_RELATIONSHIP, a.relationship)
        })
    }

    // ---------------------------------------------------------------------------------------------
    // Local changes going up
    // ---------------------------------------------------------------------------------------------

    private fun uploadDeletions(id: Long, cal: DavCollection) {
        val masters = mutableSetOf<Long>()
        provider.query(eventsUri, arrayOf(Events._ID, Events._SYNC_ID, Events.SYNC_DATA1, Events.ORIGINAL_ID), "${Events.CALENDAR_ID}=? AND ${Events.DELETED}=1", arrayOf(id.toString()), null)?.use { c ->
            while (c.moveToNext()) {
                val rowId = c.getLong(0)
                val name = c.getString(1)
                val original = if (c.isNull(3)) null else c.getLong(3)
                if (original != null) {
                    // A changed occurrence removed: the master goes up again without it.
                    masters += original
                } else if (name != null) {
                    val res = dav.delete(cal.url.resolve(name)!!, c.getString(2))
                    if (res.code !in 200..299 && res.code != 404 && res.code != 410 && res.code != 412) {
                        Log.w(TAG, "Deleting $name answered ${res.code}")
                        stats.errors++
                        continue
                    }
                    store.delete(key(cal, name))
                    provider.delete(eventsUri, "${Events.CALENDAR_ID}=? AND ${Events.ORIGINAL_SYNC_ID}=?", arrayOf(id.toString(), name))
                }
                provider.delete(ContentUris.withAppendedId(eventsUri, rowId), null, null)
                stats.deleted++
            }
        }
        for (m in masters) markDirty(m)
    }

    private fun markDirty(eventId: Long) {
        // Through the normal (not sync adapter) URI, so DIRTY is set as if the person changed it.
        provider.update(ContentUris.withAppendedId(Events.CONTENT_URI, eventId), ContentValues().apply { put(Events.DIRTY, 1) }, null, null)
    }

    /** Uploads changed and new events. Returns the names the server changed in the meantime (to download again). */
    private fun uploadChanges(id: Long, cal: DavCollection): Set<String> {
        val masters = linkedSetOf<Long>()
        provider.query(eventsUri, arrayOf(Events._ID, Events.ORIGINAL_ID), "${Events.CALENDAR_ID}=? AND ${Events.DIRTY}=1 AND ${Events.DELETED}=0", arrayOf(id.toString()), null)?.use { c ->
            while (c.moveToNext()) masters += if (c.isNull(1)) c.getLong(0) else c.getLong(1)
        }
        val conflicts = mutableSetOf<String>()
        for (masterId in masters) {
            try {
                upload(id, cal, masterId)?.let { conflicts += it }
            } catch (e: DavAuthException) {
                throw e
            } catch (e: DavException) {
                if (e.code == 0) throw e
                Log.w(TAG, "Uploading event $masterId: ${e.message}")
                stats.errors++
            }
        }
        return conflicts
    }

    private fun upload(id: Long, cal: DavCollection, masterId: Long): String? {
        val master = readEvent(masterId) ?: return null
        val (row, data) = master
        val exceptions = mutableListOf<EventData>()
        provider.query(eventsUri, EVENT_COLUMNS, "${Events.ORIGINAL_ID}=? AND ${Events.DELETED}=0", arrayOf(masterId.toString()), null)?.use { c ->
            while (c.moveToNext()) exceptions += fromCursor(c, withRecurrence = true)
        }
        val existingName = row.syncId
        val name = existingName ?: newName(data.uid)
        val uid = data.uid ?: name.removeSuffix(".ics")
        val original = existingName?.let { store.get(key(cal, it)) }
        val ics = EventMapping.write(data.copy(uid = uid), exceptions, original, account.name)
        val url = cal.url.resolve(name)!!
        val res = if (existingName != null) dav.put(url, ics, DavClient.ICS, ifMatch = row.etag)
                  else dav.put(url, ics, DavClient.ICS, ifNoneMatch = true)
        when {
            res.code in 200..299 -> {
                store.put(key(cal, name), ics)
                provider.update(ContentUris.withAppendedId(eventsUri, masterId), ContentValues().apply {
                    put(Events._SYNC_ID, name)
                    put(Events.UID_2445, uid)
                    put(Events.SYNC_DATA1, res.etag)
                    put(Events.DIRTY, 0)
                }, null, null)
                provider.update(eventsUri, ContentValues().apply {
                    put(Events.DIRTY, 0)
                    put(Events.ORIGINAL_SYNC_ID, name)
                }, "${Events.ORIGINAL_ID}=?", arrayOf(masterId.toString()))
                stats.uploaded++
                // No ETag in the answer: download it again to learn it.
                return if (res.etag == null) name else null
            }
            res.code == 412 -> return name
            else -> throw DavException(res.code, "The server answered PUT with ${res.code}")
        }
    }

    private fun discardLocalChanges(id: Long): Set<String> {
        val names = mutableSetOf<String>()
        provider.query(eventsUri, arrayOf(Events._ID, Events._SYNC_ID), "${Events.CALENDAR_ID}=? AND (${Events.DIRTY}=1 OR ${Events.DELETED}=1)", arrayOf(id.toString()), null)?.use { c ->
            while (c.moveToNext()) {
                c.getString(1)?.let { names += it }
                provider.delete(ContentUris.withAppendedId(eventsUri, c.getLong(0)), null, null)
            }
        }
        return names
    }

    private fun newName(uid: String?): String {
        val safe = uid?.takeIf { it.matches(Regex("[A-Za-z0-9._~@+=-]{1,190}")) }
        return (safe ?: java.util.UUID.randomUUID().toString()) + ".ics"
    }

    private data class Row(val syncId: String?, val etag: String?)

    private fun readEvent(eventId: Long): Pair<Row, EventData>? =
        provider.query(ContentUris.withAppendedId(eventsUri, eventId), EVENT_COLUMNS, null, null, null)?.use { c ->
            if (!c.moveToFirst()) null else Row(c.str(Events._SYNC_ID), c.str(Events.SYNC_DATA1)) to fromCursor(c, withRecurrence = false)
        }

    private fun fromCursor(c: Cursor, withRecurrence: Boolean): EventData {
        val eventId = c.getLong(c.getColumnIndexOrThrow(Events._ID))
        val allDay = c.int(Events.ALL_DAY) == 1
        val reminders = mutableListOf<Int>()
        provider.query(Reminders.CONTENT_URI.asSyncAdapter(), arrayOf(Reminders.MINUTES, Reminders.METHOD), "${Reminders.EVENT_ID}=?", arrayOf(eventId.toString()), null)?.use { r ->
            while (r.moveToNext()) { val m = r.getInt(0); if (m >= 0) reminders += m }
        }
        val attendees = mutableListOf<EventAttendee>()
        provider.query(Attendees.CONTENT_URI.asSyncAdapter(), arrayOf(Attendees.ATTENDEE_EMAIL, Attendees.ATTENDEE_NAME, Attendees.ATTENDEE_STATUS, Attendees.ATTENDEE_TYPE, Attendees.ATTENDEE_RELATIONSHIP), "${Attendees.EVENT_ID}=?", arrayOf(eventId.toString()), null)?.use { a ->
            while (a.moveToNext()) {
                val email = a.getString(0)?.takeIf { it.contains('@') } ?: continue
                attendees += EventAttendee(email, a.getString(1), a.getInt(2), a.getInt(3), a.getInt(4))
            }
        }
        val start = c.long(Events.DTSTART) ?: 0L
        val original = c.long(Events.ORIGINAL_INSTANCE_TIME)
        return EventData(
            uid = c.str(Events.UID_2445),
            title = c.str(Events.TITLE),
            location = c.str(Events.EVENT_LOCATION),
            description = c.str(Events.DESCRIPTION),
            start = start,
            end = c.long(Events.DTEND),
            duration = c.str(Events.DURATION),
            allDay = allDay,
            zone = c.str(Events.EVENT_TIMEZONE) ?: java.util.TimeZone.getDefault().id,
            rrule = c.str(Events.RRULE),
            rdate = c.str(Events.RDATE),
            exrule = c.str(Events.EXRULE),
            exdate = c.str(Events.EXDATE),
            status = c.int(Events.STATUS),
            availability = c.int(Events.AVAILABILITY) ?: EventMapping.AVAILABILITY_BUSY,
            access = c.int(Events.ACCESS_LEVEL) ?: EventMapping.ACCESS_DEFAULT,
            organizer = c.str(Events.ORGANIZER),
            color = null,
            reminders = reminders,
            attendees = attendees,
            recurrenceId = if (withRecurrence && original != null) ICalTime(original, c.int(Events.ORIGINAL_ALL_DAY) == 1, null) else null,
        )
    }

    private fun Cursor.str(col: String) = getColumnIndex(col).takeIf { it >= 0 && !isNull(it) }?.let { getString(it) }
    private fun Cursor.long(col: String) = getColumnIndex(col).takeIf { it >= 0 && !isNull(it) }?.let { getLong(it) }
    private fun Cursor.int(col: String) = getColumnIndex(col).takeIf { it >= 0 && !isNull(it) }?.let { getInt(it) }

    companion object {
        const val DEFAULT_COLOR = 0xFFF4511E.toInt() // Post's orange

        private val EVENT_COLUMNS = arrayOf(
            Events._ID, Events._SYNC_ID, Events.SYNC_DATA1, Events.UID_2445, Events.TITLE, Events.EVENT_LOCATION, Events.DESCRIPTION,
            Events.DTSTART, Events.DTEND, Events.DURATION, Events.ALL_DAY, Events.EVENT_TIMEZONE, Events.RRULE, Events.RDATE,
            Events.EXRULE, Events.EXDATE, Events.STATUS, Events.AVAILABILITY, Events.ACCESS_LEVEL, Events.ORGANIZER,
            Events.ORIGINAL_INSTANCE_TIME, Events.ORIGINAL_ALL_DAY,
        )
    }
}
