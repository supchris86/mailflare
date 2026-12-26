package com.williamsfyi.post.ui

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Spacer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.AllInbox
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Drafts
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.LabelImportant
import androidx.compose.material.icons.outlined.Report
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import rs.ltt.jmap.common.entity.Role

// Calm, muted avatar colours (like Sterna's): sea greens, slate blues, a dusty rose.
private val avatarLight = listOf(
    Color(0xFF6F8F8A), Color(0xFFC48F86), Color(0xFF3F7279), Color(0xFF245E68), Color(0xFF16495A),
    Color(0xFF22332F), Color(0xFF4E6762), Color(0xFF8A7F9E), Color(0xFF5E7C94), Color(0xFFA88A5C),
)
private val avatarDark = listOf(
    Color(0xFF5F8A83), Color(0xFFC26B5A), Color(0xFF8DB4C1), Color(0xFF9CC4CE), Color(0xFFAED8E4),
    Color(0xFFB4D6CE), Color(0xFF93B3AC), Color(0xFFB7ADCC), Color(0xFF9FB9CF), Color(0xFFD4BC8F),
)

/** A coloured initial, the colour fixed per address. The letter is dark or light, whichever reads. */
@Composable
fun Avatar(name: String?, key: String?, size: Dp = 40.dp, shape: Shape = CircleShape, modifier: Modifier = Modifier) {
    val label = (name?.trim()?.takeIf { it.isNotEmpty() } ?: key ?: "?")
    val initial = label.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?"
    val palette = if (MaterialTheme.colorScheme.surface.luminance() < 0.5f) avatarDark else avatarLight
    val color = palette[Math.floorMod((key ?: label).lowercase().hashCode(), palette.size)]
    val ink = if (color.luminance() > 0.33f) Color(0xFF101A1C) else Color.White
    val photo = if (LocalContactPhotos.current) ContactPhotos.rememberPhoto(key) else null
    if (photo != null) {
        coil3.compose.AsyncImage(model = photo, contentDescription = null, contentScale = androidx.compose.ui.layout.ContentScale.Crop,
            modifier = modifier.size(size).clip(shape).background(color))
        return
    }
    val logo = if (LocalSenderLogos.current) SenderLogo.url(key) else null
    var shown by androidx.compose.runtime.remember(logo) { androidx.compose.runtime.mutableStateOf(false) }
    Box(modifier.size(size).clip(shape).background(if (shown) Color.White else color), contentAlignment = Alignment.Center) {
        if (!shown) Text(initial, color = ink, fontWeight = FontWeight.Medium, fontSize = (size.value * 0.42f).sp)
        if (logo != null) coil3.compose.AsyncImage(
            model = logo, contentDescription = null,
            modifier = Modifier.fillMaxSize().padding(size * 0.16f),
            onSuccess = { s -> shown = s.result.image.width >= 32 },
            onError = { shown = false },
        )
    }
}

/** Whether avatars may show photos from the phone's contacts (Settings → Contact photos). */
val LocalContactPhotos = androidx.compose.runtime.staticCompositionLocalOf { true }

/** Photos of people from the phone's contacts, looked up by email address and kept for the session. */
object ContactPhotos {
    private val cache = java.util.concurrent.ConcurrentHashMap<String, String>() // "" means none
    val version = kotlinx.coroutines.flow.MutableStateFlow(0)

    fun allowed(c: android.content.Context) =
        androidx.core.content.ContextCompat.checkSelfPermission(c, android.Manifest.permission.READ_CONTACTS) == android.content.pm.PackageManager.PERMISSION_GRANTED

    /** Forget lookups (after permission is granted). */
    fun reset() { cache.clear(); version.value++ }

    fun lookup(c: android.content.Context, address: String): android.net.Uri? {
        val key = address.lowercase().trim()
        cache[key]?.let { return it.takeIf { u -> u.isNotEmpty() }?.let(android.net.Uri::parse) }
        if (!allowed(c)) return null
        val uri = runCatching {
            val q = android.net.Uri.withAppendedPath(android.provider.ContactsContract.CommonDataKinds.Email.CONTENT_LOOKUP_URI, android.net.Uri.encode(key))
            c.contentResolver.query(q, arrayOf(android.provider.ContactsContract.Contacts.PHOTO_THUMBNAIL_URI), null, null, null)?.use { cur ->
                if (cur.moveToFirst()) cur.getString(0) else null
            }
        }.getOrNull()
        cache[key] = uri.orEmpty()
        return uri?.let(android.net.Uri::parse)
    }

