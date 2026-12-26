package com.williamsfyi.post.widget

import android.app.Application
import android.content.Context
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.home.senders
import com.williamsfyi.post.ui.shortDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import rs.ltt.android.LttrsApplication
import rs.ltt.android.R
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.StandardQueries

private fun account(context: Context): Long? =
    runCatching { LttrsApplication.get(context.applicationContext as Application).mostRecentlySelectedAccountId }.getOrNull()

private suspend fun locked(context: Context) = runCatching { AppPrefs(context).current().appLock }.getOrDefault(false)

/** Unread counts: Inbox big, then the other folders and labels with unread mail. */
class UnreadWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    private data class Counts(val locked: Boolean, val inbox: Int, val others: List<Pair<String, Int>>)

    private suspend fun load(context: Context): Counts {
        val a = account(context) ?: return Counts(false, 0, emptyList())
        return runCatching {
            val boxes = LttrsDatabase.getInstance(context, a).mailboxDao().getMailboxesNow()
            val inbox = boxes.firstOrNull { it.role == Role.INBOX }?.unreadThreads ?: 0
            val skip = setOf(Role.INBOX, Role.SENT, Role.DRAFTS, Role.TRASH, Role.JUNK, Role.ARCHIVE, Role.ALL)
            val others = boxes.filter { it.role !in skip && (it.unreadThreads ?: 0) > 0 }
                .sortedByDescending { it.unreadThreads ?: 0 }
                .map { (it.name ?: "Folder") to (it.unreadThreads ?: 0) }
            Counts(locked(context), inbox, others)
        }.getOrDefault(Counts(false, 0, emptyList()))
    }

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        PostWidgets.watch(context)
        val first = withContext(Dispatchers.IO) { load(context) }
        provideContent {
            val version by PostWidgets.version.collectAsState()
            val c by produceState(first, version) { value = withContext(Dispatchers.IO) { load(context) } }
            GlanceTheme(colors) {
                val size = LocalSize.current
                Column(
                    GlanceModifier.fillMaxSize().cornerRadius(24.dp).background(GlanceTheme.colors.primaryContainer).padding(12.dp)
                        .clickable(actionStartActivity(PostWidgets.open(context))),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Image(ImageProvider(if (c.locked) R.drawable.post_widget_lock else R.drawable.ic_mf_logo), null,
                            colorFilter = ColorFilter.tint(GlanceTheme.colors.onPrimaryContainer), modifier = GlanceModifier.size(22.dp))
                        Spacer(GlanceModifier.width(8.dp))
                        Text(if (c.inbox > 999) "999+" else c.inbox.toString(),
                            style = TextStyle(color = GlanceTheme.colors.onPrimaryContainer, fontSize = 28.sp, fontWeight = FontWeight.Bold))
                    }
                    Text("unread in Inbox", maxLines = 1,
                        style = TextStyle(color = GlanceTheme.colors.onPrimaryContainer, fontSize = 12.sp))
                    if (size.height >= 110.dp) {
                        c.others.take(((size.height.value - 70) / 20).toInt().coerceIn(0, 6)).forEach { (name, n) ->
                            Row(GlanceModifier.fillMaxWidth().padding(top = 2.dp)) {
                                Text(name, maxLines = 1, modifier = GlanceModifier.defaultWeight(),
                                    style = TextStyle(color = GlanceTheme.colors.onPrimaryContainer, fontSize = 13.sp))
                                Text(n.toString(), style = TextStyle(color = GlanceTheme.colors.onPrimaryContainer, fontSize = 13.sp, fontWeight = FontWeight.Bold))
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The newest unread conversations (a list as tall as the widget), like Sterna's; the header opens the Unread view. */
class NewestWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    private data class Row(val threadId: String, val from: String, val subject: String, val date: String)
    private data class Newest(val locked: Boolean, val account: Long?, val rows: List<Row>, val total: Int)

    private suspend fun load(context: Context): Newest {
        val a = account(context) ?: return Newest(false, null, emptyList(), 0)
        return runCatching {
            val db = LttrsDatabase.getInstance(context, a)
            val boxes = db.mailboxDao().getMailboxesNow()
            val total = boxes.filter { it.role != Role.TRASH && it.role != Role.JUNK }.sumOf { it.unreadThreads ?: 0 }
            // With app lock on, only the count shows (like Sterna): no senders or subjects on the home screen.
            if (locked(context)) return@runCatching Newest(true, a, emptyList(), total)
            val trashAndJunk = boxes.filter { it.role == Role.TRASH || it.role == Role.JUNK }.mapNotNull { it.id }.toTypedArray()
            val unreadQuery = rs.ltt.jmap.common.entity.query.EmailQuery.of(
                rs.ltt.jmap.common.entity.filter.EmailFilterCondition.builder().notKeyword("\$seen").apply { if (trashAndJunk.isNotEmpty()) inMailboxOtherThan(trashAndJunk) }.build(),
                StandardQueries.SORT_DEFAULT, true,
            )
            val inbox = boxes.firstOrNull { it.role == Role.INBOX }
            // The Unread view's list when Post has fetched it, else the inbox's unread.
            val fromUnread = db.queryDao().getThreadOverviewItemsNow(unreadQuery.asHash(), 12)
            val items = fromUnread.ifEmpty {
                if (inbox == null) emptyList() else db.queryDao().getThreadOverviewItemsNow(StandardQueries.mailbox(inbox).asHash(), 60).filter { !it.everyHasSeenKeyword() }
            }.filter { !it.everyHasSeenKeyword() }.take(12)
            Newest(false, a, items.map { t -> Row(t.threadId, senders(t), t.subject?.subject?.ifBlank { null } ?: "(no subject)", shortDate(t.effectiveDate)) }, total)
        }.getOrDefault(Newest(false, a, emptyList(), 0))
    }

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        PostWidgets.watch(context)
        val first = withContext(Dispatchers.IO) { load(context) }
        provideContent {
            val version by PostWidgets.version.collectAsState()
            val n by produceState(first, version) { value = withContext(Dispatchers.IO) { load(context) } }
            GlanceTheme(colors) {
                val size = LocalSize.current
                val openUnread = actionStartActivity(PostWidgets.unread(context, n.account))
                Column(GlanceModifier.fillMaxSize().cornerRadius(24.dp).background(GlanceTheme.colors.surfaceVariant).padding(horizontal = 14.dp, vertical = 10.dp)) {
                    Row(GlanceModifier.fillMaxWidth().clickable(openUnread), verticalAlignment = Alignment.CenterVertically) {
                        Image(ImageProvider(if (n.locked) R.drawable.post_widget_lock else R.drawable.ic_mf_logo), null,
                            colorFilter = ColorFilter.tint(GlanceTheme.colors.primary), modifier = GlanceModifier.size(22.dp))
                        Spacer(GlanceModifier.width(10.dp))
                        Text(if (n.total > 0) "Unread (${if (n.total > 999) "999+" else n.total})" else "Unread", maxLines = 1,
                            style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 16.sp, fontWeight = FontWeight.Bold))
                    }
                    val room = ((size.height.value - 44) / 40).toInt().coerceIn(1, 12)
                    when {
                        n.locked -> Text("Post is locked. Open it to read your mail.", modifier = GlanceModifier.padding(top = 6.dp).clickable(openUnread),
                            style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 13.sp))
                        n.rows.isEmpty() -> Text("No unread mail", modifier = GlanceModifier.padding(top = 6.dp),
                            style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 14.sp))
                        else -> n.rows.take(room).forEach { r ->
                            Column(GlanceModifier.fillMaxWidth().padding(top = 6.dp).clickable(actionStartActivity(PostWidgets.thread(context, n.account!!, r.threadId)))) {
                                Row(GlanceModifier.fillMaxWidth()) {
                                    Text(r.from, maxLines = 1, modifier = GlanceModifier.defaultWeight(),
                                        style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 14.sp, fontWeight = FontWeight.Bold))
                                    Text(r.date, style = TextStyle(color = GlanceTheme.colors.primary, fontSize = 12.sp, fontWeight = FontWeight.Bold))
                                }
                                Text(r.subject, maxLines = 1, style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 13.sp))
                            }
                        }
                    }
                }
            }
        }
    }
}

class UnreadWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = UnreadWidget() }
class NewestWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = NewestWidget() }
