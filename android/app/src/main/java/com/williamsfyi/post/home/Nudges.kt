package com.williamsfyi.post.home

import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material3.FilledTonalButton
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.background
import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import rs.ltt.android.entity.EmailAddressType
import rs.ltt.android.entity.ThreadOverviewItem

/**
 * Nudges (Gmail, Sterna): conversations from people that have waited 3 to 14 days for your reply. Read, not answered
 * (no $answered), the last message from someone else, and not from an automated sender. Dismissed ones stay hidden.
 */
object Nudges {
    private val AUTOMATED = Regex("""(no-?reply|do-?not-?reply|notification|newsletter|mailer|bounce|alerts?@|updates?@|info@|news@|marketing|support@|billing@|orders?@|service@|team@|hello@)""", RegexOption.IGNORE_CASE)

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences("post_nudges", Context.MODE_PRIVATE)
    fun dismissed(c: Context): Set<String> = prefs(c).getStringSet("dismissed", emptySet()).orEmpty()
    fun dismiss(c: Context, threadId: String) {
        prefs(c).edit().putStringSet("dismissed", (dismissed(c) + threadId).toList().takeLast(500).toSet()).apply()
    }

    data class Nudge(val item: ThreadOverviewItem, val who: String, val address: String, val days: Long)

    /**
     * People, not companies: the sender writes from a personal mail service, or you've written in this conversation
     * before. Company mail (alerts, orders, notifications) never waits for a reply.
     */
    fun pick(items: List<ThreadOverviewItem>, me: Set<String>, hidden: Set<String>): List<Nudge> {
        val now = Instant.now()
        return items.mapNotNull { t ->
            if (t.threadId in hidden || t.anyHasKeyword("\$answered") || !t.everyHasSeenKeyword()) return@mapNotNull null
            val emails = t.emails.orEmpty().filterNotNull()
            val last = emails.maxByOrNull { it.receivedAt ?: Instant.EPOCH } ?: return@mapNotNull null
            if (last.keywords.orEmpty().contains("\$draft")) return@mapNotNull null
            val from = last.emailAddresses.orEmpty().firstOrNull { it.type == EmailAddressType.FROM } ?: return@mapNotNull null
            val addr = from.email?.lowercase() ?: return@mapNotNull null
            if (addr in me || AUTOMATED.containsMatchIn(addr)) return@mapNotNull null
            val iWrote = emails.any { e -> e.emailAddresses.orEmpty().any { it.type == EmailAddressType.FROM && it.email?.lowercase() in me } }
            val person = com.williamsfyi.post.ui.SenderLogo.domain(addr) == null
            if (!iWrote && !person) return@mapNotNull null
            val days = Duration.between(last.receivedAt ?: return@mapNotNull null, now).toDays()
            if (days !in 3..14) return@mapNotNull null
            Nudge(t, from.name?.ifBlank { null } ?: addr, addr, days)
        }.take(3)
    }
}

@Composable
fun NudgesCard(items: List<ThreadOverviewItem>, me: Set<String>, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    var hidden by remember { mutableStateOf(Nudges.dismissed(ctx)) }
    val nudges = remember(items, me, hidden) { Nudges.pick(items, me, hidden) }
    androidx.compose.animation.AnimatedVisibility(nudges.isNotEmpty(), enter = androidx.compose.animation.expandVertically() + androidx.compose.animation.fadeIn()) {
        val cs = MaterialTheme.colorScheme
        Surface(
            shape = RoundedCornerShape(28.dp), color = Color.Transparent,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            Column(
                Modifier
                    .background(androidx.compose.ui.graphics.Brush.linearGradient(listOf(cs.tertiaryContainer, cs.primaryContainer.copy(alpha = 0.85f))))
                    .padding(vertical = 14.dp),
            ) {
                Row(Modifier.padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(34.dp).clip(CircleShape).background(cs.tertiary), contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Outlined.Reply, null, Modifier.size(18.dp), tint = cs.onTertiary)
                    }
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text("Waiting for your reply", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = cs.onTertiaryContainer)
                        Text(if (nudges.size == 1) "1 person hasn't heard back" else "${nudges.size} people haven't heard back",
                            style = MaterialTheme.typography.bodySmall, color = cs.onTertiaryContainer.copy(alpha = 0.75f))
                    }
                }
                Spacer(Modifier.height(10.dp))
                nudges.forEachIndexed { i, n ->
                    Surface(
                        onClick = { onOpen(n.item.threadId) }, shape = RoundedCornerShape(20.dp),
                        color = cs.surface.copy(alpha = 0.72f),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 3.dp),
                    ) {
                        Row(Modifier.padding(start = 12.dp, top = 10.dp, bottom = 10.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            com.williamsfyi.post.ui.Avatar(n.who, n.address, size = 40.dp)
                            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(n.who, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                    Spacer(Modifier.width(8.dp))
                                    Surface(shape = RoundedCornerShape(50), color = if (n.days >= 7) cs.errorContainer else cs.secondaryContainer) {
                                        Text("${n.days}d", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
                                            color = if (n.days >= 7) cs.onErrorContainer else cs.onSecondaryContainer,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
                                    }
                                }
                                Text(n.item.subject?.subject?.ifBlank { null } ?: "(no subject)", style = MaterialTheme.typography.bodyMedium,
                                    color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            FilledTonalButton(onClick = { onOpen(n.item.threadId) }, contentPadding = PaddingValues(horizontal = 14.dp), modifier = Modifier.padding(start = 8.dp).height(36.dp)) {
                                Text("Reply", style = MaterialTheme.typography.labelLarge)
                            }
                            IconButton(onClick = { Nudges.dismiss(ctx, n.item.threadId); hidden = Nudges.dismissed(ctx) }) {
                                Icon(Icons.Outlined.Close, "Not now", tint = cs.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}
