package com.williamsfyi.post.widget

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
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
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.components.CircleIconButton
import androidx.glance.appwidget.components.SquareIconButton
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.material3.ColorProviders
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.room.InvalidationTracker
import com.williamsfyi.post.MainActivity
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.home.senders
import com.williamsfyi.post.ui.Dark
import com.williamsfyi.post.ui.Light
import com.williamsfyi.post.ui.PreviewText
import com.williamsfyi.post.ui.shortDate
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import rs.ltt.android.LttrsApplication
import rs.ltt.android.R
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.ui.Intents
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.StandardQueries

/**
 * Post on the home screen, like Gmail's widgets:
 * - the inbox: "Inbox (unread)", a write button, and the latest conversations (sender, date, subject, preview), each
 *   with Archive; tap one to read it,
 * - a 1×1 button that writes a new email.
 * With Post's app lock on, the inbox widget shows nothing from the mail.
 */
object PostWidgets {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var pending: Job? = null
    private val watched = mutableSetOf<Long>()

    /**
     * Bumped on every change. A Glance widget keeps one running session and calls provideGlance only when it starts,
     * so the inbox is loaded inside the composition, keyed by this, and reloads whenever it changes.
     */
    internal val version = MutableStateFlow(0)

    /** Redraws the widgets (a second after the last change, so a burst of changes redraws once). */
    @JvmStatic
    fun refreshSoon(context: Context) {
        val app = context.applicationContext
        pending?.cancel()
        pending = scope.launch {
            delay(1000)
            version.value++
            runCatching {
                if (GlanceAppWidgetManager(app).getGlanceIds(InboxWidget::class.java).isNotEmpty()) InboxWidget().updateAll(app)
                val m = GlanceAppWidgetManager(app)
                if (m.getGlanceIds(UnreadWidget::class.java).isNotEmpty()) UnreadWidget().updateAll(app)
                if (m.getGlanceIds(NewestWidget::class.java).isNotEmpty()) NewestWidget().updateAll(app)
            }
        }
    }

    /** Redraws the inbox widget whenever the mail on the phone changes (new mail, read, archived, sent). */
    @JvmStatic
    fun watch(context: Context) {
        val app = context.applicationContext
        scope.launch {
            runCatching {
                val m = GlanceAppWidgetManager(app)
                if (listOf(InboxWidget::class.java, UnreadWidget::class.java, NewestWidget::class.java).all { m.getGlanceIds(it).isEmpty() }) return@launch
                val account = LttrsApplication.get(app as Application).mostRecentlySelectedAccountId ?: return@launch
                synchronized(watched) { if (!watched.add(account)) return@launch }
                LttrsDatabase.getInstance(app, account).invalidationTracker.addObserver(object :
                    InvalidationTracker.Observer(arrayOf("email", "query_item", "query_item_overwrite", "thread", "thread_item", "email_keyword", "keyword_overwrite", "mailbox", "email_mailbox")) {
                    override fun onInvalidated(tables: Set<String>) = refreshSoon(app)
                })
            }
        }
    }

