package com.williamsfyi.calendar

import java.time.DayOfWeek
import com.williamsfyi.davsync.Component
import com.williamsfyi.davsync.ContentLines
import com.williamsfyi.davsync.Property
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.zone.ZoneOffsetTransitionRule

/** An iCalendar DATE or DATE-TIME: when, whether it's a whole day, and its zone (null: floating, the phone's own). */
data class ICalTime(val millis: Long, val allDay: Boolean, val zone: ZoneId?) {
    /** The zone Android's calendar should keep with the event. */
    fun androidZone(): String = when {
        allDay -> "UTC"
        zone == null -> ZoneId.systemDefault().id
        zone is ZoneOffset && zone.totalSeconds == 0 -> "UTC"
        else -> zone.id
    }
}

object ICalTimes {
    private val DATE = DateTimeFormatter.ofPattern("yyyyMMdd")
    private val LOCAL = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss")

    /** Windows and a few other non-Olson time zone names calendars send (Outlook, Exchange). */
    private val WINDOWS = mapOf(
        "central standard time" to "America/Chicago", "eastern standard time" to "America/New_York",
        "mountain standard time" to "America/Denver", "us mountain standard time" to "America/Phoenix",
        "pacific standard time" to "America/Los_Angeles", "alaskan standard time" to "America/Anchorage",
        "hawaiian standard time" to "Pacific/Honolulu", "atlantic standard time" to "America/Halifax",
        "gmt standard time" to "Europe/London", "greenwich standard time" to "Atlantic/Reykjavik",
        "w. europe standard time" to "Europe/Berlin", "romance standard time" to "Europe/Paris",
        "central europe standard time" to "Europe/Budapest", "central european standard time" to "Europe/Warsaw",
        "e. europe standard time" to "Europe/Chisinau", "fle standard time" to "Europe/Kiev",
        "tokyo standard time" to "Asia/Tokyo", "china standard time" to "Asia/Shanghai", "india standard time" to "Asia/Kolkata",
        "aus eastern standard time" to "Australia/Sydney", "utc" to "UTC", "coordinated universal time" to "UTC",
    )
    private val OLSON_INSIDE = Regex("""((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)/[A-Za-z0-9_+\-]+(?:/[A-Za-z0-9_+\-]+)?)""")

    /** The zone a TZID names, or null when Post Calendar can't tell (the time is then read as the phone's own zone). */
    fun zone(tzid: String?): ZoneId? {
        if (tzid.isNullOrBlank()) return null
        val t = tzid.trim().trim('"')
        runCatching { return ZoneId.of(t) }
        WINDOWS[t.lowercase()]?.let { return ZoneId.of(it) }
        OLSON_INSIDE.find(t)?.let { m -> runCatching { return ZoneId.of(m.groupValues[1]) } }
        return null
    }

    /** DTSTART, DTEND, RECURRENCE-ID and the like. Null when the value can't be read. */
    fun parse(p: Property?, defaultZone: ZoneId = ZoneId.systemDefault()): ICalTime? {
        if (p == null) return null
        return parse(p.value.trim(), p.param("VALUE"), p.param("TZID"), defaultZone)
    }

    fun parse(value: String, valueType: String?, tzid: String?, defaultZone: ZoneId = ZoneId.systemDefault()): ICalTime? = runCatching {
        if (valueType.equals("DATE", true) || value.length == 8) {
            val d = LocalDate.parse(value.take(8), DATE)
            return ICalTime(d.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(), true, null)
        }
        val utc = value.endsWith("Z", true)
        val local = LocalDateTime.parse(value.trimEnd('Z', 'z').take(15), LOCAL)
        if (utc) return ICalTime(local.toInstant(ZoneOffset.UTC).toEpochMilli(), false, ZoneOffset.UTC)
        val zone = zone(tzid)
        ICalTime(local.atZone(zone ?: defaultZone).toInstant().toEpochMilli(), false, zone)
    }.getOrNull()

    /** A list value (EXDATE, RDATE): every time in it. */
    fun parseList(p: Property, defaultZone: ZoneId = ZoneId.systemDefault()): List<ICalTime> =
        p.value.split(',').mapNotNull { v -> v.trim().takeIf { it.isNotEmpty() && !it.contains('/') }?.let { parse(it, p.param("VALUE"), p.param("TZID"), defaultZone) } }

    /** Writes a time onto a property: a DATE for whole days, a local time with TZID, or UTC. */
    fun format(millis: Long, allDay: Boolean, zone: ZoneId?): Pair<String, Array<Pair<String, String>>> = when {
        allDay -> Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().format(DATE) to arrayOf("VALUE" to "DATE")
        zone == null || zone == ZoneOffset.UTC || zone.id == "UTC" || zone.id == "Etc/UTC" ->
            Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDateTime().format(LOCAL) + "Z" to emptyArray()
        else -> Instant.ofEpochMilli(millis).atZone(zone).toLocalDateTime().format(LOCAL) to arrayOf("TZID" to zone.id)
    }

    /** Android's EXDATE/RDATE form: comma-separated UTC times ("20240101T100000Z"), or dates for whole days. */
    fun androidList(times: List<ICalTime>): String? = times.takeIf { it.isNotEmpty() }?.joinToString(",") { t ->
        if (t.allDay) Instant.ofEpochMilli(t.millis).atZone(ZoneOffset.UTC).toLocalDate().format(DATE)
        else Instant.ofEpochMilli(t.millis).atZone(ZoneOffset.UTC).toLocalDateTime().format(LOCAL) + "Z"
    }

