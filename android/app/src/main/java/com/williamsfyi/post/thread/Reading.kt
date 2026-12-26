package com.williamsfyi.post.thread

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.CalendarContract
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.JmapExtras
import java.text.DateFormat
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Date
import rs.ltt.android.entity.EmailWithBodies
import rs.ltt.jmap.common.entity.Downloadable

/** Links in messages: tracking parameters removed, and a look at where it goes before it opens. */
object Links {
    /** The link waiting for the "Open link?" dialog. */
    val pending = mutableStateOf<Uri?>(null)

    private val TRACKING = Regex(
        "(?i)^(utm_.*|fbclid|gclid|gbraid|wbraid|dclid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|__hssc|__hstc|__hsfp|hsctatracking|" +
            "mkt_tok|oly_anon_id|oly_enc_id|vero_id|vero_conv|yclid|igshid|si|ref_src|s_cid|trk|trkCampaign|sc_campaign|" +
            "sc_channel|sc_content|sc_medium|sc_outcome|sc_geo|sc_country|_openstat|wickedid|ttclid|rb_clickid|ml_subscriber|ml_subscriber_hash|ck_subscriber_id)$",
    )

    /** The same address without known tracking parameters. */
    fun clean(uri: Uri): Uri {
        if (uri.scheme !in setOf("http", "https") || uri.query.isNullOrEmpty()) return uri
        val b = uri.buildUpon().clearQuery()
        var kept = 0
        uri.queryParameterNames.forEach { name ->
            if (!TRACKING.matches(name)) uri.getQueryParameters(name).forEach { b.appendQueryParameter(name, it); kept++ }
        }
        return b.build()
    }

    fun removed(original: Uri, cleaned: Uri): Int =
        original.queryParameterNames.count { TRACKING.matches(it) }.takeIf { cleaned != original } ?: 0

    fun request(ctx: Context, uri: Uri, confirm: Boolean, cleanUp: Boolean) {
        val target = if (cleanUp) clean(uri) else uri
        if (!confirm || target.scheme !in setOf("http", "https")) launch(ctx, target) else pending.value = uri
    }