    internal fun open(context: Context): Intent = Intent(context, MainActivity::class.java)
        .setData(Uri.parse("postwidget://inbox"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

    internal fun compose(context: Context): Intent = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"))
        .setClass(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

    internal fun unread(context: Context, account: Long?): Intent = Intent(Intent.ACTION_VIEW)
        .setClass(context, MainActivity::class.java)
        .setData(Uri.parse("postwidget://unread"))
        .apply { account?.let { putExtra(Intents.EXTRA_ACCOUNT_ID, it) } }
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

    internal fun thread(context: Context, account: Long, threadId: String): Intent = Intent(Intent.ACTION_VIEW)
        .setClass(context, MainActivity::class.java)
        .setData(Uri.parse("postwidget://thread/$account/${Uri.encode(threadId)}"))
        .putExtra(Intents.EXTRA_ACCOUNT_ID, account)
        .putExtra(Intents.EXTRA_THREAD_ID, threadId)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
}

internal val colors = ColorProviders(light = Light, dark = Dark)

/** One conversation as the widget shows it. */
private data class MailItem(val threadId: String, val from: String, val date: String, val subject: String, val preview: String, val unread: Boolean, val count: Int)

/** What the inbox widget shows: the lock, the account, the unread count and the latest conversations. */
private data class Inbox(val locked: Boolean, val account: Long?, val unread: Int, val rows: List<MailItem>)

private val ARCHIVE_THREAD = ActionParameters.Key<String>("thread")
private val ARCHIVE_ACCOUNT = ActionParameters.Key<Long>("account")

/** Archive on the widget: offline-first through Ltt.rs, like the notification's Archive. */
class ArchiveFromWidget : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val thread = parameters[ARCHIVE_THREAD] ?: return
        val account = parameters[ARCHIVE_ACCOUNT] ?: return
        LttrsRepository(context.applicationContext as Application, account).archive(listOf(thread))
        PostWidgets.refreshSoon(context)
    }
}

class InboxWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    private suspend fun load(context: Context): Inbox {
        val locked = runCatching { AppPrefs(context).current().appLock }.getOrDefault(false)
        val account = runCatching { LttrsApplication.get(context.applicationContext as Application).mostRecentlySelectedAccountId }.getOrNull()
        var unread = 0
        val rows: List<MailItem> = if (locked || account == null) emptyList() else runCatching {
            val db = LttrsDatabase.getInstance(context, account)
            val inbox = db.mailboxDao().getMailboxOverviewItem(Role.INBOX)
            unread = inbox?.unreadThreads ?: 0
            val query = (if (inbox == null) rs.ltt.jmap.common.entity.query.EmailQuery.unfiltered(true) else StandardQueries.mailbox(inbox)).asHash()
            db.queryDao().getThreadOverviewItemsNow(query, 25).map { t ->
                MailItem(
                    threadId = t.threadId,
                    from = senders(t),
                    date = shortDate(t.effectiveDate),
                    subject = t.subject?.subject?.ifBlank { null } ?: "(no subject)",
                    preview = if (t.preview.isEncrypted) "Encrypted message" else PreviewText.clean(t.preview.preview),
                    unread = !t.everyHasSeenKeyword(),
                    count = t.count ?: 1,
                )
            }
        }.getOrDefault(emptyList())
        return Inbox(locked, account, unread, rows)
    }

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        PostWidgets.watch(context)
        val first = withContext(Dispatchers.IO) { load(context) }