    @Composable
    fun rememberPhoto(address: String?): android.net.Uri? {
        if (address.isNullOrBlank() || '@' !in address) return null
        val ctx = androidx.compose.ui.platform.LocalContext.current.applicationContext
        val v by version.collectAsState()
        val p by androidx.compose.runtime.produceState<android.net.Uri?>(cache[address.lowercase().trim()]?.takeIf { it.isNotEmpty() }?.let(android.net.Uri::parse), address, v) {
            value = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { lookup(ctx, address) }
        }
        return p
    }
}

/** Whether avatars may show company logos (Settings → Sender logos). */
val LocalSenderLogos = androidx.compose.runtime.staticCompositionLocalOf { true }

/** A business's logo for an email address: its site's icon. People's mail services keep initials. */
object SenderLogo {
    private val personal = setOf(
        "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com",
        "aol.com", "proton.me", "protonmail.com", "pm.me", "mail.com", "zoho.com", "fastmail.com", "hey.com", "comcast.net",
        "att.net", "sbcglobal.net", "verizon.net", "charter.net", "cox.net", "bellsouth.net", "earthlink.net", "williamsfyi.com",
        "tutanota.com", "tuta.io", "duck.com", "privaterelay.appleid.com", "users.noreply.github.com",
    )
    private val personalPrefixes = listOf("yahoo.", "ymail.", "gmx.", "yandex.", "web.de", "hotmail.", "outlook.", "live.")

    fun domain(address: String?): String? {
        val host = address?.substringAfterLast('@', "")?.lowercase()?.trim()?.takeIf { it.contains('.') } ?: return null
        if (host in personal || personalPrefixes.any { host.startsWith(it) }) return null
        val parts = host.split('.')
        val base = if (parts.size >= 3 && parts.last().length == 2 && parts[parts.size - 2] in setOf("co", "com", "org", "net", "ac", "gov")) parts.takeLast(3) else parts.takeLast(2)
        return base.joinToString(".").takeIf { it !in personal }
    }

    fun url(address: String?): String? = domain(address)?.let { "https://www.google.com/s2/favicons?domain=$it&sz=128" }
}

private val timeFormat = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
private val dayFormat get() = DateTimeFormatter.ofPattern("d MMM", Locale.getDefault())
private val fullFormat = DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT)

/** Gmail-style list dates: the time today, the day this year, the full date before that. */
fun shortDate(instant: Instant?): String {
    if (instant == null) return ""
    val zone = ZoneId.systemDefault()
    val then = instant.atZone(zone)
    val today = LocalDate.now(zone)
    return when {
        then.toLocalDate() == today -> timeFormat.format(then)
        then.year == today.year -> dayFormat.format(then)
        else -> fullFormat.format(then)
    }
}

fun longDate(instant: Instant?): String {
    if (instant == null) return ""
    return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .format(instant.atZone(ZoneId.systemDefault()))
}

fun roleIcon(role: Role?): ImageVector = when (role) {
    Role.INBOX -> Icons.Outlined.Inbox
    Role.ARCHIVE -> Icons.Outlined.Archive
    Role.DRAFTS -> Icons.Outlined.Drafts
    Role.SENT -> Icons.AutoMirrored.Outlined.Send
    Role.TRASH -> Icons.Outlined.Delete
    Role.JUNK -> Icons.Outlined.Report
    Role.IMPORTANT -> Icons.Outlined.LabelImportant
    Role.FLAGGED -> Icons.Outlined.StarOutline
    Role.ALL -> Icons.Outlined.AllInbox
    Role.SUBSCRIBED -> Icons.Outlined.Schedule
    null -> Icons.AutoMirrored.Outlined.Label
    else -> Icons.Outlined.Folder
}

fun roleName(role: Role?, name: String?): String = when (role) {
    Role.INBOX -> "Inbox"
    Role.ARCHIVE -> "Archive"
    Role.DRAFTS -> "Drafts"
    Role.SENT -> "Sent"
    Role.TRASH -> "Trash"
    Role.JUNK -> "Spam"
    Role.IMPORTANT -> "Important"
    Role.FLAGGED -> "Starred"
    Role.ALL -> "All mail"
    else -> name ?: ""
}

@Composable
fun EmptyState(icon: ImageVector, title: String, body: String? = null, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(icon, null, Modifier.size(72.dp), tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.6f))
            Spacer(Modifier.height(16.dp))
            Text(title, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            if (body != null) {
                Spacer(Modifier.height(8.dp))
                Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
        }
    }
}
