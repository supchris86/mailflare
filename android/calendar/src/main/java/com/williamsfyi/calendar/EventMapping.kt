package com.williamsfyi.calendar

import com.williamsfyi.davsync.Component
import com.williamsfyi.davsync.ContentLines
import com.williamsfyi.davsync.Property
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** An attendee as Android's calendar keeps it. */
data class EventAttendee(
    val email: String,
    val name: String?,
    /** CalendarContract.Attendees.ATTENDEE_STATUS_* */
    val status: Int,
    /** CalendarContract.Attendees.TYPE_* */
    val type: Int,
    /** CalendarContract.Attendees.RELATIONSHIP_* */
    val relationship: Int,
)

/**
 * One VEVENT as Android's calendar keeps it (CalendarContract.Events), the master or one changed
 * occurrence (with [recurrenceId]). Times are epoch milliseconds; whole-day events start at UTC midnight.
 */
data class EventData(
    val uid: String?,
    val title: String?,
    val location: String?,
    val description: String?,
    val start: Long,
    /** DTEND for an event that doesn't repeat. */
    val end: Long?,
    /** DURATION for one that does (Android wants DURATION, not DTEND, there). */
    val duration: String?,
    val allDay: Boolean,
    val zone: String,
    val rrule: String?,
    val rdate: String?,
    val exrule: String?,
    val exdate: String?,
    /** CalendarContract.Events.STATUS_* or null. */
    val status: Int?,
    /** CalendarContract.Events.AVAILABILITY_* */
    val availability: Int,
    /** CalendarContract.Events.ACCESS_* */
    val access: Int,
    val organizer: String?,
    val color: Int?,
    /** Minutes before the start. */
    val reminders: List<Int>,
    val attendees: List<EventAttendee>,
    val recurrenceId: ICalTime?,
)

/** Converts between iCalendar VEVENTs and Android's calendar rows. */
object EventMapping {
    // CalendarContract constants, copied so this file has no Android dependency (and runs in plain unit tests).
    const val STATUS_TENTATIVE = 0
    const val STATUS_CONFIRMED = 1
    const val STATUS_CANCELED = 2
    const val AVAILABILITY_BUSY = 0
    const val AVAILABILITY_FREE = 1
    const val ACCESS_DEFAULT = 0
    const val ACCESS_CONFIDENTIAL = 1
    const val ACCESS_PRIVATE = 2
    const val ACCESS_PUBLIC = 3
    const val ATTENDEE_NONE = 0
    const val ATTENDEE_ACCEPTED = 1
    const val ATTENDEE_DECLINED = 2
    const val ATTENDEE_INVITED = 3
    const val ATTENDEE_TENTATIVE = 4
    const val TYPE_NONE = 0
    const val TYPE_REQUIRED = 1
    const val TYPE_OPTIONAL = 2
    const val TYPE_RESOURCE = 3
    const val RELATIONSHIP_ATTENDEE = 1
    const val RELATIONSHIP_ORGANIZER = 2