        provideContent {
            val version by PostWidgets.version.collectAsState()
            val data by produceState(first, version) { value = withContext(Dispatchers.IO) { load(context) } }
            val locked = data.locked
            val account = data.account
            val unread = data.unread
            val rows = data.rows
            GlanceTheme(colors) {
                Column(GlanceModifier.fillMaxSize().cornerRadius(28.dp).background(GlanceTheme.colors.surfaceVariant).padding(10.dp)) {
                    Row(GlanceModifier.fillMaxWidth().padding(start = 8.dp, bottom = 6.dp).clickable(actionStartActivity(PostWidgets.open(context))),
                        verticalAlignment = Alignment.CenterVertically) {
                        Image(ImageProvider(R.drawable.ic_mf_logo), null, colorFilter = ColorFilter.tint(GlanceTheme.colors.primary), modifier = GlanceModifier.size(24.dp))
                        Spacer(GlanceModifier.width(10.dp))
                        Text(if (unread > 0) "Inbox (${if (unread > 99) "99+" else unread})" else "Inbox", maxLines = 1, modifier = GlanceModifier.defaultWeight(),
                            style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 19.sp, fontWeight = FontWeight.Medium))
                        SquareIconButton(
                            imageProvider = ImageProvider(R.drawable.post_widget_compose), contentDescription = "Write an email",
                            onClick = actionStartActivity(PostWidgets.compose(context)),
                            backgroundColor = GlanceTheme.colors.primary, contentColor = GlanceTheme.colors.onPrimary,
                            modifier = GlanceModifier.size(48.dp),
                        )
                    }
                    when {
                        locked -> Message(context, R.drawable.post_widget_lock, "Post is locked", "Open Post to read your mail.")
                        account == null -> Message(context, R.drawable.ic_mf_logo, "Sign in to Post", "Your inbox shows here once you've signed in.")
                        rows.isEmpty() -> Message(context, R.drawable.ic_mf_logo, "You're all caught up", "New mail will show up here.")
                        else -> LazyColumn(GlanceModifier.fillMaxSize()) {
                            items(rows, itemId = { it.threadId.hashCode().toLong() }) { r -> MailRow(context, account!!, r, compact = LocalSize.current.width < 250.dp) }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun Message(context: Context, icon: Int, title: String, body: String) {
        Column(GlanceModifier.fillMaxSize().cornerRadius(20.dp).background(GlanceTheme.colors.surface).padding(16.dp)
            .clickable(actionStartActivity(PostWidgets.open(context))),
            horizontalAlignment = Alignment.CenterHorizontally, verticalAlignment = Alignment.CenterVertically) {
            Image(ImageProvider(icon), null, colorFilter = ColorFilter.tint(GlanceTheme.colors.primary), modifier = GlanceModifier.size(32.dp))
            Spacer(GlanceModifier.height(8.dp))
            Text(title, style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 16.sp, fontWeight = FontWeight.Medium))
            Text(body, style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 13.sp))
        }
    }

    @Composable
    private fun MailRow(context: Context, account: Long, r: MailItem, compact: Boolean) {
        Column(GlanceModifier.fillMaxWidth().padding(bottom = 6.dp)) {
            Row(
                GlanceModifier.fillMaxWidth().cornerRadius(18.dp).background(if (r.unread) GlanceTheme.colors.surface else GlanceTheme.colors.surfaceVariant)
                    .padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 4.dp)
                    .clickable(actionStartActivity(PostWidgets.thread(context, account, r.threadId))),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(GlanceModifier.defaultWeight()) {
                    val weight = if (r.unread) FontWeight.Bold else FontWeight.Normal
                    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(r.from + if (r.count > 1) "  ${r.count}" else "", maxLines = 1, modifier = GlanceModifier.defaultWeight(),
                            style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 15.sp, fontWeight = weight))
                        Text(r.date, maxLines = 1, style = TextStyle(color = if (r.unread) GlanceTheme.colors.primary else GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp, fontWeight = weight))
                    }
                    Text(r.subject, maxLines = 1, style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 14.sp, fontWeight = weight))
                    if (!compact && r.preview.isNotBlank()) Text(r.preview, maxLines = 1, style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 13.sp))
                }
                CircleIconButton(
                    imageProvider = ImageProvider(R.drawable.post_widget_archive), contentDescription = "Archive",
                    onClick = actionRunCallback<ArchiveFromWidget>(actionParametersOf(ARCHIVE_THREAD to r.threadId, ARCHIVE_ACCOUNT to account)),
                    backgroundColor = null, contentColor = GlanceTheme.colors.onSurfaceVariant,
                )
            }
        }
    }
}

/** 1×1: write a new email. */
class ComposeWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            GlanceTheme(colors) {
                Box(GlanceModifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val s = minOf(LocalSize.current.width, LocalSize.current.height)
                    Box(GlanceModifier.size(s).cornerRadius((s.value * 0.3f).dp).background(GlanceTheme.colors.primaryContainer)
                        .clickable(actionStartActivity(PostWidgets.compose(context))), contentAlignment = Alignment.Center) {
                        Image(ImageProvider(R.drawable.post_widget_compose), "Write an email", colorFilter = ColorFilter.tint(GlanceTheme.colors.onPrimaryContainer),
                            modifier = GlanceModifier.size((s.value * 0.42f).dp))
                    }
                }
            }
        }
    }
}

class InboxWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = InboxWidget() }
class ComposeWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = ComposeWidget() }
