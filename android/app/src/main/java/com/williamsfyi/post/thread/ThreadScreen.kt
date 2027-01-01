package com.williamsfyi.post.thread

import com.williamsfyi.post.keys.Shortcut
import androidx.compose.material.icons.outlined.GppGood
import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.background
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.luminance
import androidx.compose.material.icons.outlined.LightMode
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Unsubscribe
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsOff
import android.app.Application
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material.icons.automirrored.outlined.ReplyAll
import androidx.compose.material.icons.automirrored.outlined.Forward
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.AttachEmail
import androidx.compose.material.icons.outlined.Print
import androidx.compose.material.icons.outlined.FormatSize
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Report
import androidx.compose.material.icons.outlined.Snooze
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MarkEmailUnread
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.AssistChip
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import com.williamsfyi.post.i18n.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.SuggestionChip
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.HtmlBody
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.data.RemoteImages
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.data.collectAsPagedState
import com.williamsfyi.post.ui.Avatar
import com.williamsfyi.post.ui.longDate
import com.williamsfyi.post.ui.roleName
import com.williamsfyi.post.ui.shortDate
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import rs.ltt.android.entity.EmailWithBodies
import rs.ltt.android.entity.From
import rs.ltt.android.ui.ComposeAction
import rs.ltt.android.ui.model.LttrsViewModel
import rs.ltt.android.ui.model.ThreadViewModel

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ThreadScreen(
    accountId: Long,
    threadId: String,
    label: String?,
    settings: Settings,
    onBack: () -> Unit,
    onCompose: (ComposeAction, String) -> Unit,
    onOpenPackages: (String) -> Unit = {},
    onQuickReply: (String, String) -> Unit = { _, _ -> },
) {
    val app = LocalContext.current.applicationContext as Application
    val vm: ThreadViewModel = viewModel(key = "t-$accountId-$threadId", factory = ThreadViewModel.Factory(app, accountId, threadId, label))
    val lttrs: LttrsViewModel = viewModel(key = "lttrs-$accountId", factory = LttrsViewModel.Factory(app, accountId))
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    val emails = vm.emails.collectAsPagedState()
    val subject by vm.subjectWithImportance.observeAsState()
    val flagged by vm.flagged.observeAsState(false)
    val labels by vm.labels.observeAsState(emptyList())
    val menu by vm.menuConfiguration.observeAsState()
    val seen by vm.seenEvent.observeAsState()
    val viewIntent by vm.viewIntentEvent.observeAsState()
    val downloadError by vm.downloadErrorEvent.observeAsState()
    val expanded = remember(threadId) { mutableStateMapOf<String, Boolean>() }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val scroll = TopAppBarDefaults.enterAlwaysScrollBehavior()
    var labelling by remember { mutableStateOf(false) }
    val allMailboxes by remember(accountId) { rs.ltt.android.repository.LttrsRepository(app, accountId).mailboxes }.observeAsState(emptyList())

    var receipt by remember { mutableStateOf<com.williamsfyi.post.data.JmapExtras.ReceiptRequest?>(null) }
    com.williamsfyi.post.keys.OnShortcut { k ->
        val newestId = (0 until emails.size).mapNotNull { emails.peek(it) }.lastOrNull { !it.isDraft }?.id
        when (k) {
            Shortcut.BACK -> onBack()
            Shortcut.REPLY -> newestId?.let { onCompose(ComposeAction.REPLY, it) }
            Shortcut.REPLY_ALL -> newestId?.let { onCompose(ComposeAction.REPLY_ALL, it) }
            Shortcut.FORWARD -> newestId?.let { onCompose(ComposeAction.FORWARD, it) }
            Shortcut.ARCHIVE -> if (menu?.archive == true) { lttrs.archive(listOf(threadId)); onBack() }
            Shortcut.DELETE -> if (menu?.moveToTrash != false) { lttrs.moveToTrash(listOf(threadId)); onBack() }
            Shortcut.STAR -> lttrs.toggleFlagged(threadId, !flagged)
            Shortcut.UNREAD -> { lttrs.markUnread(listOf(threadId)); onBack() }
            else -> {}
        }
    }
    // Opening an unread conversation marks it read, and the unread messages start open.
    LaunchedEffect(seen) {
        val e = seen ?: return@LaunchedEffect
        if (e.isConsumable) {
            val s = e.consume()
            if (s.isUnread && settings.markReadOnOpen) lttrs.markRead(listOf(threadId))
            // A sender asked for a read receipt: ask once (like Sterna), only when opening marks it read.
            if (s.isUnread && settings.markReadOnOpen && settings.readReceipts) {
                val unread = s.expandedPositions.map { it.emailId }
                receipt = runCatching { extras.receiptRequests(unread) }.getOrNull()?.firstOrNull()
            }
            s.expandedPositions.forEach { expanded[it.emailId] = true }
        }
    }
    LaunchedEffect(viewIntent) { viewIntent?.takeIf { it.isConsumable }?.consume()?.let { (context as? android.app.Activity)?.let(it::launch) } }
    LaunchedEffect(downloadError) { downloadError?.takeIf { it.isConsumable }?.consume()?.let { snackbar.showSnackbar(it) } }
    // Encrypted messages are decrypted on this phone, in the background, while the conversation is open.
    val decryptionFailures by vm.decryptionFailures.observeAsState()
    LaunchedEffect(decryptionFailures) {
        val failed = decryptionFailures?.takeIf { it.isConsumable }?.consume() ?: return@LaunchedEffect
        if (failed.isNotEmpty()) snackbar.showSnackbar(if (failed.size == 1) "Couldn't decrypt a message" else "Couldn't decrypt ${failed.size} messages")
    }

    LinkDialog(settings.cleanLinks)
    // Unsubscribe, Mute and Block (Sterna/Gmail).
    var unsub by remember(threadId) { mutableStateOf<JmapExtras.Unsubscribe?>(null) }
    var unsubAsk by remember { mutableStateOf(false) }
    var blockAsk by remember { mutableStateOf<String?>(null) }
    var muted by remember(threadId) { mutableStateOf(com.williamsfyi.post.data.Quiet.isMuted(app, accountId, threadId)) }
    LaunchedEffect(emails.size) {
        val ids = (0 until emails.size).mapNotNull { emails.peek(it) }.filter { !it.isDraft }.map { it.id }.reversed().take(5)
        if (ids.isNotEmpty()) unsub = runCatching { extras.unsubscribe(ids) }.getOrNull()
    }
    var pinned by remember(threadId) { mutableStateOf(false) }
    var mine by remember(accountId) { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(accountId) { mine = runCatching { extras.identities().map { it.email } }.getOrDefault(emptyList()) }
    LaunchedEffect(emails.size) {
        val ids = (0 until emails.size).mapNotNull { emails.peek(it)?.id }
        if (ids.isNotEmpty()) pinned = runCatching { com.williamsfyi.post.data.Pins.KEYWORD in extras.keywordsOf(ids) }.getOrDefault(pinned)
    }
    val newestSender = (0 until emails.size).mapNotNull { emails.peek(it) }.lastOrNull { !it.isDraft }?.let { (it.firstFrom as? From.Named)?.email }
    if (unsubAsk) unsub?.let { u ->
        val who = u.senderName?.ifBlank { null } ?: u.sender ?: "this sender"
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { unsubAsk = false },
            icon = { Icon(androidx.compose.material.icons.Icons.Outlined.Unsubscribe, null) },
            title = { Text("Unsubscribe from $who?") },
            text = { Text(if (u.oneClick != null || u.mailto != null) "Post will ask $who to stop sending you these emails. It can take a few days." else "$who's unsubscribe page will open in your browser.") },
            confirmButton = {
                TextButton(onClick = {
                    unsubAsk = false
                    scope.launch {
                        when (Unsubscriber.run(context, extras, u)) {
                            UnsubscribeResult.DONE -> {
                                val r = snackbar.showSnackbar("Unsubscribed from $who", actionLabel = "Move to Trash", duration = androidx.compose.material3.SnackbarDuration.Short)
                                if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) { lttrs.moveToTrash(listOf(threadId)); onBack() }
                            }
                            UnsubscribeResult.OPENED_PAGE -> {}
                            UnsubscribeResult.FAILED -> snackbar.showSnackbar("Couldn't unsubscribe. Try the link in the email.")
                        }
                    }
                }) { Text("Unsubscribe") }
            },
            dismissButton = { TextButton(onClick = { unsubAsk = false }) { Text("Cancel") } },
        )
    }
    blockAsk?.let { addr ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { blockAsk = null },
            icon = { Icon(androidx.compose.material.icons.Icons.Outlined.Block, null) },
            title = { Text("Block $addr?") },
            text = { Text("Their mail will go to Spam, and this conversation moves there now. You can unblock them in Settings → Blocked senders.") },
            confirmButton = {
                TextButton(onClick = {
                    blockAsk = null
                    com.williamsfyi.post.data.Quiet.setBlocked(app, accountId, addr, true)
                    com.williamsfyi.post.data.Quiet.toSpam(app, accountId, listOf(threadId))
                    // On Mailflare, also a server rule, so it holds on every device and the web app.
                    kotlinx.coroutines.GlobalScope.launch { com.williamsfyi.post.settings.BlockRules.add(app, extras, addr) }
                    android.widget.Toast.makeText(context, "Blocked $addr", android.widget.Toast.LENGTH_SHORT).show()
                    onBack()
                }) { Text("Block") }
            },
            dismissButton = { TextButton(onClick = { blockAsk = null }) { Text("Cancel") } },
        )
    }
    receipt?.let { r ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { receipt = null },
            title = { Text("Send a read receipt?") },
            text = { Text("${r.to} asked to be told when you read this message.") },
            confirmButton = {
                TextButton(onClick = {
                    receipt = null
                    scope.launch {
                        runCatching {
                            val me = extras.identities().firstOrNull() ?: error("No sending address")
                            extras.sendReceipt(r, me)
                        }.onSuccess { snackbar.showSnackbar("Read receipt sent") }.onFailure { snackbar.showSnackbar("Couldn't send the read receipt") }
                    }
                }) { Text("Send") }
            },
            dismissButton = { TextButton(onClick = { receipt = null; scope.launch { runCatching { extras.markReceiptHandled(r) } } }) { Text("Don't send") } },
        )
    }
    var sizing by remember { mutableStateOf(false) }
    if (sizing) TextSizeDialog(settings.textSize, onDismiss = { sizing = false }) { v ->
        sizing = false
        scope.launch { AppPrefs.get(app).update { it.copy(textSize = v) } }
    }
    var snoozing by remember { mutableStateOf(false) }
    if (snoozing) com.williamsfyi.post.later.LaterSheet("Snooze until", onDismiss = { snoozing = false }) { at ->
        snoozing = false
        com.williamsfyi.post.later.Later.snooze(app, accountId, listOf(threadId), at)
        onBack()
    }
    if (labelling) {
        com.williamsfyi.post.home.LabelSheet(
            accountId = accountId, threadIds = listOf(threadId), mailboxes = allMailboxes,
            onDismiss = { labelling = false },
            onDone = { message -> labelling = false; if (message.isNotEmpty()) scope.launch { snackbar.showSnackbar(message) } },
        )
    }
    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            TopAppBar(
                title = {},
                scrollBehavior = scroll,
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                actions = {
                    val m = menu
                    if (m?.archive == true) IconButton(onClick = { lttrs.archive(listOf(threadId)); onBack() }) { Icon(Icons.Outlined.Archive, "Archive") }
                    if (m?.moveToInbox == true) IconButton(onClick = { lttrs.moveToInbox(listOf(threadId)); onBack() }) { Icon(Icons.Outlined.Inbox, "Move to Inbox") }
                    if (m?.moveToTrash != false) IconButton(onClick = { lttrs.moveToTrash(listOf(threadId)); onBack() }) { Icon(Icons.Outlined.Delete, "Delete") }
                    IconButton(onClick = { lttrs.markUnread(listOf(threadId)); onBack() }) { Icon(Icons.Outlined.MarkEmailUnread, "Mark unread") }
                    IconButton(onClick = { labelling = true }) { Icon(Icons.AutoMirrored.Outlined.Label, "Labels") }
                    IconButton(onClick = { snoozing = true }) { Icon(androidx.compose.material.icons.Icons.Outlined.Snooze, "Snooze") }
                    val junk = allMailboxes.firstOrNull { it.role == rs.ltt.jmap.common.entity.Role.JUNK }
                    run {
                        var more by remember { mutableStateOf(false) }
                        IconButton(onClick = { more = true }) { Icon(androidx.compose.material.icons.Icons.Outlined.MoreVert, "More") }
                        androidx.compose.material3.DropdownMenu(more, onDismissRequest = { more = false }) {
                            if (!settings.markReadOnOpen) androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Mark as read") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.MarkEmailRead, null) },
                                onClick = { more = false; lttrs.markRead(listOf(threadId)) },
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Text size") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.FormatSize, null) },
                                onClick = { more = false; sizing = true },
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Print or save as PDF") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Print, null) },
                                onClick = {
                                    more = false
                                    val list = (0 until emails.size).mapNotNull { emails.peek(it) }
                                    scope.launch { printThread(context, subject?.subject.orEmpty(), list, extras, settings.remoteImages == RemoteImages.ALWAYS) }
                                },
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text(if (pinned) "Unpin" else "Pin to top") },
                                leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.PushPin, null) },
                                onClick = {
                                    more = false
                                    val on = !pinned
                                    com.williamsfyi.post.data.Pins.set(app, accountId, listOf(threadId), on)
                                    pinned = on
                                    scope.launch { snackbar.showSnackbar(if (on) "Pinned to the top of your inbox" else "Unpinned") }
                                },
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text(if (muted) "Unmute" else "Mute") },
                                leadingIcon = { Icon(if (muted) androidx.compose.material.icons.Icons.Outlined.NotificationsActive else androidx.compose.material.icons.Icons.Outlined.NotificationsOff, null) },
                                onClick = {
                                    more = false
                                    val on = !muted
                                    com.williamsfyi.post.data.Quiet.setMuted(app, accountId, threadId, on)
                                    muted = on
                                    if (on) {
                                        lttrs.archive(listOf(threadId))
                                        android.widget.Toast.makeText(context, "Muted. New replies will skip your inbox.", android.widget.Toast.LENGTH_SHORT).show()
                                        onBack()
                                    } else scope.launch { snackbar.showSnackbar("Unmuted") }
                                },
                            )
                            if (unsub != null) androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Unsubscribe") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Unsubscribe, null) },
                                onClick = { more = false; unsubAsk = true },
                            )
                            if (newestSender != null) {
                                val isVip = com.williamsfyi.post.data.Vips.flow(app).collectAsState().value.contains(newestSender.lowercase())
                                androidx.compose.material3.DropdownMenuItem(
                                    text = { Text(if (isVip) "Remove from VIPs" else "Add to VIPs") },
                                    leadingIcon = { Icon(if (isVip) Icons.Filled.Star else Icons.Outlined.StarOutline, null) },
                                    onClick = {
                                        more = false
                                        com.williamsfyi.post.data.Vips.set(app, newestSender, !isVip)
                                        scope.launch { snackbar.showSnackbar(if (isVip) "Removed from VIPs" else "$newestSender is a VIP: their mail is in VIPs and notifies with priority") }
                                    },
                                )
                            }
                            if (newestSender != null && junk != null) androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Block $newestSender", maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                                leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Block, null) },
                                onClick = { more = false; blockAsk = newestSender },
                            )
                            if (junk != null) androidx.compose.material3.DropdownMenuItem(
                                text = { Text("Report spam") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Report, null) },
                                onClick = {
                                    more = false
                                    // To Junk, out of every other mailbox it's in (Mailflare keeps one per email).
                                    val others = allMailboxes.filter { it.role != rs.ltt.jmap.common.entity.Role.JUNK && it.role != rs.ltt.jmap.common.entity.Role.SENT && it.role != rs.ltt.jmap.common.entity.Role.DRAFTS }
                                    rs.ltt.android.repository.MailboxRepository(app, accountId).modifyLabels(listOf(threadId), listOf(junk), others)
                                    onBack()
                                },
                            )
                        }
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 112.dp)) {
                item(key = "subject") {
                    Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                        Row(verticalAlignment = Alignment.Top) {
                            Text(
                                subject?.subject?.ifBlank { null } ?: "(no subject)",
                                style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f),
                            )
                            IconButton(onClick = { lttrs.toggleFlagged(threadId, !flagged) }) {
                                Icon(if (flagged) Icons.Filled.Star else Icons.Outlined.StarOutline, if (flagged) "Starred" else "Star",
                                    tint = if (flagged) Color(0xFFF4B400) else MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        if (labels.isNotEmpty() || unsub != null || muted) {
                            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (unsub != null) androidx.compose.material3.AssistChip(onClick = { unsubAsk = true }, label = { Text("Unsubscribe") },
                                    leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Unsubscribe, null, Modifier.size(18.dp)) })
                                if (muted) androidx.compose.material3.AssistChip(onClick = {
                                    com.williamsfyi.post.data.Quiet.setMuted(app, accountId, threadId, false); muted = false
                                    scope.launch { snackbar.showSnackbar("Unmuted") }
                                }, label = { Text("Muted") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.NotificationsOff, null, Modifier.size(18.dp)) })
                                labels.forEach { l -> SuggestionChip(onClick = {}, label = { Text(roleName(l.role, l.name)) }) }
                            }
                        }
                    }
                }
                // Shipping email: the package's live status on top, like Gmail (Mailflare accounts).
                val newestForCard = if (emails.size > 0) emails.peek(emails.size - 1) else null
                if (newestForCard != null && !newestForCard.isDraft && !newestForCard.isEncrypted) item(key = "package-card") {
                    val e = newestForCard
                    val from = (e.firstFrom as? From.Named)?.let { f -> listOfNotNull(f.name, f.email?.let { "<$it>" }).joinToString(" ") }.orEmpty()
                    com.williamsfyi.post.packages.PackageEmailCard(
                        accountId = accountId, emailId = e.id, subject = subject?.subject.orEmpty(), from = from,
                        text = e.textBodies.joinToString("\n") + "\n" + e.preview.preview,
                        onOpenPackages = onOpenPackages,
                    )
                }
                items(count = emails.size, key = { i -> emails.peek(i)?.id ?: "p$i" }) { i ->
                    val email = emails[i]
                    if (email == null) Box(Modifier.fillMaxWidth().height(72.dp))
                    else {
                        val last = i == emails.size - 1
                        val open = expanded[email.id] ?: last
                        EmailCard(
                            email = email, open = open, extras = extras, settings = settings,
                            onToggle = { expanded[email.id] = !open },
                            onReply = { onCompose(ComposeAction.REPLY, email.id) },
                            onReplyAll = { onCompose(ComposeAction.REPLY_ALL, email.id) },
                            onForward = { onCompose(ComposeAction.FORWARD, email.id) },
                            onForwardAttachment = { onCompose(ComposeAction.FORWARD_AS_ATTACHMENT, email.id) },
                            onEditDraft = { onCompose(ComposeAction.EDIT_DRAFT, email.id) },
                            onAttachment = { a -> vm.open(email.id, a) },
                            onRetryDecrypt = { vm.decryptEmail(email.id) },
                            onTrustSender = { sender ->
                                scope.launch { AppPrefs.get(app).update { it.copy(trustedSenders = it.trustedSenders + sender) } }
                            },
                        )
                    }
                }
                // Smart replies for the newest message from someone else (not newsletters).
                val last = if (emails.size > 0) emails.peek(emails.size - 1) else null
                if (settings.smartReplies && last != null && !last.isDraft && !last.isEncrypted && unsub == null && (last.firstFrom as? From.Named)?.email?.let { addr -> mine.none { it.equals(addr, true) } } == true) {
                    item(key = "smart-replies") {
                        val ideas = remember(last.id) { com.williamsfyi.post.data.SmartReply.suggest(last.textBodies.joinToString("\n").ifBlank { last.preview.preview }) }
                        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ideas.forEach { t ->
                                androidx.compose.material3.SuggestionChip(onClick = { onQuickReply(last.id, t) }, label = { Text(t) },
                                    shape = androidx.compose.foundation.shape.RoundedCornerShape(20.dp))
                            }
                        }
                    }
                }
            }
            // The expressive floating toolbar: reply, reply all and forward on the newest message.
            val newest = emails.peek(emails.size - 1)
            if (newest != null && !newest.isDraft) {
                HorizontalFloatingToolbar(
                    expanded = true,
                    modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 16.dp),
                ) {
                    TextButton(onClick = { onCompose(ComposeAction.REPLY, newest.id) }) {
                        Icon(Icons.AutoMirrored.Outlined.Reply, null); Spacer(Modifier.width(6.dp)); Text("Reply")
                    }
                    TextButton(onClick = { onCompose(ComposeAction.REPLY_ALL, newest.id) }) {
                        Icon(Icons.AutoMirrored.Outlined.ReplyAll, null); Spacer(Modifier.width(6.dp)); Text("Reply all")
                    }
                    TextButton(onClick = { onCompose(ComposeAction.FORWARD, newest.id) }) {
                        Icon(Icons.AutoMirrored.Outlined.Forward, null); Spacer(Modifier.width(6.dp)); Text("Forward")
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EmailCard(
    email: EmailWithBodies,
    open: Boolean,
    extras: JmapExtras,
    settings: Settings,
    onToggle: () -> Unit,
    onReply: () -> Unit,
    onReplyAll: () -> Unit,
    onForward: () -> Unit,
    onForwardAttachment: () -> Unit = {},
    onEditDraft: () -> Unit,
    onAttachment: (rs.ltt.jmap.common.entity.Attachment) -> Unit,
    onTrustSender: (String) -> Unit,
    onRetryDecrypt: () -> Unit = {},
) {
    val from = email.firstFrom
    val name = (from as? From.Named)?.name?.ifBlank { null } ?: (from as? From.Named)?.email ?: if (from is From.Draft) "Draft" else "(unknown)"
    val address = (from as? From.Named)?.email
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = if (open) MaterialTheme.colorScheme.surfaceContainerLow else MaterialTheme.colorScheme.surface,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 3.dp).animateContentSize(),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(start = 12.dp, end = 4.dp, top = 12.dp, bottom = if (open) 4.dp else 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Avatar(name, address)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        Spacer(Modifier.width(8.dp))
                        Text(shortDate(email.effectiveDate), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(
                        if (open) "to " + email.toAndCc.joinToString(", ").ifEmpty { "me" } else com.williamsfyi.post.ui.PreviewText.clean(email.preview.preview),
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                if (open && !email.isDraft) IconButton(onClick = onReply) { Icon(Icons.AutoMirrored.Outlined.Reply, "Reply") }
            }
            AnimatedVisibility(open) {
                Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                    Text(longDate(email.effectiveDate), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
                    val attachments = email.attachments
                    // S/MIME (like Sterna): a signed message gets its signature checked; an encrypted one is decrypted here.
                    val smimeSigned = attachments.any { com.williamsfyi.post.smime.SMime.isSigned(it.type) }
                    val smimeEnveloped = attachments.any { com.williamsfyi.post.smime.SMime.isEnveloped(it.type) }
                    var smimeShown by remember(email.id) { mutableStateOf(false) }
                    if (smimeSigned || smimeEnveloped) com.williamsfyi.post.smime.SmimeBox(email.id, address, extras, settings) { smimeShown = it }
                    // OpenKeychain (OpenPGP): mail Autocrypt couldn't open, or with an OpenPGP block in its text.
                    val pgpCtx = LocalContext.current
                    val pgpText = remember(email.id) { email.textBodies.joinToString("\n") }
                    val inlinePgp = remember(pgpText) { com.williamsfyi.post.pgp.OpenPgp.inlineBlock(pgpText) != null }
                    val wantPgp = !smimeShown && remember(email.id) { com.williamsfyi.post.pgp.OpenPgp.enabled(pgpCtx, extras.accountId) } &&
                        (email.encryptionStatus == rs.ltt.android.entity.EncryptionStatus.FAILED || inlinePgp || attachments.any { it.type == "application/pgp-encrypted" })
                    var pgpShown by remember(email.id) { mutableStateOf(false) }
                    if (wantPgp) com.williamsfyi.post.pgp.PgpBox(email.id, if (inlinePgp) pgpText else null, extras, settings) { pgpShown = it }
                    if (!smimeShown && !pgpShown) when (email.encryptionStatus) {
                        rs.ltt.android.entity.EncryptionStatus.CLEARTEXT -> Body(email, extras, settings, address, onTrustSender)
                        else -> EncryptedBody(email, settings, onRetryDecrypt)
                    }
                    attachments.firstOrNull { isInvite(it.type, it.name) }?.let { inv ->
                        Spacer(Modifier.height(8.dp))
                        InviteCard(inv, extras) { onAttachment(inv) }
                    }
                    if (attachments.isNotEmpty()) {
                        Spacer(Modifier.height(12.dp))
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            attachments.forEach { a ->
                                AssistChip(
                                    onClick = { onAttachment(a) },
                                    label = { Text((a.name ?: "Attachment") + (a.size?.let { "  " + humanSize(it) } ?: ""), maxLines = 1) },
                                    leadingIcon = { Icon(if (a.type?.startsWith("image/") == true) Icons.Outlined.Image else Icons.Outlined.AttachFile, null) },
                                )
                            }
                        }
                    }
                    if (email.isDraft) {
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(onClick = onEditDraft) { Text("Edit draft") }
                    } else {
                        Spacer(Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = onReplyAll) { Icon(Icons.AutoMirrored.Outlined.ReplyAll, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Reply all") }
                            OutlinedButton(onClick = onForward) { Icon(Icons.AutoMirrored.Outlined.Forward, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Forward") }
                            IconButton(onClick = onForwardAttachment) { Icon(androidx.compose.material.icons.Icons.Outlined.AttachEmail, "Forward as attachment") }
                        }
                    }
                }
            }
        }
    }
}

/** A message sent end-to-end encrypted: decrypting, decrypted, or not decryptable with this phone's key. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EncryptedBody(email: EmailWithBodies, settings: Settings, onRetry: () -> Unit) {
    val context = LocalContext.current
    val status = email.encryptionStatus
    Row(Modifier.padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Lock, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(6.dp))
        Text("End-to-end encrypted", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    }
    when (status) {
        rs.ltt.android.entity.EncryptionStatus.ENCRYPTED ->
            Box(Modifier.fillMaxWidth().height(64.dp), contentAlignment = Alignment.Center) { LoadingIndicator(Modifier.size(36.dp)) }
        rs.ltt.android.entity.EncryptionStatus.FAILED -> Surface(
            shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(start = 16.dp, top = 12.dp, end = 8.dp, bottom = 4.dp)) {
                Text("This message was encrypted to a key this phone doesn't have. If you made a key backup on another device, restore it in Settings → Encryption.",
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onErrorContainer)
                TextButton(onClick = onRetry, modifier = Modifier.align(Alignment.End)) { Text("Try again") }
            }
        }
        else -> {
            // Decrypted on this phone: the plain text, or the HTML part with web images blocked unless allowed.
            val html = email.bodyPartEntities.orEmpty()
                .filter { it.bodyPartType == rs.ltt.android.entity.EmailBodyPartType.TEXT_BODY && it.type?.startsWith("text/html", ignoreCase = true) == true }
                .mapNotNull { part -> email.bodyValueEntities.orEmpty().firstOrNull { it.partId == part.partId }?.value }
                .joinToString("\n")
            if (html.isNotBlank()) {
                HtmlView(com.williamsfyi.post.data.HtmlBody(html, emptyMap(), false), settings.remoteImages == RemoteImages.ALWAYS, loadInline = { null }, modifier = Modifier.fillMaxWidth(), textZoom = settings.textSize, onLink = { Links.request(context, it, settings.confirmLinks, settings.cleanLinks) })
            } else {
                SelectionContainer { Text(email.textBodies.joinToString("\n\n"), style = MaterialTheme.typography.bodyLarge) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Body(email: EmailWithBodies, extras: JmapExtras, settings: Settings, sender: String?, onTrustSender: (String) -> Unit) {
    val html by produceState<Result<HtmlBody?>?>(null, email.id) { value = runCatching { extras.htmlBody(email.id) } }
    var allowOnce by remember(email.id) { mutableStateOf(false) }
    val trusted = sender != null && sender.lowercase() in settings.trustedSenders
    val allow = settings.remoteImages == RemoteImages.ALWAYS || allowOnce || (trusted && settings.remoteImages != RemoteImages.NEVER)
    val text = email.textBodies.joinToString("\n\n")
    when {
        html == null -> Box(Modifier.fillMaxWidth().height(64.dp), contentAlignment = Alignment.Center) { LoadingIndicator(Modifier.size(36.dp)) }
        html?.getOrNull() != null -> {
            val body = html!!.getOrNull()!!
            if (body.hasRemoteImages && !allow && settings.remoteImages == RemoteImages.ASK) {
                Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                    Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Images from the web are hidden.", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        TextButton(onClick = { allowOnce = true }) { Text("Show") }
                        if (sender != null) TextButton(onClick = { onTrustSender(sender.lowercase()); allowOnce = true }) { Text("Always") }
                    }
                }
            }
            val ctx = LocalContext.current
            // In dark theme, a message can be shown as it was designed (light), like Gmail's "View in light theme".
            val darkUi = MaterialTheme.colorScheme.surface.luminance() < 0.5f
            var light by remember(email.id) { mutableStateOf(false) }
            if (darkUi) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { light = !light }) {
                    Icon(if (light) androidx.compose.material.icons.Icons.Outlined.DarkMode else androidx.compose.material.icons.Icons.Outlined.LightMode, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp)); Text(if (light) "View in dark" else "View in light", style = MaterialTheme.typography.labelMedium)
                }
            }
            val trackers = remember(body.html, settings.blockTrackers) { if (settings.blockTrackers) com.williamsfyi.post.data.Trackers.strip(body.html).blocked else emptyList() }
            if (trackers.isNotEmpty()) {
                var showWho by remember(email.id) { mutableStateOf(false) }
                Surface(onClick = { showWho = !showWho }, shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.tertiaryContainer, modifier = Modifier.padding(bottom = 8.dp)) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(androidx.compose.material.icons.Icons.Outlined.GppGood, null, Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("${trackers.size} tracker${if (trackers.size > 1) "s" else ""} blocked", style = MaterialTheme.typography.labelMedium)
                        }
                        if (showWho) Text(trackers.distinct().joinToString(", "), style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 2.dp))
                    }
                }
            }
            HtmlView(body, allow, forceLight = light, blockTrackers = settings.blockTrackers, loadInline = { cid ->
                body.inline[cid]?.let { part -> runCatching { runBlocking { extras.downloadBytes(part) } }.getOrNull() }
            }, modifier = Modifier.fillMaxWidth().then(if (light) Modifier.clip(RoundedCornerShape(12.dp)).background(Color.White) else Modifier), textZoom = settings.textSize, onLink = { Links.request(ctx, it, settings.confirmLinks, settings.cleanLinks) })
        }
        else -> SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge.let { it.copy(fontSize = it.fontSize * (settings.textSize / 100f), lineHeight = it.lineHeight * (settings.textSize / 100f)) }) }
    }
}

private fun humanSize(bytes: Long): String = when {
    bytes >= 1_000_000 -> "%.1f MB".format(bytes / 1_000_000.0)
    bytes >= 1_000 -> "${bytes / 1_000} KB"
    else -> "$bytes B"
}
