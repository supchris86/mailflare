package com.williamsfyi.post.home

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Forward
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.MarkEmailUnread
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.williamsfyi.post.data.SwipeAction
import com.williamsfyi.post.ui.Avatar
import com.williamsfyi.post.ui.shortDate
import rs.ltt.android.entity.From
import rs.ltt.android.entity.ThreadOverviewItem

/** The senders: "Ana, me, Ben", first names when there are several. */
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

private fun ThreadOverviewItem.latestKeywords(): Set<String> =
    emails?.maxByOrNull { it.receivedAt ?: java.time.Instant.EPOCH }?.keywords ?: emptySet()

private fun ThreadOverviewItem.hasAttachment(): Boolean = emails?.any { it.hasAttachment == true } == true

private fun swipeVisual(action: SwipeAction, unread: Boolean): Pair<ImageVector, String>? = when (action) {
    SwipeAction.ARCHIVE -> Icons.Outlined.Archive to "Archive"
    SwipeAction.DELETE -> Icons.Outlined.Delete to "Delete"
    SwipeAction.READ_UNREAD -> if (unread) Icons.Outlined.MarkEmailRead to "Mark read" else Icons.Outlined.MarkEmailUnread to "Mark unread"
    SwipeAction.STAR -> Icons.Outlined.StarOutline to "Star"
    SwipeAction.NONE -> null
}

/** The red of a starred message (Sterna's coral-red). */
private val StarRed = Color(0xFFE0442B)