    /** Reads Android's EXDATE/RDATE back (it may also hold `TZID;…` from other apps). */
    fun fromAndroidList(value: String?): List<ICalTime> {
        if (value.isNullOrBlank()) return emptyList()
        var tzid: String? = null
        var list = value
        // Some apps write "Europe/Berlin;20240101T100000,…"
        if (value.contains(';')) { tzid = value.substringBefore(';'); list = value.substringAfter(';') }
        return list.split(',', '\n').mapNotNull { v -> v.trim().takeIf { it.isNotEmpty() }?.let { parse(it, null, tzid) } }
    }

    // ---------------------------------------------------------------------------------------------
    // Durations (RFC 5545 section 3.3.6)
    // ---------------------------------------------------------------------------------------------

    // The T is optional: Android's calendar writes "P3600S".
    private val DURATION = Regex("""^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$""", RegexOption.IGNORE_CASE)

    fun duration(value: String?): Duration? {
        val m = DURATION.matchEntire(value?.trim() ?: return null) ?: return null
        val (sign, w, d, h, min, s) = m.destructured
        val total = Duration.ofDays((w.toLongOrNull() ?: 0) * 7 + (d.toLongOrNull() ?: 0))
            .plusHours(h.toLongOrNull() ?: 0).plusMinutes(min.toLongOrNull() ?: 0).plusSeconds(s.toLongOrNull() ?: 0)
        return if (sign == "-") total.negated() else total
    }

    /** Android's DURATION for repeating events: "P1D" for whole days, otherwise seconds ("PT3600S"). */
    fun androidDuration(d: Duration, allDay: Boolean): String =
        if (allDay && d.seconds % 86400 == 0L) "P${maxOf(1, d.seconds / 86400)}D" else "PT${maxOf(0, d.seconds)}S"

    fun formatDuration(d: Duration): String {
        val neg = d.isNegative
        var s = d.abs().seconds
        val days = s / 86400; s %= 86400
        val h = s / 3600; s %= 3600
        val m = s / 60; s %= 60
        return buildString {
            if (neg) append('-')
            append('P')
            if (days > 0) append(days).append('D')
            if (h > 0 || m > 0 || s > 0 || days == 0L) {
                append('T')
                if (h > 0) append(h).append('H')
                if (m > 0) append(m).append('M')
                if (s > 0 || (h == 0L && m == 0L)) append(s).append('S')
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // VTIMEZONE (RFC 5545 section 3.6.5), from the phone's own time zone rules
    // ---------------------------------------------------------------------------------------------

    /** A VTIMEZONE for [zone], so a TZID in an event names a zone the file defines. */
    fun vtimezone(zone: ZoneId): Component {
        val tz = Component("VTIMEZONE")
        tz.add("TZID", zone.id)
        val rules = zone.rules
        val transitions = rules.transitionRules
        val fmt = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss")
        fun offset(o: ZoneOffset): String {
            val total = o.totalSeconds
            val sign = if (total < 0) "-" else "+"
            val abs = Math.abs(total)
            return "%s%02d%02d".format(sign, abs / 3600, abs % 3600 / 60)
        }
        if (transitions.isEmpty()) {
            val now = rules.getOffset(Instant.now())
            tz.children += Component("STANDARD").apply {
                add("DTSTART", "19700101T000000")
                add("TZOFFSETFROM", offset(now))
                add("TZOFFSETTO", offset(now))
            }
            return tz
        }
        for (rule in transitions) {
            val daylight = rule.offsetAfter.totalSeconds > rule.standardOffset.totalSeconds
            val c = Component(if (daylight) "DAYLIGHT" else "STANDARD")
            val start = firstOccurrence(rule, 1970)
            c.add("DTSTART", start.format(fmt))
            c.add("TZOFFSETFROM", offset(rule.offsetBefore))
            c.add("TZOFFSETTO", offset(rule.offsetAfter))
            byDay(rule)?.let { c.add("RRULE", "FREQ=YEARLY;BYMONTH=${rule.month.value};BYDAY=$it") }
            tz.children += c
        }
        return tz
    }

    private fun firstOccurrence(rule: ZoneOffsetTransitionRule, year: Int): LocalDateTime {
        val t = rule.createTransition(year)
        // In the time the change is announced in: the wall clock just before it.
        return t.dateTimeBefore
    }

    private fun byDay(rule: ZoneOffsetTransitionRule): String? {
        val dow = rule.dayOfWeek ?: return null
        val day = when (dow) {
            DayOfWeek.MONDAY -> "MO"; DayOfWeek.TUESDAY -> "TU"; DayOfWeek.WEDNESDAY -> "WE"; DayOfWeek.THURSDAY -> "TH"
            DayOfWeek.FRIDAY -> "FR"; DayOfWeek.SATURDAY -> "SA"; DayOfWeek.SUNDAY -> "SU"
        }
        val indicator = rule.dayOfMonthIndicator
        return when {
            indicator < 0 -> "-1$day"
            else -> "${(indicator - 1) / 7 + 1}$day"
        }
    }
}