    private val STAMP = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC)

    /** The events in an iCalendar file: the master first, then its changed occurrences. Empty when there are none. */
    fun read(ics: String, defaultZone: ZoneId = ZoneId.systemDefault()): List<EventData> {
        val cal = ContentLines.parse(ics).firstOrNull { it.name == "VCALENDAR" } ?: return emptyList()
        val events = cal.components("VEVENT").mapNotNull { fromVEvent(it, defaultZone) }
        val master = events.firstOrNull { it.recurrenceId == null }
        return if (master != null) listOf(master) + events.filter { it.recurrenceId != null } else events.take(1).map { it.copy(recurrenceId = null) }
    }

    fun fromVEvent(v: Component, defaultZone: ZoneId = ZoneId.systemDefault()): EventData? {
        val start = ICalTimes.parse(v.prop("DTSTART"), defaultZone) ?: return null
        val endTime = ICalTimes.parse(v.prop("DTEND"), defaultZone)
        val length: Duration = when {
            endTime != null -> Duration.ofMillis(maxOf(0, endTime.millis - start.millis))
            v.value("DURATION") != null -> ICalTimes.duration(v.value("DURATION")) ?: Duration.ZERO
            start.allDay -> Duration.ofDays(1)
            else -> Duration.ZERO
        }.let { if (start.allDay && it.isZero) Duration.ofDays(1) else it }
        val rrule = v.all("RRULE").firstOrNull()?.value?.trim()?.ifEmpty { null }
        val recurrenceId = ICalTimes.parse(v.prop("RECURRENCE-ID"), defaultZone)
        val repeats = rrule != null || v.prop("RDATE") != null
        val exdates = v.all("EXDATE").flatMap { ICalTimes.parseList(it, defaultZone) }
        val rdates = v.all("RDATE").flatMap { ICalTimes.parseList(it, defaultZone) }
        val status = when (v.value("STATUS")?.trim()?.uppercase()) {
            "TENTATIVE" -> STATUS_TENTATIVE; "CONFIRMED" -> STATUS_CONFIRMED; "CANCELLED", "CANCELED" -> STATUS_CANCELED; else -> null
        }
        val organizer = v.prop("ORGANIZER")?.value?.let(::mailto)
        val attendees = v.all("ATTENDEE").mapNotNull { a ->
            val email = mailto(a.value) ?: return@mapNotNull null
            EventAttendee(
                email = email,
                name = a.param("CN"),
                status = when (a.param("PARTSTAT")?.uppercase()) {
                    "ACCEPTED" -> ATTENDEE_ACCEPTED; "DECLINED" -> ATTENDEE_DECLINED; "TENTATIVE" -> ATTENDEE_TENTATIVE
                    "NEEDS-ACTION" -> ATTENDEE_INVITED; else -> ATTENDEE_NONE
                },
                type = when {
                    a.param("CUTYPE").equals("RESOURCE", true) || a.param("CUTYPE").equals("ROOM", true) -> TYPE_RESOURCE
                    a.param("ROLE").equals("OPT-PARTICIPANT", true) || a.param("ROLE").equals("NON-PARTICIPANT", true) -> TYPE_OPTIONAL
                    else -> TYPE_REQUIRED
                },
                relationship = if (organizer != null && email.equals(organizer, true)) RELATIONSHIP_ORGANIZER else RELATIONSHIP_ATTENDEE,
            )
        }
        val reminders = v.components("VALARM").mapNotNull { alarm -> reminderMinutes(alarm, start) }.distinct().sorted()
        return EventData(
            uid = v.value("UID")?.trim(),
            title = v.value("SUMMARY")?.let(ContentLines::unescape),
            location = v.value("LOCATION")?.let(ContentLines::unescape),
            description = v.value("DESCRIPTION")?.let(ContentLines::unescape),
            start = start.millis,
            end = if (repeats && recurrenceId == null) null else start.millis + length.toMillis(),
            duration = if (repeats && recurrenceId == null) ICalTimes.androidDuration(length, start.allDay) else null,
            allDay = start.allDay,
            zone = start.androidZone(),
            rrule = if (recurrenceId == null) rrule else null,
            rdate = if (recurrenceId == null) ICalTimes.androidList(rdates) else null,
            exrule = if (recurrenceId == null) v.value("EXRULE")?.trim()?.ifEmpty { null } else null,
            exdate = if (recurrenceId == null) ICalTimes.androidList(exdates) else null,
            status = status,
            availability = if (v.value("TRANSP").equals("TRANSPARENT", true)) AVAILABILITY_FREE else AVAILABILITY_BUSY,
            access = when (v.value("CLASS")?.uppercase()) { "PRIVATE" -> ACCESS_PRIVATE; "CONFIDENTIAL" -> ACCESS_CONFIDENTIAL; "PUBLIC" -> ACCESS_PUBLIC; else -> ACCESS_DEFAULT },
            organizer = organizer,
            color = null,
            reminders = reminders,
            attendees = attendees,
            recurrenceId = recurrenceId,
        )
    }

    /** Minutes before the start for a VALARM Android can show (relative to the start, not after it); else null. */
    fun reminderMinutes(alarm: Component, start: ICalTime? = null): Int? {
        val trigger = alarm.prop("TRIGGER") ?: return null
        if (trigger.param("VALUE").equals("DATE-TIME", true)) {
            val at = ICalTimes.parse(trigger) ?: return null
            val s = start ?: return null
            val minutes = (s.millis - at.millis) / 60000
            return minutes.takeIf { it >= 0 }?.toInt()
        }
        if (trigger.param("RELATED").equals("END", true)) return null
        val d = ICalTimes.duration(trigger.value) ?: return null
        if (d.isNegative || d.isZero) return (-d.toMinutes()).toInt()
        return null
    }

    fun mailto(value: String?): String? {
        val v = value?.trim() ?: return null
        val email = if (v.startsWith("mailto:", true)) v.substring(7) else v
        return email.takeIf { it.contains('@') }
    }

    // ---------------------------------------------------------------------------------------------
    // Writing: Android's rows into an iCalendar file, keeping what Post Calendar doesn't manage
    // ---------------------------------------------------------------------------------------------

    /**
     * The iCalendar file for [master] and its changed [exceptions] (cancelled ones become EXDATEs).
     * [original] is the file as last read from the server: its other properties, alarms Post Calendar didn't
     * import and anything else are kept.
     */
    fun write(master: EventData, exceptions: List<EventData>, original: String?, selfEmail: String?, now: Instant = Instant.now()): String {
        val cal = original?.let { ContentLines.parse(it).firstOrNull { c -> c.name == "VCALENDAR" } } ?: Component("VCALENDAR").apply {
            add("VERSION", "2.0")
            add("PRODID", "-//Post//Post Calendar for Android//EN")
            add("CALSCALE", "GREGORIAN")
        }
        val oldEvents = cal.components("VEVENT")
        val oldMaster = oldEvents.firstOrNull { it.prop("RECURRENCE-ID") == null }
        val oldByRecurrence = oldEvents.filter { it.prop("RECURRENCE-ID") != null }
            .associateBy { ICalTimes.parse(it.prop("RECURRENCE-ID"))?.millis }
        cal.children.removeAll { it.name == "VEVENT" }

        val zones = mutableSetOf<ZoneId>()
        val masterZone = if (master.allDay) null else zoneOf(master.zone)
        val uid = master.uid ?: oldMaster?.value("UID") ?: java.util.UUID.randomUUID().toString()

        val cancelled = exceptions.filter { it.status == STATUS_CANCELED && it.recurrenceId != null }
        val changed = exceptions.filter { it.status != STATUS_CANCELED && it.recurrenceId != null }

        val m = oldMaster ?: Component("VEVENT")
        fill(m, master, uid, masterZone, isNew = oldMaster == null, selfEmail = selfEmail, now = now, zones = zones)
        // Occurrences deleted on the phone: EXDATEs on the master.
        val exdates = ICalTimes.fromAndroidList(master.exdate) + cancelled.mapNotNull { it.recurrenceId }
        m.remove("EXDATE")
        if (master.rrule != null || master.rdate != null) {
            for (t in exdates.distinctBy { it.millis }) {
                val (value, params) = ICalTimes.format(t.millis, master.allDay, masterZone)
                m.add("EXDATE", value, *params)
            }
        }
        cal.children += m

        for (e in changed) {
            val rid = e.recurrenceId!!
            val v = oldByRecurrence[rid.millis] ?: Component("VEVENT")
            val zone = if (e.allDay) null else zoneOf(e.zone)
            fill(v, e.copy(rrule = null, rdate = null, exrule = null, exdate = null), uid, zone, isNew = !oldByRecurrence.containsKey(rid.millis), selfEmail = selfEmail, now = now, zones = zones)
            val (value, params) = ICalTimes.format(rid.millis, master.allDay, masterZone)
            v.set("RECURRENCE-ID", value, *params)
            cal.children += v
        }

        // Every zone named by a TZID gets its VTIMEZONE (other apps' VTIMEZONEs stay as they were).
        val have = cal.components("VTIMEZONE").mapNotNull { it.value("TZID") }.toSet()
        for (z in zones) if (z.id !in have) cal.children.add(0, ICalTimes.vtimezone(z))
        cal.children.sortBy { if (it.name == "VTIMEZONE") 0 else 1 }
        return ContentLines.write(cal)
    }

    private fun zoneOf(id: String): ZoneId? = runCatching { ZoneId.of(id) }.getOrNull()?.takeUnless { it.id == "UTC" || it.id == "Etc/UTC" || it == ZoneOffset.UTC }

    private fun fill(v: Component, e: EventData, uid: String, zone: ZoneId?, isNew: Boolean, selfEmail: String?, now: Instant, zones: MutableSet<ZoneId>) {
        v.set("UID", uid)
        v.set("DTSTAMP", STAMP.format(now))
        v.set("LAST-MODIFIED", STAMP.format(now))
        v.prop("SEQUENCE")?.value?.trim()?.toIntOrNull()?.let { v.set("SEQUENCE", (it + 1).toString()) }
        if (zone != null) zones += zone
        val (startValue, startParams) = ICalTimes.format(e.start, e.allDay, zone)
        v.set("DTSTART", startValue, *startParams)
        val length = when {
            e.end != null -> Duration.ofMillis(maxOf(0, e.end - e.start))
            e.duration != null -> ICalTimes.duration(e.duration) ?: Duration.ZERO
            else -> if (e.allDay) Duration.ofDays(1) else Duration.ZERO
        }
        v.remove("DURATION")
        val (endValue, endParams) = ICalTimes.format(e.start + length.toMillis(), e.allDay, zone)
        v.set("DTEND", endValue, *endParams)
        v.set("SUMMARY", e.title?.takeIf { it.isNotEmpty() }?.let(ContentLines::escape))
        v.set("LOCATION", e.location?.takeIf { it.isNotEmpty() }?.let(ContentLines::escape))
        v.set("DESCRIPTION", e.description?.takeIf { it.isNotEmpty() }?.let(ContentLines::escape))
        v.set("RRULE", e.rrule?.removePrefix("RRULE:")?.takeIf { it.isNotBlank() })
        v.set("EXRULE", e.exrule?.takeIf { it.isNotBlank() })
        v.remove("RDATE")
        for (t in ICalTimes.fromAndroidList(e.rdate)) {
            val (value, params) = ICalTimes.format(t.millis, e.allDay, zone)
            v.add("RDATE", value, *params)
        }
        if (e.status != null || !isNew) v.set("STATUS", when (e.status) { STATUS_TENTATIVE -> "TENTATIVE"; STATUS_CANCELED -> "CANCELLED"; STATUS_CONFIRMED -> "CONFIRMED"; else -> null } ?: v.value("STATUS"))
        v.set("TRANSP", if (e.availability == AVAILABILITY_FREE) "TRANSPARENT" else "OPAQUE")
        when (e.access) {
            ACCESS_PRIVATE -> v.set("CLASS", "PRIVATE"); ACCESS_CONFIDENTIAL -> v.set("CLASS", "CONFIDENTIAL"); ACCESS_PUBLIC -> v.set("CLASS", "PUBLIC")
            else -> if (isNew) v.remove("CLASS")
        }
        // Alarms: the ones Post Calendar shows as reminders are replaced by the phone's; any other kind is kept.
        v.children.removeAll { it.name == "VALARM" && reminderMinutes(it) != null }
        for (minutes in e.reminders.distinct().sorted()) {
            v.children += Component("VALARM").apply {
                add("ACTION", "DISPLAY")
                add("DESCRIPTION", ContentLines.escape(e.title?.ifBlank { null } ?: "Reminder"))
                add("TRIGGER", ICalTimes.formatDuration(Duration.ofMinutes(-minutes.toLong())))
            }
        }
        // Guests: a new event gets the phone's guest list; an existing one keeps the server's (Mailflare manages invitations).
        if (isNew) {
            val guests = e.attendees.filter { it.relationship != RELATIONSHIP_ORGANIZER && !it.email.equals(selfEmail, true) }
            if (guests.isNotEmpty()) {
                val org = e.organizer ?: selfEmail
                if (org != null) v.set("ORGANIZER", "mailto:$org")
                for (g in guests) {
                    v.add("ATTENDEE", "mailto:${g.email}", *buildList {
                        g.name?.takeIf { it.isNotBlank() }?.let { add("CN" to it) }
                        add("ROLE" to if (g.type == TYPE_OPTIONAL) "OPT-PARTICIPANT" else "REQ-PARTICIPANT")
                        add("PARTSTAT" to when (g.status) { ATTENDEE_ACCEPTED -> "ACCEPTED"; ATTENDEE_DECLINED -> "DECLINED"; ATTENDEE_TENTATIVE -> "TENTATIVE"; else -> "NEEDS-ACTION" })
                        if (g.type == TYPE_RESOURCE) add("CUTYPE" to "RESOURCE")
                    }.toTypedArray())
                }
            }
        }
    }
}