/**
 * One conversation in the list, in Sterna's dense full-width style: unread rows tinted and bold,
 * a reply or forward arrow before the subject when the latest message was answered or forwarded,
 * a paper clip when there are attachments, and a star on the right.
 */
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
    labels: List<String> = emptyList(),
    hidden: Boolean = false,
) {
    val unread = !item.everyHasSeenKeyword()
    val context = androidx.compose.ui.platform.LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    val haptics = androidx.compose.runtime.remember(view) { SwipeHaptics(context, view) }
    val removes = { a: SwipeAction -> a == SwipeAction.ARCHIVE || a == SwipeAction.DELETE }
    // Archive/Delete run only once the row has slid all the way off; Star/Read act on release and spring back.
    val acted = androidx.compose.runtime.remember { java.util.concurrent.atomic.AtomicBoolean(false) }
    var rowWidth by androidx.compose.runtime.remember { androidx.compose.runtime.mutableFloatStateOf(1f) }
    val state = rememberSwipeToDismissBoxState(
        confirmValueChange = { value ->
            val action = when (value) {
                SwipeToDismissBoxValue.StartToEnd -> swipeStart
                SwipeToDismissBoxValue.EndToStart -> swipeEnd
                SwipeToDismissBoxValue.Settled -> null
            }
            when {
                action == null -> true
                removes(action) -> true
                else -> { haptics.done(); onSwipe(action); false }
            }
        },
        // Pull most of the way across before letting go acts.
        positionalThreshold = { total -> total * 0.6f },
    )
    androidx.compose.runtime.LaunchedEffect(state) {
        androidx.compose.runtime.snapshotFlow { state.currentValue }.collect { v ->
            val action = when (v) {
                SwipeToDismissBoxValue.StartToEnd -> swipeStart
                SwipeToDismissBoxValue.EndToStart -> swipeEnd
                SwipeToDismissBoxValue.Settled -> null
            }
            if (action != null && removes(action) && acted.compareAndSet(false, true)) { haptics.done(); onSwipe(action) }
        }
    }
    // Undo brings the row back: slide it home and allow swiping again.
    androidx.compose.runtime.LaunchedEffect(hidden) {
        if (!hidden && state.currentValue != SwipeToDismissBoxValue.Settled) { state.reset(); acted.set(false) }
    }
    // How far across the row is (0..1), for the visuals.
    val fraction by androidx.compose.runtime.remember {
        androidx.compose.runtime.derivedStateOf { (kotlin.math.abs(runCatching { state.requireOffset() }.getOrDefault(0f)) / rowWidth).coerceIn(0f, 1f) }
    }
    // A tick as the swipe starts, a heavy click once letting go would act, a light one if pulled back.
    androidx.compose.runtime.LaunchedEffect(state) {
        var moving = false
        var armed = false
        androidx.compose.runtime.snapshotFlow { state.dismissDirection to state.targetValue }.collect { (dir, target) ->
            val nowMoving = dir != SwipeToDismissBoxValue.Settled
            val nowArmed = nowMoving && target != SwipeToDismissBoxValue.Settled
            if (nowMoving && !moving) haptics.start()
            if (nowArmed && !armed) haptics.armed()
            if (!nowArmed && armed && nowMoving) haptics.disarmed()
            moving = nowMoving; armed = nowArmed
        }
    }
    androidx.compose.animation.AnimatedVisibility(
        visible = !hidden,
        enter = androidx.compose.animation.expandVertically(),
        exit = androidx.compose.animation.shrinkVertically() + androidx.compose.animation.fadeOut(),
    ) {
    Column {
        SwipeToDismissBox(
            state = state,
            enableDismissFromStartToEnd = !selectionMode && swipeStart != SwipeAction.NONE,
            enableDismissFromEndToStart = !selectionMode && swipeEnd != SwipeAction.NONE,
            modifier = Modifier.onSizeChanged { rowWidth = it.width.toFloat().coerceAtLeast(1f) },
            backgroundContent = {
                val dir = state.dismissDirection
                val action = if (dir == SwipeToDismissBoxValue.StartToEnd) swipeStart else swipeEnd
                val visual = swipeVisual(action, unread)
                val armed = dir != SwipeToDismissBoxValue.Settled && state.targetValue != SwipeToDismissBoxValue.Settled
                val scheme = MaterialTheme.colorScheme
                val strong = when (action) {
                    SwipeAction.DELETE -> scheme.error
                    SwipeAction.STAR -> StarRed
                    else -> scheme.tertiary
                }
                val onStrong = when (action) {
                    SwipeAction.DELETE -> scheme.onError
                    SwipeAction.STAR -> Color.White
                    else -> scheme.onTertiary
                }
                val soft = when (action) {
                    SwipeAction.DELETE -> scheme.errorContainer
                    else -> scheme.tertiaryContainer
                }
                // A circle of the strong colour bursts out from the icon when it arms, and shrinks back if pulled back.
                val reveal by animateFloatAsState(if (armed) 1f else 0f,
                    androidx.compose.animation.core.spring(dampingRatio = 0.8f, stiffness = androidx.compose.animation.core.Spring.StiffnessMediumLow), label = "reveal")
                val iconScale by animateFloatAsState(if (armed) 1.35f else 0.7f + 0.3f * (fraction / 0.6f).coerceIn(0f, 1f),
                    androidx.compose.animation.core.spring(dampingRatio = 0.35f, stiffness = androidx.compose.animation.core.Spring.StiffnessMedium), label = "icon")
                val wobble = androidx.compose.runtime.remember { androidx.compose.animation.core.Animatable(0f) }
                androidx.compose.runtime.LaunchedEffect(armed) {
                    if (armed) {
                        wobble.animateTo(0f, androidx.compose.animation.core.keyframes {
                            durationMillis = 420
                            -18f at 70; 16f at 160; -10f at 250; 6f at 330; 0f at 420
                        })
                    }
                }
                val start = dir == SwipeToDismissBoxValue.StartToEnd
                val tint by animateColorAsState(if (armed) onStrong else scheme.onSurfaceVariant, label = "tint")
                Box(
                    Modifier.fillMaxSize()
                        .background(if (dir == SwipeToDismissBoxValue.Settled) Color.Transparent else androidx.compose.ui.graphics.lerp(scheme.surfaceContainerHighest, soft, (fraction / 0.6f).coerceIn(0f, 1f)))
                        .drawBehind {
                            if (reveal > 0f) {
                                val cx = if (start) 48.dp.toPx() else size.width - 48.dp.toPx()
                                val maxR = kotlin.math.hypot(size.width, size.height)
                                drawCircle(strong, radius = maxR * reveal, center = androidx.compose.ui.geometry.Offset(cx, size.height / 2))
                            }
                        }
                        .padding(horizontal = 28.dp),
                    contentAlignment = if (start) Alignment.CenterStart else Alignment.CenterEnd,
                ) {
                    if (visual != null && dir != SwipeToDismissBoxValue.Settled) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            val label = @Composable {
                                androidx.compose.animation.AnimatedVisibility(
                                    visible = armed,
                                    enter = androidx.compose.animation.fadeIn() + androidx.compose.animation.slideInHorizontally { if (start) -it / 2 else it / 2 },
                                    exit = androidx.compose.animation.fadeOut(),
                                ) {
                                    Text(visual.second, color = tint, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 12.dp))
                                }
                            }
                            if (!start) label()
                            Icon(visual.first, visual.second, tint = tint, modifier = Modifier.scale(iconScale).rotate(wobble.value))
                            if (start) label()
                        }
                    }
                }
            },
        ) {
            val scheme = MaterialTheme.colorScheme
            val container by animateColorAsState(
                when {
                    selected -> scheme.secondaryContainer
                    unread -> scheme.surfaceContainerHigh
                    else -> scheme.surface
                }, label = "row",
            )
            val corner = (fraction * 120f).coerceAtMost(24f).dp
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(androidx.compose.foundation.shape.RoundedCornerShape(corner))
                    .background(container)
                    .combinedClickable(onClick = { if (selectionMode) onToggleSelect() else onOpen() }, onLongClick = onToggleSelect)
                    .padding(start = 16.dp, end = 4.dp, top = 9.dp, bottom = 9.dp)
                    .semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val from = item.from
                val name = (from as? From.Named)?.name
                val email = (from as? From.Named)?.email
                Box(
                    Modifier.size(40.dp).clip(CircleShape).combinedClickable(onClick = onToggleSelect)
                        .semantics { contentDescription = if (selected) "Selected" else "Select" },
                ) {
                    if (selected) {
                        Box(Modifier.fillMaxSize().background(scheme.primary), contentAlignment = Alignment.Center) {
                            Icon(Icons.Filled.Check, null, tint = scheme.onPrimary)
                        }
                    } else Avatar(name, email)
                }
                Spacer(Modifier.width(14.dp))
                val weight = if (unread) FontWeight.Bold else FontWeight.Normal
                val muted = scheme.onSurfaceVariant
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val count = item.count ?: 1
                        Text(
                            senders(item) + if (count > 1) "  $count" else "",
                            fontSize = 16.sp, lineHeight = 21.sp, fontWeight = weight, color = scheme.onSurface,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(shortDate(item.effectiveDate), fontSize = 13.sp, fontWeight = weight, color = if (unread) scheme.onSurface else muted)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val kw = item.latestKeywords()
                        when {
                            "\$answered" in kw -> Icon(Icons.AutoMirrored.Filled.Reply, "Replied", Modifier.size(16.dp).padding(end = 3.dp), tint = muted)
                            "\$forwarded" in kw -> Icon(Icons.AutoMirrored.Filled.Forward, "Forwarded", Modifier.size(16.dp).padding(end = 3.dp), tint = muted)
                        }
                        Text(
                            item.subject?.subject?.ifBlank { null } ?: "(no subject)",
                            fontSize = 15.sp, lineHeight = 20.sp, fontWeight = weight, color = scheme.onSurface,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        // Labels, like Gmail: up to two, then "+n".
                        labels.take(2).forEach { LabelTag(it); Spacer(Modifier.width(4.dp)) }
                        if (labels.size > 2) { LabelTag("+${labels.size - 2}"); Spacer(Modifier.width(4.dp)) }
                        val preview = item.preview
                        if (preview.isEncrypted) Icon(Icons.Outlined.Lock, "Encrypted", Modifier.size(14.dp).padding(end = 2.dp), tint = muted)
                        Text(
                            if (preview.isEncrypted) "Encrypted message" else com.williamsfyi.post.ui.PreviewText.clean(preview.preview),
                            fontSize = 14.sp, lineHeight = 19.sp, color = muted,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                        )
                    }
                }
                if (item.hasAttachment()) {
                    Icon(Icons.Outlined.AttachFile, "Has attachments", Modifier.padding(start = 6.dp).size(20.dp).rotate(45f), tint = muted)
                }
                val starred = item.showAsFlagged()
                IconButton(onClick = onToggleStar) {
                    Icon(
                        if (starred) Icons.Filled.Star else Icons.Outlined.StarOutline,
                        if (starred) "Starred" else "Not starred",
                        tint = if (starred) StarRed else muted,
                    )
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
    }
    }
}
