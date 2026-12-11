package com.williamsfyi.mailflare.home

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.MarkEmailUnread
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.williamsfyi.mailflare.data.SwipeAction
import com.williamsfyi.mailflare.ui.Avatar
import com.williamsfyi.mailflare.ui.shortDate
import rs.ltt.android.entity.From
import rs.ltt.android.entity.ThreadOverviewItem

/** The senders as Gmail shows them: "Ana, me, Ben (3)", first names when there are several. */
fun senders(item: ThreadOverviewItem): String {
    val values = item.fromValues ?: emptyArray()
    val names = values.mapNotNull { f ->
        when (f) {
            is From.Named -> f.name?.takeIf { it.isNotBlank() }?.let { if (values.size > 1) it.substringBefore(' ') else it } ?: f.email
            is From.Draft -> "Draft"
            else -> null
        }
    }.distinct()
    return names.joinToString(", ").ifEmpty { "(no sender)" }
}

private fun swipeVisual(action: SwipeAction, unread: Boolean): Pair<ImageVector, String>? = when (action) {
    SwipeAction.ARCHIVE -> Icons.Outlined.Archive to "Archive"
    SwipeAction.DELETE -> Icons.Outlined.Delete to "Delete"
    SwipeAction.READ_UNREAD -> if (unread) Icons.Outlined.MarkEmailRead to "Mark read" else Icons.Outlined.MarkEmailUnread to "Mark unread"
    SwipeAction.STAR -> Icons.Outlined.StarOutline to "Star"
    SwipeAction.NONE -> null
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ThreadRow(
    item: ThreadOverviewItem,
    selected: Boolean,
    selectionMode: Boolean,
    swipeStart: SwipeAction,
    swipeEnd: SwipeAction,
    onOpen: () -> Unit,
    onToggleSelect: () -> Unit,
    onToggleStar: () -> Unit,
    onSwipe: (SwipeAction) -> Unit,
) {
    val unread = !item.everyHasSeenKeyword()
    val state = rememberSwipeToDismissBoxState(
        confirmValueChange = { value ->
            when (value) {
                SwipeToDismissBoxValue.StartToEnd -> { onSwipe(swipeStart); swipeStart == SwipeAction.ARCHIVE || swipeStart == SwipeAction.DELETE }
                SwipeToDismissBoxValue.EndToStart -> { onSwipe(swipeEnd); swipeEnd == SwipeAction.ARCHIVE || swipeEnd == SwipeAction.DELETE }
                SwipeToDismissBoxValue.Settled -> true
            }
        },
    )
    SwipeToDismissBox(
        state = state,
        enableDismissFromStartToEnd = !selectionMode && swipeStart != SwipeAction.NONE,
        enableDismissFromEndToStart = !selectionMode && swipeEnd != SwipeAction.NONE,
        backgroundContent = {
            val dir = state.dismissDirection
            val action = if (dir == SwipeToDismissBoxValue.StartToEnd) swipeStart else swipeEnd
            val visual = swipeVisual(action, unread)
            val bg by animateColorAsState(
                when {
                    dir == SwipeToDismissBoxValue.Settled -> Color.Transparent
                    action == SwipeAction.DELETE -> MaterialTheme.colorScheme.errorContainer
                    else -> MaterialTheme.colorScheme.tertiaryContainer
                }, label = "swipe",
            )
            val scale by animateFloatAsState(if (state.targetValue == SwipeToDismissBoxValue.Settled) 0.8f else 1.15f, label = "icon")
            Box(
                Modifier.fillMaxSize().padding(horizontal = 8.dp, vertical = 2.dp).clip(RoundedCornerShape(24.dp)).background(bg).padding(horizontal = 24.dp),
                contentAlignment = if (dir == SwipeToDismissBoxValue.StartToEnd) Alignment.CenterStart else Alignment.CenterEnd,
            ) {
                if (visual != null && dir != SwipeToDismissBoxValue.Settled) Icon(visual.first, visual.second, Modifier.scale(scale))
            }
        },
    ) {
        val container by animateColorAsState(
            if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface, label = "sel",
        )
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 2.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(container)
                .combinedClickable(onClick = { if (selectionMode) onToggleSelect() else onOpen() }, onLongClick = onToggleSelect)
                .padding(start = 12.dp, end = 4.dp, top = 12.dp, bottom = 12.dp)
                .semantics(mergeDescendants = true) {},
            verticalAlignment = Alignment.Top,
        ) {
            val from = item.from
            val name = (from as? From.Named)?.name
            val email = (from as? From.Named)?.email
            Box(
                Modifier.size(40.dp).clip(CircleShape).combinedClickable(onClick = onToggleSelect)
                    .semantics { contentDescription = if (selected) "Selected" else "Select" },
            ) {
                if (selected) {
                    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primary), contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Check, null, tint = MaterialTheme.colorScheme.onPrimary)
                    }
                } else Avatar(name, email)
            }
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val count = item.count ?: 1
                    Text(
                        senders(item) + if (count > 1) "  $count" else "",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                    )
                    Text(
                        shortDate(item.effectiveDate),
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Normal,
                        color = if (unread) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text(
                    item.subject?.subject?.ifBlank { null } ?: "(no subject)",
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val preview = item.preview
                    if (preview.isEncrypted) Icon(Icons.Outlined.Lock, "Encrypted", Modifier.size(14.dp).padding(end = 2.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(
                        if (preview.isEncrypted) "Encrypted message" else preview.preview.orEmpty().replace(Regex("\\s+"), " "),
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                    )
                }
            }
            val starred = item.showAsFlagged()
            IconButton(onClick = onToggleStar, modifier = Modifier.padding(top = 8.dp)) {
                Icon(
                    if (starred) Icons.Filled.Star else Icons.Outlined.StarOutline,
                    if (starred) "Starred" else "Not starred",
                    tint = if (starred) Color(0xFFF4B400) else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
