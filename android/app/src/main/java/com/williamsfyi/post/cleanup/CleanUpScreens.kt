package com.williamsfyi.post.cleanup

import android.app.Application
import android.text.format.DateUtils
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.FilterAlt
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Unsubscribe
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.data.Screener
import com.williamsfyi.post.data.Senders
import com.williamsfyi.post.ui.Avatar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import rs.ltt.android.repository.LttrsRepository

private fun ago(ms: Long) = if (ms <= 0) "" else DateUtils.getRelativeTimeSpanString(ms, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

/** The Screener: new senders waiting for a yes or no. */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ScreenerScreen(accountId: Long, onBack: () -> Unit, onOpenSender: (String) -> Unit = {}) {
    val app = LocalContext.current.applicationContext as Application
    val changes by Screener.changes.collectAsState()
    var on by remember(changes) { mutableStateOf(Screener.enabled(app, accountId)) }
    var waiting by remember { mutableStateOf<List<Senders.Sender>?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(accountId, changes) { waiting = withContext(Dispatchers.IO) { runCatching { Screener.pending(app, accountId) }.getOrDefault(emptyList()) } }
    Scaffold(topBar = {
        TopAppBar(
            title = { Text("Screener") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            actions = { Switch(on, { v -> scope.launch(Dispatchers.IO) { Screener.enable(app, accountId, v) } }, modifier = Modifier.padding(end = 12.dp)) },
        )
    }) { pad ->
        Column(Modifier.fillMaxSize().padding(pad)) {
            if (!on) {
                Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Box(Modifier.size(64.dp).padding(0.dp)) {
                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer, modifier = Modifier.fillMaxSize()) {
                            Box(contentAlignment = Alignment.Center) { Icon(Icons.Outlined.FilterAlt, null, Modifier.size(30.dp), tint = MaterialTheme.colorScheme.onPrimaryContainer) }
                        }
                    }
                    Text("You decide who gets in", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                    Text("With the Screener on, mail from someone new waits here, without a notification, until you say yes. Everyone who has already written to you, and anyone you write to, gets straight through.",
                        style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = { scope.launch(Dispatchers.IO) { Screener.enable(app, accountId, true) } }) { Text("Turn on the Screener") }
                }
                return@Column
            }
            val list = waiting
            when {
                list == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                list.isEmpty() -> Column(Modifier.fillMaxSize().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Icon(Icons.Outlined.Check, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
                    Text("No one's waiting", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 12.dp))
                    Text("New senders show up here.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    item {
                        Text("${list.size} new sender${if (list.size > 1) "s" else ""} want to reach you", style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp))
                    }
                    items(list, key = { it.email }) { s ->
                        Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().animateItem()) {
                            Column(Modifier.padding(16.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Avatar(s.name, s.email, size = 44.dp)
                                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                                        Text(s.name ?: s.email, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(s.email, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    Text(ago(s.newest), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                s.subject?.let {
                                    Text(it, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 10.dp))
                                }
                                if (s.messages > 1) Text("${s.messages} messages", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                                Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FilledTonalButton(onClick = { Screener.allow(app, accountId, listOf(s.email)) }, modifier = Modifier.weight(1f)) {
                                        Icon(Icons.Outlined.Check, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Allow")
                                    }
                                    OutlinedButton(onClick = { scope.launch(Dispatchers.IO) { Screener.screenOut(app, accountId, s.email) } }, modifier = Modifier.weight(1f)) {
                                        Icon(Icons.Outlined.Block, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Screen out")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Clean up: subscriptions to drop, and every sender with what they've sent, to archive or delete in a tap. */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun CleanUpScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    var tab by remember { mutableIntStateOf(0) }
    var senders by remember { mutableStateOf<List<Senders.Sender>?>(null) }
    var gone by remember { mutableStateOf(emptySet<String>()) }
    var reload by remember { mutableIntStateOf(0) }
    var confirm by remember { mutableStateOf<Pair<Senders.Sender, String>?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val repo = remember(accountId) { LttrsRepository(app, accountId) }
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    LaunchedEffect(accountId, reload) { senders = withContext(Dispatchers.IO) { runCatching { Senders.all(app, accountId) }.getOrDefault(emptyList()) } }

    fun act(s: Senders.Sender, what: String) = scope.launch {
        val threads = withContext(Dispatchers.IO) { Senders.threads(app, accountId, s.email) }
        when (what) {
            "archive" -> repo.archive(threads)
            "delete" -> repo.moveToTrash(threads)
        }
        gone = gone + s.email
        val label = s.name ?: s.email
        val r = snackbar.showSnackbar("${if (what == "archive") "Archived" else "Deleted"} ${threads.size} from $label", "Undo", duration = androidx.compose.material3.SnackbarDuration.Short)
        if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) { repo.moveToInbox(threads); gone = gone - s.email }
    }

    fun unsubscribe(s: Senders.Sender) = scope.launch {
        val ids = withContext(Dispatchers.IO) { Senders.newestEmails(app, accountId, s.email) }
        val u = runCatching { extras.unsubscribe(ids) }.getOrNull()
        if (u == null) { snackbar.showSnackbar("${s.name ?: s.email} doesn't offer an unsubscribe link"); return@launch }
        when (runCatching { com.williamsfyi.post.thread.Unsubscriber.run(app, extras, u) }.getOrDefault(com.williamsfyi.post.thread.UnsubscribeResult.FAILED)) {
            com.williamsfyi.post.thread.UnsubscribeResult.DONE -> { gone = gone + s.email; snackbar.showSnackbar("Unsubscribed from ${s.name ?: s.email}") }
            com.williamsfyi.post.thread.UnsubscribeResult.OPENED_PAGE -> snackbar.showSnackbar("Finish on ${s.name ?: "their"} page that just opened")
            com.williamsfyi.post.thread.UnsubscribeResult.FAILED -> snackbar.showSnackbar("Couldn't unsubscribe automatically: open one of their messages and use Unsubscribe")
        }
    }

    confirm?.let { (s, what) ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(if (what == "archive") "Archive everything from ${s.name ?: s.email}?" else "Delete everything from ${s.name ?: s.email}?") },
            text = { Text("${s.threads} conversation${if (s.threads > 1) "s" else ""} on this phone. You can undo it for a few seconds.") },
            confirmButton = { TextButton(onClick = { confirm = null; act(s, what) }) { Text(if (what == "archive") "Archive all" else "Delete all") } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel") } },
        )
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Clean up") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(pad)) {
            PrimaryTabRow(selectedTabIndex = tab) {
                Tab(tab == 0, { tab = 0 }, text = { Text("Subscriptions") })
                Tab(tab == 1, { tab = 1 }, text = { Text("All senders") })
            }
            val list = senders?.filter { it.email !in gone }?.let { l -> if (tab == 0) l.filter(Senders::looksLikeSubscription) else l }
            when {
                list == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                list.isEmpty() -> Text(if (tab == 0) "No subscriptions in the mail on this phone." else "No mail on this phone yet.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp))
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        Text(if (tab == 0) "Newsletters and company mail, the busiest first. Unsubscribe, or clear out what they've sent."
                            else "Everyone in the mail on this phone, the busiest first.",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                    }
                    items(list, key = { it.email }) { s -> SenderRow(s, subscription = tab == 0, onUnsubscribe = { unsubscribe(s) },
                        onArchive = { confirm = s to "archive" }, onDelete = { confirm = s to "delete" }, modifier = Modifier.animateItem()) }
                    item { Spacer(Modifier.height(24.dp)) }
                }
            }
        }
    }
}

@Composable
private fun SenderRow(s: Senders.Sender, subscription: Boolean, onUnsubscribe: () -> Unit, onArchive: () -> Unit, onDelete: () -> Unit, modifier: Modifier = Modifier) {
    var menu by remember { mutableStateOf(false) }
    Row(modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(s.name, s.email, size = 44.dp)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(s.name ?: s.email, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${s.messages} message${if (s.messages > 1) "s" else ""} · last ${ago(s.newest)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        }
        Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.secondaryContainer) {
            Text("${s.messages}", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp))
        }
        if (subscription) IconButton(onClick = onUnsubscribe) { Icon(Icons.Outlined.Unsubscribe, "Unsubscribe", tint = MaterialTheme.colorScheme.primary) }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
            DropdownMenu(menu, { menu = false }) {
                if (subscription) DropdownMenuItem(text = { Text("Unsubscribe") }, leadingIcon = { Icon(Icons.Outlined.Unsubscribe, null) }, onClick = { menu = false; onUnsubscribe() })
                DropdownMenuItem(text = { Text("Archive all") }, leadingIcon = { Icon(Icons.Outlined.Archive, null) }, onClick = { menu = false; onArchive() })
                DropdownMenuItem(text = { Text("Delete all") }, leadingIcon = { Icon(Icons.Outlined.Delete, null) }, onClick = { menu = false; onDelete() })
            }
        }
    }
}