    fun launch(ctx: Context, uri: Uri) {
        runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
}

/** "Open link?" with the cleaned address, its site, and Copy. */
@Composable
fun LinkDialog(cleanUp: Boolean) {
    val uri = Links.pending.value ?: return
    val ctx = LocalContext.current
    val cleaned = if (cleanUp) Links.clean(uri) else uri
    val removed = if (cleanUp) Links.removed(uri, cleaned) else 0
    AlertDialog(
        onDismissRequest = { Links.pending.value = null },
        title = { Text("Open link?") },
        text = {
            Column {
                Text(cleaned.host.orEmpty().removePrefix("www."), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text(cleaned.toString().take(400), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (removed > 0) {
                    Spacer(Modifier.height(8.dp))
                    Text(if (removed == 1) "1 tracking parameter removed." else "$removed tracking parameters removed.", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
            }
        },
        confirmButton = { TextButton(onClick = { Links.pending.value = null; Links.launch(ctx, cleaned) }) { Text("Open") } },
        dismissButton = {
            Row {
                TextButton(onClick = {
                    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Link", cleaned.toString()))
                    Links.pending.value = null
                }) { Text("Copy") }
                TextButton(onClick = { Links.pending.value = null }) { Text("Cancel") }
            }
        },
    )
}

/** Message text size, 75% to 200%. */
@Composable
fun TextSizeDialog(current: Int, onDismiss: () -> Unit, onSet: (Int) -> Unit) {
    var v by remember { mutableFloatStateOf(current.toFloat()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Text size") },
        text = {
            Column {
                Text("The quick brown fox jumps over the lazy dog.", style = MaterialTheme.typography.bodyLarge.let { it.copy(fontSize = it.fontSize * (v / 100f)) })
                Spacer(Modifier.height(12.dp))
                Slider(value = v, onValueChange = { v = it }, valueRange = 75f..200f, steps = 4)
                Text("${v.toInt()}%", style = MaterialTheme.typography.labelMedium, modifier = Modifier.align(Alignment.End))
            }
        },
        confirmButton = { TextButton(onClick = { onSet(v.toInt()) }) { Text("Done") } },
        dismissButton = { TextButton(onClick = { onSet(100) }) { Text("Reset") } },
    )
}

private var printing: WebView? = null

/** Prints the conversation (Android's print screen also offers Save as PDF). */
suspend fun printThread(ctx: Context, subject: String, emails: List<EmailWithBodies>, extras: JmapExtras, allowRemote: Boolean) {
    fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    val fmt = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT)
    val parts = emails.filter { !it.isDraft }.map { e ->
        val html = runCatching { extras.htmlBody(e.id) }.getOrNull()?.html
            ?.replace(Regex("(?is)<script.*?</script>"), "")?.replace(Regex("(?is)<(style|head)[^>]*>.*?</\\1>"), "")
        val from = e.firstFrom.let { f -> (f as? rs.ltt.android.entity.From.Named)?.let { listOfNotNull(it.name, it.email?.let { a -> "&lt;${esc(a)}&gt;" }).joinToString(" ") } } ?: ""
        val to = esc(e.toAndCc.joinToString(", "))
        val body = html ?: "<pre>${esc(e.textBodies.joinToString("\n\n"))}</pre>"
        """<div class="m"><div class="h"><b>${from}</b><br>To: $to<br>${esc(e.effectiveDate?.let { fmt.format(Date.from(it)) } ?: "")}</div><div class="b">$body</div></div>"""
    }
    val page = """<html><head><meta charset="utf-8"><style>
body{font-family:sans-serif;font-size:11pt;color:#000;margin:0}
h1{font-size:16pt;margin:0 0 12pt}
.m{border-top:1px solid #999;padding:10pt 0;page-break-inside:auto}
.h{font-size:9.5pt;color:#333;margin-bottom:8pt}
img{max-width:100%;height:auto} table{max-width:100%} pre{white-space:pre-wrap;font-family:inherit}
</style></head><body><h1>${esc(subject.ifBlank { "(no subject)" })}</h1>${parts.joinToString("")}</body></html>"""
    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
        val web = WebView(ctx)
        web.settings.javaScriptEnabled = false
        web.settings.blockNetworkImage = !allowRemote
        printing = web
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                val job = "Post – " + subject.ifBlank { "message" }.take(60)
                val pm = ctx.getSystemService(Context.PRINT_SERVICE) as PrintManager
                pm.print(job, view.createPrintDocumentAdapter(job), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.NA_LETTER).build())
            }
        }
        web.loadDataWithBaseURL("about:blank", page, "text/html", "utf-8", null)
    }
}

/** One event from an invite (.ics). */
data class Invite(
    val summary: String, val start: Long?, val end: Long?, val allDay: Boolean,
    val location: String?, val organizer: String?, val description: String?, val method: String?, val cancelled: Boolean,
)

/** Reads the first VEVENT of an iCalendar file (unfolded lines, TZID or UTC times, all-day dates). */
fun parseInvite(ics: String): Invite? {
    val lines = ics.replace("\r\n", "\n").replace(Regex("\n[ \t]"), "").split("\n")
    var method: String? = null
    var inEvent = false
    val f = mutableMapOf<String, Pair<Map<String, String>, String>>()
    for (line in lines) {
        if (line.startsWith("METHOD:")) method = line.substringAfter(':').trim()
        if (line == "BEGIN:VEVENT") { inEvent = true; continue }
        if (line == "END:VEVENT") break
        if (!inEvent || ':' !in line) continue
        val head = line.substringBefore(':'); val value = line.substringAfter(':')
        val name = head.substringBefore(';').uppercase()
        if (name in f) continue
        val params = head.split(';').drop(1).associate { it.substringBefore('=').uppercase() to it.substringAfter('=').trim('"') }
        f[name] = params to value
    }
    if (!inEvent) return null
    fun text(k: String) = f[k]?.second?.replace("\\n", "\n")?.replace("\\N", "\n")?.replace("\\,", ",")?.replace("\\;", ";")?.replace("\\\\", "\\")?.trim()?.ifBlank { null }
    fun time(k: String): Pair<Long?, Boolean> {
        val (p, v) = f[k] ?: return null to false
        return runCatching {
            if (p["VALUE"] == "DATE" || v.length == 8) LocalDate.parse(v, DateTimeFormatter.BASIC_ISO_DATE).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() to true
            else {
                val ldt = LocalDateTime.parse(v.removeSuffix("Z"), DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss"))
                val zone = if (v.endsWith("Z")) ZoneOffset.UTC else p["TZID"]?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.systemDefault()
                ldt.atZone(zone).toInstant().toEpochMilli() to false
            }
        }.getOrDefault(null to false)
    }
    val (start, allDay) = time("DTSTART")
    val end = time("DTEND").first
    val organizer = f["ORGANIZER"]?.let { (p, v) -> p["CN"] ?: v.removePrefix("mailto:").removePrefix("MAILTO:") }
    return Invite(
        summary = text("SUMMARY") ?: "(no title)", start = start, end = end, allDay = allDay,
        location = text("LOCATION"), organizer = organizer, description = text("DESCRIPTION"),
        method = method, cancelled = method == "CANCEL" || text("STATUS") == "CANCELLED",
    )
}

fun isInvite(type: String?, name: String?): Boolean =
    type?.startsWith("text/calendar", ignoreCase = true) == true || type?.startsWith("application/ics", ignoreCase = true) == true ||
        name?.endsWith(".ics", ignoreCase = true) == true

/** The invite card: what, when, where, with Add to calendar. */
@Composable
fun InviteCard(part: Downloadable, extras: JmapExtras, onOpen: () -> Unit) {
    val ctx = LocalContext.current
    val invite by produceState<Invite?>(null, part.blobId) {
        value = runCatching { parseInvite(String(extras.download(part), Charsets.UTF_8)) }.getOrNull()
    }
    val i = invite ?: return
    Surface(shape = RoundedCornerShape(20.dp), color = if (i.cancelled) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Event, null, Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(if (i.cancelled) "Event cancelled" else if (i.method == "REPLY") "Invitation reply" else if (i.method == "REQUEST") "Invitation" else "Event",
                    style = MaterialTheme.typography.labelLarge)
            }
            Spacer(Modifier.height(6.dp))
            Text(i.summary, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            i.start?.let { s ->
                val d = if (i.allDay) DateFormat.getDateInstance(DateFormat.FULL).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(Date(s))
                else DateFormat.getDateTimeInstance(DateFormat.FULL, DateFormat.SHORT).format(Date(s)) +
                    (i.end?.let { e -> " – " + DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(e)) } ?: "")
                Text(d, style = MaterialTheme.typography.bodyMedium)
            }
            i.location?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            i.organizer?.let { Text("Organizer: $it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (!i.cancelled && i.start != null) {
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(onClick = {
                        val intent = Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
                            .putExtra(CalendarContract.Events.TITLE, i.summary)
                            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, i.start)
                            .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, i.allDay)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        i.end?.let { intent.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, it) }
                        i.location?.let { intent.putExtra(CalendarContract.Events.EVENT_LOCATION, it) }
                        i.description?.let { intent.putExtra(CalendarContract.Events.DESCRIPTION, it.take(2000)) }
                        runCatching { ctx.startActivity(intent) }
                    }) { Text("Add to calendar") }
                    OutlinedButton(onClick = onOpen) { Text("Open invite") }
                }
            }
        }
    }
}
