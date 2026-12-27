package com.williamsfyi.post.home

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.data.SwipeAction
import com.williamsfyi.post.data.Vips
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.entity.AccountName
import rs.ltt.android.entity.From
import rs.ltt.android.entity.ThreadOverviewItem
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.repository.QueryRepository
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.StandardQueries

/** A conversation in All inboxes or VIPs, with the account it belongs to. */
private data class Entry(val account: AccountName, val item: ThreadOverviewItem)

private fun allInboxSenders(t: ThreadOverviewItem): List<String> =
    t.emails.orEmpty().flatMap { e -> e.emailAddresses.orEmpty().filter { it.type == rs.ltt.android.entity.EmailAddressType.FROM }.mapNotNull { it.email?.lowercase() } }

/**
 * All inboxes (Sterna, Apple Mail): every account's inbox in one list, newest first, each conversation marked with
 * its account. With [vip], only conversations from VIPs (Settings → VIPs, or ⋮ in a conversation). Tapping one
 * switches to its account and opens it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AllInboxesScreen(vip: Boolean, settings: Settings, onBack: () -> Unit, onOpen: (accountId: Long, threadId: String) -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val accounts by remember { MainRepository(app).accountNames }.observeAsState(emptyList())
    val vips by remember { Vips.flow(app) }.collectAsState()
    var entries by remember { mutableStateOf<List<Entry>?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var tick by remember { mutableIntStateOf(0) }
    val gone = remember { mutableStateListOf<String>() }
    val scope = rememberCoroutineScope()

    suspend fun load(): List<Entry> = withContext(Dispatchers.IO) {
        accounts.flatMap { a ->
            runCatching {
                val db = LttrsDatabase.getInstance(app, a.id)
                val inbox = db.mailboxDao().getMailboxOverviewItem(Role.INBOX) ?: return@runCatching emptyList()
                db.queryDao().getThreadOverviewItemsNow(StandardQueries.mailbox(inbox).asHash(), 80).map { Entry(a, it) }
            }.getOrDefault(emptyList())
        }.filter { !vip || allInboxSenders(it.item).any { s -> s in vips } }
            .sortedByDescending { it.item.effectiveDate }
    }

    fun refresh() {
        scope.launch {
            refreshing = true
            withContext(Dispatchers.IO) {
                for (a in accounts) runCatching {
                    val db = LttrsDatabase.getInstance(app, a.id)
                    val inbox = db.mailboxDao().getMailboxOverviewItem(Role.INBOX) ?: return@runCatching
                    QueryRepository(app, a.id).refresh(StandardQueries.mailbox(inbox))
                }
            }
            delay(2500)
            entries = load()
            refreshing = false
        }
    }

    // On open, then every 20 seconds (new mail lands through each account's own sync).
    LaunchedEffect(accounts, vips, tick) {
        while (true) {
            entries = load()
            delay(20_000)
        }
    }

    fun act(e: Entry, action: SwipeAction) {
        val repo = LttrsRepository(app, e.account.id)
        val ids = listOf(e.item.threadId)
        when (action) {
            SwipeAction.ARCHIVE -> { repo.archive(ids); gone += e.item.threadId }
            SwipeAction.DELETE -> { repo.moveToTrash(ids); gone += e.item.threadId }
            SwipeAction.READ_UNREAD -> if (e.item.everyHasSeenKeyword()) repo.markUnRead(ids) else repo.markRead(ids)
            SwipeAction.STAR -> repo.toggleFlagged(ids, !e.item.showAsFlagged())
            SwipeAction.NONE -> {}
        }
        scope.launch { delay(600); tick++ }
    }

    Scaffold(topBar = {
        TopAppBar(
            title = { Text(if (vip) "VIPs" else "All inboxes") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        )
    }) { pad ->
        androidx.compose.foundation.layout.Column(Modifier.fillMaxSize().padding(pad)) {
        com.williamsfyi.post.ui.OfflineBanner()
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = { refresh() }, modifier = Modifier.fillMaxWidth().weight(1f)) {
            val list = entries
            when {
                list == null -> {}
                list.isEmpty() -> Column(Modifier.fillMaxSize().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(if (vip) "No mail from VIPs" else "You're all caught up", style = MaterialTheme.typography.titleMedium)
                    Text(
                        if (vip) "Open a conversation and choose ⋮ → Add to VIPs to see that person's mail here, from every account."
                        else "New mail from all your accounts shows up here.",
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp),
                    )
                }
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                    items(list, key = { it.account.id.toString() + ":" + it.item.threadId }) { e ->
                        Box {
                            ThreadRow(
                                item = e.item, selected = false, selectionMode = false,
                                swipeStart = settings.swipeLeft, swipeEnd = settings.swipeRight,
                                onOpen = { onOpen(e.account.id, e.item.threadId) },
                                onToggleSelect = { onOpen(e.account.id, e.item.threadId) },
                                onToggleStar = { act(e, SwipeAction.STAR) },
                                onSwipe = { a -> act(e, a) },
                                labels = if (accounts.size > 1) listOf(e.account.name) else emptyList(),
                                hidden = e.item.threadId in gone,
                            )
                        }
                    }
                }
            }
        }
        }
    }
}
