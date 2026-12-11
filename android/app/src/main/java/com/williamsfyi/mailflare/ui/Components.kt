package com.williamsfyi.mailflare.ui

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

private val avatarColors = listOf(
    Color(0xFFE8710A), Color(0xFF1A73E8), Color(0xFF188038), Color(0xFFA142F4), Color(0xFFD93025),
    Color(0xFF12B5CB), Color(0xFFE52592), Color(0xFF9334E6), Color(0xFF5F6368), Color(0xFFF9AB00),
)

/** A coloured initial, the colour fixed per address (like Gmail). */
@Composable
fun Avatar(name: String?, key: String?, size: Dp = 40.dp, shape: Shape = CircleShape, modifier: Modifier = Modifier) {
    val label = (name?.trim()?.takeIf { it.isNotEmpty() } ?: key ?: "?")
    val initial = label.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?"
    val color = avatarColors[Math.floorMod((key ?: label).lowercase().hashCode(), avatarColors.size)]
    Box(modifier.size(size).clip(shape).background(color), contentAlignment = Alignment.Center) {
        Text(initial, color = Color.White, fontWeight = FontWeight.Medium, fontSize = (size.value * 0.45f).sp)
    }
}

private val timeFormat = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
private val dayFormat get() = DateTimeFormatter.ofPattern("MMM d", Locale.getDefault())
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
