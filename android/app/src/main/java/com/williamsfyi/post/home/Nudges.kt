package com.williamsfyi.post.home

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
import androidx.compose.material.icons.outlined.Reply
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
    private val AUTOMATED = Regex("""(no-?reply|do-?not-?reply|notification|newsletter|mailer|bounce|updates?@|info@|news@|marketing|support@)""", RegexOption.IGNORE_CASE)

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences("post_nudges", Context.MODE_PRIVATE)
    fun dismissed(c: Context): Set<String> = prefs(c).getStringSet("dismissed", emptySet()).orEmpty()
    fun dismiss(c: Context, threadId: String) {
        prefs(c).edit().putStringSet("dismissed", (dismissed(c) + threadId).toList().takeLast(500).toSet()).apply()
    }

    data class Nudge(val item: ThreadOverviewItem, val who: String, val days: Long)

    fun pick(items: List<ThreadOverviewItem>, me: Set<String>, hidden: Set<String>): List<Nudge> {
        val now = Instant.now()
        return items.mapNotNull { t ->
            if (t.threadId in hidden || t.anyHasKeyword("\$answered") || !t.everyHasSeenKeyword()) return@mapNotNull null
            val last = t.emails.orEmpty().filterNotNull().maxByOrNull { it.receivedAt ?: Instant.EPOCH } ?: return@mapNotNull null
            if (last.keywords.orEmpty().contains("\$draft")) return@mapNotNull null
            val from = last.emailAddresses.orEmpty().firstOrNull { it.type == EmailAddressType.FROM } ?: return@mapNotNull null
            val addr = from.email?.lowercase() ?: return@mapNotNull null
            if (addr in me || AUTOMATED.containsMatchIn(addr)) return@mapNotNull null
            val days = Duration.between(last.receivedAt ?: return@mapNotNull null, now).toDays()
            if (days !in 3..14) return@mapNotNull null
            Nudge(t, from.name?.ifBlank { null } ?: addr, days)
        }.take(3)
    }
}

@Composable
fun NudgesCard(items: List<ThreadOverviewItem>, me: Set<String>, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    var hidden by remember { mutableStateOf(Nudges.dismissed(ctx)) }
    val nudges = remember(items, me, hidden) { Nudges.pick(items, me, hidden) }
    if (nudges.isEmpty()) return
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(20.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        Column(Modifier.padding(vertical = 8.dp)) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Reply, null, Modifier.size(18.dp))
                Text("Waiting for your reply", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(start = 8.dp))
            }
            nudges.forEach { n ->
                Row(Modifier.fillMaxWidth().clickable { onOpen(n.item.threadId) }.padding(start = 16.dp, end = 4.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(n.who, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${n.item.subject?.subject?.ifBlank { null } ?: "(no subject)"} · received ${n.days} days ago",
                            style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = { Nudges.dismiss(ctx, n.item.threadId); hidden = Nudges.dismissed(ctx) }) { Icon(Icons.Outlined.Close, "Dismiss") }
                }
            }
        }
    }
}
