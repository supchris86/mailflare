package com.williamsfyi.post.home

import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.outlined.CleaningServices
import androidx.compose.material.icons.outlined.FilterAlt
import com.williamsfyi.post.keys.Shortcut
import androidx.compose.foundation.background
import androidx.compose.material.icons.outlined.Attachment
import androidx.compose.runtime.collectAsState
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material.icons.outlined.AllInbox
import rs.ltt.android.entity.ThreadOverviewItem
import androidx.compose.material.icons.outlined.PushPin
import android.app.Application
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.FilterChip
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Report
import androidx.compose.material.icons.outlined.Snooze
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.MarkEmailUnread
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import com.williamsfyi.post.i18n.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ListItem
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.asFlow
import androidx.lifecycle.viewmodel.compose.viewModel
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.data.SwipeAction
import com.williamsfyi.post.data.await
import com.williamsfyi.post.data.collectAsPagedState
import com.williamsfyi.post.ui.Avatar
import com.williamsfyi.post.ui.EmptyState
import com.williamsfyi.post.ui.roleIcon
import com.williamsfyi.post.ui.roleName
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import rs.ltt.android.entity.AccountName
import rs.ltt.android.entity.MailboxOverviewItem
import rs.ltt.android.entity.SearchSuggestion
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.android.repository.MailboxRepository
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.ui.model.AbstractQueryViewModel
import rs.ltt.android.ui.model.KeywordQueryViewModel
import rs.ltt.android.ui.model.LttrsViewModel
import rs.ltt.android.ui.model.MailboxQueryViewModel
import rs.ltt.android.ui.model.FilteredQueryViewModel
import rs.ltt.android.ui.model.SearchQueryViewModel
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.KeywordLabel
import rs.ltt.jmap.mua.util.LabelWithCount

/** A message for the inbox's snackbar, like "Sending…  Undo". */
data class AppMessage(val text: String, val actionLabel: String? = null, val onAction: (() -> Unit)? = null)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun HomeScreen(
    accountId: Long,
    settings: Settings,
    onOpenThread: (threadId: String, label: String?) -> Unit,
    onCompose: () -> Unit,
    onSwitchAccount: (Long) -> Unit,
    onAddAccount: () -> Unit,
    onSettings: () -> Unit,
    onPackages: () -> Unit = {},
    onLater: (Boolean) -> Unit = {},
    onAllInboxes: (vip: Boolean) -> Unit = {},
    onFollowUps: () -> Unit = {},
    onAttachments: () -> Unit = {},
    openThread: String? = null,
    onScreener: () -> Unit = {},
    onCleanUp: () -> Unit = {},
    message: AppMessage? = null,
    onMessageShown: () -> Unit = {},
) {
    val app = LocalContext.current.applicationContext as Application
    val lttrs: LttrsViewModel = viewModel(key = "lttrs-$accountId", factory = LttrsViewModel.Factory(app, accountId))
    var view by rememberSaveable(accountId, stateSaver = MailViewSaver) { mutableStateOf<MailView>(MailView.Inbox) }
    var searching by rememberSaveable { mutableStateOf(false) }
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val selection = remember(accountId, view) { mutableStateListOf<String>() }
    // Threads swiped away: hidden at once, until the list catches up or Undo brings them back.
    val swiped = remember(accountId, view) { mutableStateListOf<String>() }
    // One message at a time, gone after ~4s even when Android would keep an action snackbar up.
    suspend fun notice(text: String): SnackbarResult {
        snackbar.currentSnackbarData?.dismiss()
        return kotlinx.coroutines.withTimeoutOrNull(4000) {
            snackbar.showSnackbar(text, actionLabel = "Undo", duration = SnackbarDuration.Indefinite)
        } ?: run { snackbar.currentSnackbarData?.dismiss(); SnackbarResult.Dismissed }
    }
    val requested by HomeRequests.view
    LaunchedEffect(requested) { requested?.let { view = it; HomeRequests.view.value = null } }

    LaunchedEffect(message) {
        val m = message ?: return@LaunchedEffect
        onMessageShown()
        val r = snackbar.showSnackbar(m.text, actionLabel = m.actionLabel, duration = if (m.actionLabel != null) SnackbarDuration.Long else SnackbarDuration.Short)
        if (r == SnackbarResult.ActionPerformed) m.onAction?.invoke()
    }

    BackHandler(enabled = selection.isNotEmpty()) { selection.clear() }
    BackHandler(enabled = selection.isEmpty() && view != MailView.Inbox) { view = MailView.Inbox }

    // Sterna-style quick filters and sort, for folders. They combine; the server filters and sorts.
    var filters by rememberSaveable(accountId, view, stateSaver = ListFiltersSaver) { mutableStateOf(ListFilters()) }

    // The focused inbox (Mailflare's Promotions), like Post for Windows: Focused and Other tabs on the inbox.
    val hasPromotions by remember(accountId) { rs.ltt.android.database.LttrsDatabase.getInstance(app, accountId).threadAndEmailDao().hasPromotions() }.observeAsState(false)
    var focus by rememberSaveable(accountId) { mutableStateOf(FilteredQueryViewModel.FOCUS_FOCUSED) }
    val focusOn = settings.focusedInbox && hasPromotions && (view as? MailView.Mailbox)?.let { it.role == Role.INBOX || it.id == null } == true
    val query: AbstractQueryViewModel = when (val v = view) {
        is MailView.Mailbox -> if (focusOn) {
            viewModel<FilteredQueryViewModel>(
                key = "f-$accountId-${v.id}-$filters-$focus",
                factory = FilteredQueryViewModel.Factory(app, accountId, v.id, filters.unread, filters.starred, filters.attachments, filters.sort, focus),
            )
        } else if (filters.isDefault) {
            viewModel<MailboxQueryViewModel>(key = "mb-$accountId-${v.id}", factory = MailboxQueryViewModel.Factory(app, accountId, v.id))
        } else {
            viewModel<FilteredQueryViewModel>(
                key = "f-$accountId-${v.id}-$filters",
                factory = FilteredQueryViewModel.Factory(app, accountId, v.id, filters.unread, filters.starred, filters.attachments, filters.sort),
            )
        }
        is MailView.Keyword -> viewModel<KeywordQueryViewModel>(key = "kw-$accountId-${v.label.keyword}", factory = KeywordQueryViewModel.Factory(app, accountId, v.label))
        is MailView.Search -> viewModel<SearchQueryViewModel>(key = "s-$accountId-${v.term}", factory = SearchQueryViewModel.Factory(app, accountId, SearchSuggestion.userInput(v.term)))
        MailView.Unread -> viewModel<rs.ltt.android.ui.model.UnreadQueryViewModel>(key = "unread-$accountId", factory = rs.ltt.android.ui.model.UnreadQueryViewModel.Factory(app, accountId))
    }
    // Pinned conversations sit above the inbox (all of the inbox, or the Focused tab).
    val showPins = (view as? MailView.Mailbox)?.let { it.role == Role.INBOX || it.id == null } == true && filters.isDefault && (!focusOn || focus == FilteredQueryViewModel.FOCUS_FOCUSED)
    val pinnedQuery: KeywordQueryViewModel? = if (showPins) viewModel<KeywordQueryViewModel>(
        key = "pin-$accountId", factory = KeywordQueryViewModel.Factory(app, accountId, rs.ltt.jmap.mua.util.PostKeywordLabels.custom(com.williamsfyi.post.data.Pins.KEYWORD)),
    ) else null
    val pinnedPaged = pinnedQuery?.threadOverviewItems?.collectAsPagedState()
    val pinnedItems = pinnedPaged?.let { p -> (0 until minOf(p.size, 20)).mapNotNull { p.peek(it) }.filter { it.anyHasKeyword(com.williamsfyi.post.data.Pins.KEYWORD) } }.orEmpty()
    val pinnedIds = pinnedItems.map { it.threadId }.toSet()

    val repo = remember(accountId) { LttrsRepository(app, accountId) }
    var labelling by remember(accountId) { mutableStateOf<List<String>?>(null) }
    var newLabel by remember(accountId) { mutableStateOf(false) }
    val mailboxes by repo.mailboxes.observeAsState(emptyList())
    val accounts by remember { MainRepository(app).accountNames }.observeAsState(emptyList())
    val account = accounts.firstOrNull { it.id == accountId }
    // Packages (Mailflare accounts): the drawer shows how many arrive today, from the last look.
    val hasPackages by androidx.compose.runtime.produceState(false, accountId) { value = com.williamsfyi.post.packages.Packages.available(app, accountId) }
    val packagesToday = remember(accountId, drawer.isOpen) { com.williamsfyi.post.packages.Packages.arrivingTodayCount(app, accountId) }

    var snoozing by remember { mutableStateOf<List<String>?>(null) }
    snoozing?.let { ids ->
        com.williamsfyi.post.later.LaterSheet("Snooze until", onDismiss = { snoozing = null }) { at ->
            snoozing = null
            val id = com.williamsfyi.post.later.Later.snooze(app, accountId, ids, at)
            selection.clear()
            scope.launch {
                val r = snackbar.showSnackbar("Snoozed until ${com.williamsfyi.post.later.whenText(at)}", actionLabel = "Undo", duration = SnackbarDuration.Short)
                if (r == SnackbarResult.ActionPerformed && id != null) com.williamsfyi.post.later.Later.unsnooze(app, id)
            }
        }
    }
    /** Focused ⇄ Other through Mailflare's Promotions, with "Always" for the sender (like the web app). */
    fun moveFocus(ids: List<String>, toOther: Boolean) {
        scope.launch {
            try {
                Promotions.move(app, accountId, ids, toOther)
                val r = snackbar.showSnackbar(if (toOther) "Moved to Other" else "Moved to Focused", actionLabel = "Always for this sender", duration = SnackbarDuration.Short)
                if (r == SnackbarResult.ActionPerformed) {
                    Promotions.move(app, accountId, ids.take(1), toOther, alwaysForSender = true)
                    snackbar.showSnackbar(if (toOther) "Their mail will go to Other" else "Their mail will go to Focused")
                }
            } catch (e: Exception) {
                snackbar.showSnackbar(e.message ?: "Couldn't move it")
            }
        }
    }
    /** Sterna's Report spam: to Junk (with Undo back to where it was). */
    fun reportSpam(ids: List<String>) {
        val junk = mailboxes.firstOrNull { it.role == Role.JUNK } ?: return
        val current = mailboxes.firstOrNull { (view as? MailView.Mailbox)?.let { v -> if (v.id == null) it.role == Role.INBOX else it.id == v.id } == true }
        val repo = MailboxRepository(app, accountId)
        repo.modifyLabels(ids, listOf(junk), listOfNotNull(current))
        scope.launch {
            val r = notice(if (ids.size == 1) "Reported as spam" else "${ids.size} reported as spam")
            if (r == SnackbarResult.ActionPerformed) repo.modifyLabels(ids, listOfNotNull(current), listOf(junk))
        }
    }

    com.williamsfyi.post.keys.OnShortcut { k ->
        when (k) {
            Shortcut.COMPOSE -> onCompose()
            Shortcut.SEARCH -> searching = true
            Shortcut.INBOX -> view = MailView.Inbox
            Shortcut.ALL_INBOXES -> onAllInboxes(false)
            Shortcut.ATTACHMENTS -> onAttachments()
            Shortcut.BACK -> if (selection.isNotEmpty()) selection.clear() else if (searching) searching = false
            else -> {}
        }
    }

    // How full the mailbox is, for the menu (checked when the menu opens, at most every few minutes).
    var quota by remember(accountId) { mutableStateOf<com.williamsfyi.post.data.JmapExtras.Quota?>(null) }
    var quotaAt by remember(accountId) { mutableStateOf(0L) }
    LaunchedEffect(accountId, drawer.isOpen) {
        if (drawer.isOpen && System.currentTimeMillis() - quotaAt > 5 * 60_000) {
            quotaAt = System.currentTimeMillis()
            quota = com.williamsfyi.post.data.JmapExtras(app, accountId).quota() ?: quota
        }
    }

    fun act(ids: List<String>, action: SwipeAction) {
        if (ids.isEmpty()) return
        if (action == SwipeAction.ARCHIVE || action == SwipeAction.DELETE) swiped.addAll(ids.filter { it !in swiped })
        val role = view.role
        when (action) {
            SwipeAction.ARCHIVE -> {
                if (role == Role.ARCHIVE) lttrs.moveToInbox(ids) else lttrs.archive(ids)
                scope.launch {
                    val r = notice(if (role == Role.ARCHIVE) "Moved to Inbox" else if (ids.size == 1) "Archived" else "${ids.size} archived")
                    if (r == SnackbarResult.ActionPerformed) { swiped.removeAll(ids); if (role == Role.ARCHIVE) lttrs.archive(ids) else lttrs.moveToInbox(ids) }
                }
            }
            SwipeAction.DELETE -> scope.launch {
                val work = runCatching { lttrs.moveToTrash(ids).await() }.getOrNull()
                val r = notice(if (ids.size == 1) "Moved to Trash" else "${ids.size} moved to Trash")
                if (r == SnackbarResult.ActionPerformed) swiped.removeAll(ids)
                if (r == SnackbarResult.ActionPerformed && work != null) {
                    val info = runCatching { work.asFlow().filterNotNull().first() }.getOrNull()
                    if (info != null) lttrs.cancelMoveToTrash(info, ids)
                }
            }
            SwipeAction.READ_UNREAD -> {
                // Read when any is unread, like Gmail's toggle
                lttrs.markRead(ids)
            }
            SwipeAction.STAR -> lttrs.addFlag(ids)
            SwipeAction.NONE -> Unit
        }
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        gesturesEnabled = selection.isEmpty(),
        drawerContent = {
            MailDrawer(
                account = account, accounts = accounts, mailboxes = mailboxes, current = view,
                onSelect = { v -> view = v; selection.clear(); scope.launch { drawer.close() } },
                onSwitchAccount = { id -> scope.launch { drawer.close() }; onSwitchAccount(id) },
                onAllInboxes = { vip -> scope.launch { drawer.close() }; onAllInboxes(vip) },
                onFollowUps = { scope.launch { drawer.close() }; onFollowUps() },
                onAttachments = { scope.launch { drawer.close() }; onAttachments() },
                onScreener = { scope.launch { drawer.close() }; onScreener() },
                onCleanUp = { scope.launch { drawer.close() }; onCleanUp() },
                quota = quota,
                onAddAccount = { scope.launch { drawer.close() }; onAddAccount() },
                onSettings = { scope.launch { drawer.close() }; onSettings() },
                onPackages = if (hasPackages) ({ scope.launch { drawer.close() }; onPackages() }) else null,
                packagesToday = packagesToday,
                onLater = { scheduled -> scope.launch { drawer.close() }; onLater(scheduled) },
                onNewLabel = { scope.launch { drawer.close() }; newLabel = true },
            )
        },
    ) {
        val listState = rememberLazyListState()
        Scaffold(
            topBar = {
                if (selection.isNotEmpty()) {
                    SelectionBar(
                        count = selection.size, role = view.role,
                        onClose = { selection.clear() },
                        onArchive = { act(selection.toList(), SwipeAction.ARCHIVE); selection.clear() },
                        onDelete = { act(selection.toList(), SwipeAction.DELETE); selection.clear() },
                        onRead = { lttrs.markRead(selection.toList()); selection.clear() },
                        onUnread = { lttrs.markUnread(selection.toList()); selection.clear() },
                        onStar = { lttrs.addFlag(selection.toList()); selection.clear() },
                        onMove = { target ->
                            val current = mailboxes.firstOrNull { (view as? MailView.Mailbox)?.let { v -> if (v.id == null) it.role == Role.INBOX else it.id == v.id } == true }
                            MailboxRepository(app, accountId).modifyLabels(selection.toList(), listOf(target), listOfNotNull(current))
                            scope.launch { snackbar.showSnackbar("Moved to ${roleName(target.role, target.name)}") }
                            selection.clear()
                        },
                        onLabel = { labelling = selection.toList() },
                        mailboxes = mailboxes,
                        onSnooze = { snoozing = selection.toList() },
                        onFocusMove = if (focusOn) ({ moveFocus(selection.toList(), focus != FilteredQueryViewModel.FOCUS_OTHER); selection.clear() }) else null,
                        focusMoveLabel = if (focus == FilteredQueryViewModel.FOCUS_OTHER) "Move to Focused" else "Move to Other",
                        onSpam = if (view.role != Role.JUNK && mailboxes.any { it.role == Role.JUNK }) ({ reportSpam(selection.toList()); selection.clear() }) else null,
                        onPin = {
                            val ids = selection.toList()
                            val unpin = ids.isNotEmpty() && ids.all { it in pinnedIds }
                            com.williamsfyi.post.data.Pins.set(app, accountId, ids, !unpin)
                            scope.launch { snackbar.showSnackbar(if (unpin) "Unpinned" else if (ids.size == 1) "Pinned to the top" else "${ids.size} pinned to the top") }
                            pinnedQuery?.onRefresh()
                            selection.clear()
                        },
                        pinLabel = if (selection.isNotEmpty() && selection.all { it in pinnedIds }) "Unpin" else "Pin to top",
                    )
                } else {
                    Column {
                        InboxTopBar(
                            title = view.title, account = account, accounts = accounts,
                            filters = filters, filterable = view is MailView.Mailbox,
                            onFilters = { filters = it },
                            onMenu = { scope.launch { drawer.open() } },
                            onSearch = { searching = true },
                            onSwitchAccount = onSwitchAccount, onAddAccount = onAddAccount,
                            onRefresh = { query.onRefresh() },
                            onMarkAllRead = {
                                val ids = query.threadOverviewItems.value?.mapNotNull { it?.threadId }.orEmpty()
                                if (ids.isNotEmpty()) lttrs.markRead(ids)
                            },
                            onSettings = onSettings,
                        )
                        if (view is MailView.Mailbox && !filters.isDefault) FilterChips(filters) { filters = it }
                        if (focusOn) androidx.compose.material3.PrimaryTabRow(selectedTabIndex = if (focus == FilteredQueryViewModel.FOCUS_OTHER) 1 else 0) {
                            androidx.compose.material3.Tab(selected = focus == FilteredQueryViewModel.FOCUS_FOCUSED, onClick = { focus = FilteredQueryViewModel.FOCUS_FOCUSED; selection.clear() }, text = { Text("Focused") })
                            androidx.compose.material3.Tab(selected = focus == FilteredQueryViewModel.FOCUS_OTHER, onClick = { focus = FilteredQueryViewModel.FOCUS_OTHER; selection.clear() }, text = { Text("Other") })
                        }
                    }
                }
            },
            floatingActionButton = {
                if (selection.isEmpty()) {
                    ExtendedFloatingActionButton(
                        onClick = onCompose,
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        icon = { Icon(Icons.Outlined.Edit, null) }, text = { Text("Compose") },
                    )
                }
            },
            snackbarHost = { SnackbarHost(snackbar) },
        ) { padding ->
            ThreadList(
                query = query, view = view, settings = settings, listState = listState,
                padding = padding, selection = selection, swiped = swiped, pinned = pinnedItems,
                onOpen = { id -> onOpenThread(id, (view as? MailView.Mailbox)?.id ?: (view as? MailView.Keyword)?.label?.keyword) },
                onStar = { id, on -> lttrs.toggleFlagged(id, on) },
                onSwipe = { id, action -> act(listOf(id), action) },
                onEmpty = { action ->
                    // Empty trash with Undo: it's emptied when the message goes away without Undo.
                    scope.launch {
                        val r = notice("Emptying ${roleName(action.role, null)}")
                        if (r != SnackbarResult.ActionPerformed) lttrs.executeEmptyMailboxAction(action)
                    }
                },
                accountId = accountId,
                current = openThread,
                onScreener = onScreener,
                labelNames = remember(mailboxes) { mailboxes.labelsOnly().filter { it.id != null }.associate { it.id!! to (it.name ?: "") } },
            )
        }
    }

    labelling?.let { ids ->
        LabelSheet(
            accountId = accountId, threadIds = ids, mailboxes = mailboxes,
            onDismiss = { labelling = null },
            onDone = { message -> labelling = null; selection.clear(); if (message.isNotEmpty()) scope.launch { snackbar.showSnackbar(message) } },
        )
    }
    if (newLabel) {
        NewLabelDialog(
            accountId = accountId,
            onDismiss = { newLabel = false },
            onCreated = { name -> newLabel = false; scope.launch { snackbar.showSnackbar("Made the label $name") } },
            onError = { message -> scope.launch { snackbar.showSnackbar(message) } },
        )
    }

    if (searching) {
        SearchSheet(
            query = query,
            onDismiss = { searching = false },
            onSearch = { term ->
                searching = false
                if (term.isNotBlank()) {
                    lttrs.insertSearchSuggestion(SearchSuggestion.userInput(term.trim()))
                    view = MailView.Search(term.trim())
                }
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ThreadList(
    query: AbstractQueryViewModel,
    view: MailView,
    settings: Settings,
    listState: LazyListState,
    padding: PaddingValues,
    selection: MutableList<String>,
    swiped: List<String>,
    pinned: List<ThreadOverviewItem> = emptyList(),
    onOpen: (String) -> Unit,
    onStar: (String, Boolean) -> Unit,
    onSwipe: (String, SwipeAction) -> Unit,
    onEmpty: (rs.ltt.android.ui.EmptyMailboxAction) -> Unit,
    labelNames: Map<String, String> = emptyMap(),
    accountId: Long = 0,
    current: String? = null,
    onScreener: () -> Unit = {},
) {
    val items = query.threadOverviewItems.collectAsPagedState()
    var cursor by remember(query) { mutableStateOf(-1) }
    val listScope = rememberCoroutineScope()
    com.williamsfyi.post.keys.OnShortcut { k ->
        fun at(i: Int) = if (i in 0 until items.size) items.peek(i) else null
        val current = at(cursor)
        when (k) {
            Shortcut.NEXT, Shortcut.PREVIOUS -> {
                var i = cursor
                do { i += if (k == Shortcut.NEXT) 1 else -1 } while (i in 0 until items.size && (at(i) == null || at(i)!!.threadId in swiped))
                if (i in 0 until items.size) {
                    cursor = i
                    // Header row first, then pinned rows.
                    val offset = 1 + if (pinned.isNotEmpty()) pinned.size + 1 else 0
                    listScope.launch { listState.animateScrollToItem(maxOf(0, i + offset - 2)) }
                }
            }
            Shortcut.OPEN -> current?.let { onOpen(it.threadId) }
            Shortcut.ARCHIVE -> (selection.toList().ifEmpty { listOfNotNull(current?.threadId) }).forEach { onSwipe(it, SwipeAction.ARCHIVE) }
            Shortcut.DELETE -> (selection.toList().ifEmpty { listOfNotNull(current?.threadId) }).forEach { onSwipe(it, SwipeAction.DELETE) }
            Shortcut.STAR -> current?.let { onStar(it.threadId, !it.showAsFlagged()) }
            Shortcut.SELECT -> current?.let { if (it.threadId in selection) selection.remove(it.threadId) else selection.add(it.threadId) }
            Shortcut.UNREAD -> current?.takeIf { it.everyHasSeenKeyword() }?.let { onSwipe(it.threadId, SwipeAction.READ_UNREAD) }
            Shortcut.READ -> current?.takeIf { !it.everyHasSeenKeyword() }?.let { onSwipe(it.threadId, SwipeAction.READ_UNREAD) }
            else -> {}
        }
    }
    val ctxN = LocalContext.current.applicationContext
    // The Screener: new senders' conversations wait there instead of the inbox.
    val screenChanges by com.williamsfyi.post.data.Screener.changes.collectAsState()
    val screening = remember(accountId, screenChanges) { view == MailView.Inbox && com.williamsfyi.post.data.Screener.enabled(ctxN, accountId) }
    val allowedSenders = remember(accountId, screenChanges) { com.williamsfyi.post.data.Screener.allowed(ctxN, accountId) }
    val blockedSenders = remember(accountId, screenChanges) { com.williamsfyi.post.data.Quiet.blocked(ctxN, accountId) }
    fun waitingSender(t: ThreadOverviewItem): String? {
        if (!screening) return null
        val last = t.emails.orEmpty().filterNotNull().maxByOrNull { it.receivedAt ?: java.time.Instant.EPOCH } ?: return null
        val from = last.emailAddresses.orEmpty().firstOrNull { it.type == rs.ltt.android.entity.EmailAddressType.FROM }?.email?.lowercase() ?: return null
        return from.takeIf { it !in allowedSenders && it !in blockedSenders }
    }
    var mine by remember(accountId) { mutableStateOf(emptySet<String>()) }
    LaunchedEffect(accountId, settings.nudges) {
        if (settings.nudges && view == MailView.Inbox) mine = runCatching {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                rs.ltt.android.database.LttrsDatabase.getInstance(ctxN, accountId).identityDao().getIdentities(accountId).mapNotNull { it.email?.lowercase() }.toSet()
            }
        }.getOrDefault(emptySet())
    }
    val refreshing by query.isRefreshing.observeAsState(false)
    val paging by query.isRunningPagingRequest.observeAsState(false)
    val emptyAction by query.emptyMailboxAction.observeAsState()
    // At the bottom with nothing loading: ask for the next page again. Paging asks only once per list,
    // so a page that failed or arrived mid-refresh would otherwise leave the end of the list stuck.
    // A few tries per list length, so the true end of a mailbox doesn't keep asking.
    val currentPaging by androidx.compose.runtime.rememberUpdatedState(paging || refreshing)
    val currentSize by androidx.compose.runtime.rememberUpdatedState(items.size)
    LaunchedEffect(query, listState) {
        var triedAt = -1
        var tries = 0
        androidx.compose.runtime.snapshotFlow {
            val last = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1
            val size = currentSize
            // The list has a header row before the conversations.
            // Only once scrolled: a short list that fits on screen has nothing more to fetch.
            Triple(size > 0 && listState.canScrollBackward && last >= size - 2, size, currentPaging)
        }.collect { (atEnd, size, busy) ->
            if (!atEnd || busy) return@collect
            if (size != triedAt) { triedAt = size; tries = 0 }
            if (tries >= 3) return@collect
            kotlinx.coroutines.delay(1500)
            if (!currentPaging && currentSize == size) { tries++; query.loadMore() }
        }
    }
    val state = rememberPullToRefreshState()
    // The spinner is for a pull: syncs Post starts itself (after an archive or delete, or new mail) run quietly.
    var pulled by remember(query) { mutableStateOf(false) }
    LaunchedEffect(refreshing) { if (!refreshing) pulled = false }
    val showSpinner = pulled && refreshing
    Column(Modifier.fillMaxSize().padding(padding)) {
    com.williamsfyi.post.ui.OfflineBanner()
    PullToRefreshBox(
        isRefreshing = showSpinner, onRefresh = { pulled = true; query.onRefresh() }, state = state,
        modifier = Modifier.fillMaxWidth().weight(1f),
        indicator = {
            PullToRefreshDefaults.LoadingIndicator(state = state, isRefreshing = showSpinner, modifier = Modifier.align(Alignment.TopCenter))
        },
    ) {
        if (items.list != null && items.size == 0 && !refreshing) {
            when (view) {
                is MailView.Search -> EmptyState(Icons.Outlined.SearchOff, "No results", "Nothing matched “${view.term}”.")
                else -> EmptyState(roleIcon(view.role), if (view.role == Role.INBOX) "You're all caught up" else "Nothing in ${view.title}",
                    if (view.role == Role.INBOX) "New mail will show up here." else null)
            }
        } else {
            LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                item(key = "header") {
                    Column {
                        if (screening) {
                            val waiting = (0 until minOf(items.size, 300)).mapNotNull { items.peek(it)?.let(::waitingSender) }.distinct()
                            if (waiting.isNotEmpty()) ScreenerCard(waiting.size, onScreener)
                        }
                        if (settings.nudges && view == MailView.Inbox && mine.isNotEmpty()) {
                            val loaded = (0 until minOf(items.size, 150)).mapNotNull { items.peek(it) }
                            NudgesCard(loaded, mine, onOpen)
                        }
                        emptyAction?.let { action ->
                            Surface(
                                color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = RoundedCornerShape(20.dp),
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                            ) {
                                Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        "Messages in ${roleName(action.role, null)} are kept until you empty it.",
                                        style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f),
                                    )
                                    TextButton(onClick = { onEmpty(action) }) { Text("Empty now") }
                                }
                            }
                        }
                    }
                }
                if (pinned.isNotEmpty()) {
                    item(key = "pinned-header") { PinHeader("Pinned") }
                    items(pinned.size, key = { "pin:" + pinned[it].threadId }) { i ->
                        val item = pinned[i]
                        ThreadRow(
                            item = item,
                            selected = item.threadId in selection,
                            hidden = item.threadId in swiped,
                            selectionMode = selection.isNotEmpty(),
                            swipeStart = settings.swipeLeft,
                            swipeEnd = settings.swipeRight,
                            onOpen = { onOpen(item.threadId) },
                            onToggleSelect = { if (item.threadId in selection) selection.remove(item.threadId) else selection.add(item.threadId) },
                            onToggleStar = { onStar(item.threadId, !item.showAsFlagged()) },
                            onSwipe = { a -> onSwipe(item.threadId, a) },
                        )
                    }
                    item(key = "pinned-rest") { PinHeader("Everything else") }
                }
                val pinnedSet = pinned.map { it.threadId }.toSet()
                items(
                    count = items.size,
                    key = { i -> items.peek(i)?.threadId ?: "placeholder-$i" },
                ) { i ->
                    val item = items[i]
                    if (item != null && (item.threadId in pinnedSet || waitingSender(item) != null)) {
                        // Shown in Pinned above, or waiting in the Screener.
                    } else if (item == null) {
                        Box(Modifier.fillMaxWidth().height(88.dp))
                    } else Box {
                        ThreadRow(
                            item = item,
                            selected = item.threadId in selection,
                            hidden = item.threadId in swiped,
                            selectionMode = selection.isNotEmpty(),
                            swipeStart = settings.swipeLeft,
                            swipeEnd = settings.swipeRight,
                            onOpen = { onOpen(item.threadId) },
                            onToggleSelect = { if (item.threadId in selection) selection.remove(item.threadId) else selection.add(item.threadId) },
                            onToggleStar = { onStar(item.threadId, !item.showAsFlagged()) },
                            onSwipe = { a -> onSwipe(item.threadId, a) },
                            // The labels on the conversation, leaving out the one being viewed.
                            labels = item.mailboxIds.mapNotNull { id -> labelNames[id]?.takeIf { id != (view as? MailView.Mailbox)?.id } }.sorted(),
                        )
                        // The keyboard's place in the list (j and k).
                        if (cursor == i || item.threadId == current) Box(Modifier.align(Alignment.CenterStart).padding(start = 2.dp).width(4.dp).height(48.dp).background(MaterialTheme.colorScheme.primary, RoundedCornerShape(2.dp)))
                    }
                }
                if (paging) item(key = "paging") {
                    Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { LoadingIndicator(Modifier.size(40.dp)) }
                }
            }
        }
    }
    }
}

@Composable
private fun SearchPill(title: String, account: AccountName?, onMenu: () -> Unit, onSearch: () -> Unit, onAccount: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = CircleShape,
        modifier = Modifier.statusBarsPadding().fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).height(56.dp).clickable(onClick = onSearch),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 4.dp)) {
            IconButton(onClick = onMenu) { Icon(Icons.Outlined.Menu, "Open menu") }
            Text(title, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            IconButton(onClick = onAccount) { com.williamsfyi.post.ui.AccountAvatar(account?.id, account?.name, size = 32.dp) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SelectionBar(
    count: Int, role: Role?, mailboxes: List<MailboxOverviewItem>,
    onClose: () -> Unit, onArchive: () -> Unit, onDelete: () -> Unit, onRead: () -> Unit,
    onUnread: () -> Unit, onStar: () -> Unit, onMove: (MailboxOverviewItem) -> Unit, onLabel: () -> Unit,
    onSnooze: () -> Unit = {}, onSpam: (() -> Unit)? = null,
    onFocusMove: (() -> Unit)? = null, focusMoveLabel: String = "",
    onPin: (() -> Unit)? = null, pinLabel: String = "Pin to top",
) {
    var menu by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    TopAppBar(
        title = { Text("$count") },
        navigationIcon = { IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, "Clear selection") } },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        actions = {
            IconButton(onClick = onArchive) { Icon(if (role == Role.ARCHIVE) Icons.Outlined.Inbox else Icons.Outlined.Archive, if (role == Role.ARCHIVE) "Move to Inbox" else "Archive") }
            IconButton(onClick = onDelete) { Icon(Icons.Outlined.Delete, "Delete") }
            IconButton(onClick = onRead) { Icon(Icons.Outlined.MarkEmailRead, "Mark read") }
            IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
            DropdownMenu(menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Mark unread") }, leadingIcon = { Icon(Icons.Outlined.MarkEmailUnread, null) }, onClick = { menu = false; onUnread() })
                if (onPin != null) DropdownMenuItem(text = { Text(pinLabel) }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.PushPin, null) }, onClick = { menu = false; onPin() })
                DropdownMenuItem(text = { Text("Add star") }, leadingIcon = { Icon(Icons.Outlined.StarOutline, null) }, onClick = { menu = false; onStar() })
                DropdownMenuItem(text = { Text("Labels") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Label, null) }, onClick = { menu = false; onLabel() })
                DropdownMenuItem(text = { Text("Move to") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, null) }, onClick = { menu = false; moving = true })
                DropdownMenuItem(text = { Text("Snooze") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Snooze, null) }, onClick = { menu = false; onSnooze() })
                if (onFocusMove != null) DropdownMenuItem(text = { Text(focusMoveLabel) }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.SwapVert, null) }, onClick = { menu = false; onFocusMove() })
                if (onSpam != null) DropdownMenuItem(text = { Text("Report spam") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Report, null) }, onClick = { menu = false; onSpam() })
            }
        },
    )
    if (moving) {
        ModalBottomSheet(onDismissRequest = { moving = false }) {
            Text("Move to", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                mailboxes.filter { it.role != null && it.role != Role.DRAFTS && it.role != Role.SENT && it.role != Role.IMPORTANT }.forEach { mb ->
                    ListItem(
                        headlineContent = { Text(roleName(mb.role, mb.name)) },
                        leadingContent = { Icon(roleIcon(mb.role), null) },
                        modifier = Modifier.clickable { moving = false; onMove(mb) },
                    )
                }
            }
        }
    }
}

@Composable
private fun MailDrawer(
    account: AccountName?, accounts: List<AccountName>, mailboxes: List<MailboxOverviewItem>, current: MailView,
    onSelect: (MailView) -> Unit, onSwitchAccount: (Long) -> Unit, onAddAccount: () -> Unit, onSettings: () -> Unit,
    onNewLabel: () -> Unit, onPackages: (() -> Unit)? = null, packagesToday: Int = 0,
    onLater: (Boolean) -> Unit = {},
    onAllInboxes: (Boolean) -> Unit = {},
    onFollowUps: () -> Unit = {},
    onAttachments: () -> Unit = {},
    onScreener: () -> Unit = {},
    onCleanUp: () -> Unit = {},
    quota: com.williamsfyi.post.data.JmapExtras.Quota? = null,
) {
    var showAccounts by remember { mutableStateOf(false) }
    val ctx0 = LocalContext.current.applicationContext
    val followUps by remember { com.williamsfyi.post.later.FollowUps.flow(ctx0) }.collectAsState()
    ModalDrawerSheet(modifier = Modifier.width(304.dp)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 12.dp)) {
            Text(
                "Post", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, top = 20.dp, bottom = 8.dp),
            )
            Surface(
                shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp).clickable { showAccounts = !showAccounts },
            ) {
                Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    com.williamsfyi.post.ui.AccountAvatar(account?.id, account?.name, size = 36.dp)
                    Spacer(Modifier.size(12.dp))
                    Text(account?.name ?: "", style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Text(if (showAccounts) "▲" else "▼", style = MaterialTheme.typography.labelSmall)
                }
            }
            AnimatedVisibility(showAccounts, enter = fadeIn(), exit = fadeOut()) {
                Column {
                    accounts.filter { it.id != account?.id }.forEach { a ->
                        NavigationDrawerItem(
                            label = { Text(a.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            icon = { com.williamsfyi.post.ui.AccountAvatar(a.id, a.name, size = 28.dp) },
                            selected = false, onClick = { onSwitchAccount(a.id) },
                        )
                    }
                    NavigationDrawerItem(label = { Text("Add another account") }, icon = { Icon(Icons.Outlined.Add, null) }, selected = false, onClick = onAddAccount)
                    HorizontalDivider(Modifier.padding(vertical = 8.dp))
                }
            }
            Spacer(Modifier.height(8.dp))
            // Across accounts: every inbox together, and mail from VIPs (Sterna, Apple Mail).
            if (accounts.size > 1) NavigationDrawerItem(label = { Text("All inboxes") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.AllInbox, null) },
                selected = false, onClick = { onAllInboxes(false) })
            NavigationDrawerItem(label = { Text("VIPs") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.StarBorder, null) },
                selected = false, onClick = { onAllInboxes(true) })
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            val labels = remember(mailboxes) { rs.ltt.jmap.mua.util.LabelUtil.fillUpAndSort(mailboxes) }
            // Inbox, Starred, Sent… first, then the account's own labels under a heading, like Gmail.
            // Mailflare's per-address mailbox holds Inbox, Sent… itself: it is the account, not a label.
            val containers = remember(mailboxes) { mailboxes.containerIds() }
            val top = labels.filter { it.role != null || it !is MailboxOverviewItem }
            val starredAt = top.indexOfFirst { (it as? rs.ltt.jmap.mua.util.KeywordLabel)?.keyword == "\$flagged" }.let { if (it < 0) 0 else it }
            top.forEachIndexed { i, label ->
                DrawerLabel(label, current, onSelect)
                // Snoozed and Scheduled sit under Starred, like Gmail.
                if (i == starredAt) {
                    NavigationDrawerItem(label = { Text("Unread") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.MarkEmailUnread, null) },
                        badge = { mailboxes.filter { it.role != Role.TRASH && it.role != Role.JUNK }.sumOf { it.unreadThreads ?: 0 }.takeIf { it > 0 }?.let { Text(if (it > 999) "999+" else "$it") } },
                        selected = current == MailView.Unread, onClick = { onSelect(MailView.Unread) })
                    NavigationDrawerItem(label = { Text("Snoozed") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.Snooze, null) }, selected = false, onClick = { onLater(false) })
                    NavigationDrawerItem(label = { Text("Scheduled") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.Schedule, null) }, selected = false, onClick = { onLater(true) })
                    NavigationDrawerItem(label = { Text("Follow-ups") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.NotificationsActive, null) },
                        badge = { followUps.count { it.due }.takeIf { it > 0 }?.let { Text("$it") } },
                        selected = false, onClick = onFollowUps)
                    NavigationDrawerItem(label = { Text("Screener") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.FilterAlt, null) }, selected = false, onClick = onScreener)
                    NavigationDrawerItem(label = { Text("Clean up") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.CleaningServices, null) }, selected = false, onClick = onCleanUp)
                    NavigationDrawerItem(label = { Text("Attachments") }, icon = { Icon(androidx.compose.material.icons.Icons.Outlined.Attachment, null) }, selected = false, onClick = onAttachments)
                }
            }
            Text(
                "Labels", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp),
            )
            labels.filter { it is MailboxOverviewItem && it.isLabel(containers) }.forEach { label -> DrawerLabel(label, current, onSelect) }
            NavigationDrawerItem(label = { Text("New label") }, icon = { Icon(Icons.Outlined.Add, null) }, selected = false, onClick = onNewLabel)
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            if (onPackages != null) NavigationDrawerItem(
                label = { Text("Packages") },
                icon = { Icon(androidx.compose.material.icons.Icons.Outlined.LocalShipping, null) },
                badge = { if (packagesToday > 0) Text("$packagesToday today", fontWeight = FontWeight.Bold) },
                selected = false, onClick = onPackages,
            )
            NavigationDrawerItem(label = { Text("Settings") }, icon = { Icon(Icons.Outlined.Settings, null) }, selected = false, onClick = onSettings)
            quota?.let { QuotaMeter(it) }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun DrawerLabel(label: LabelWithCount, current: MailView, onSelect: (MailView) -> Unit) {
    val target: MailView = when (label) {
        is MailboxOverviewItem -> if (label.role == Role.INBOX) MailView.Inbox else MailView.Mailbox(label.id, roleName(label.role, label.name), label.role)
        is KeywordLabel -> MailView.Keyword(label)
        else -> return
    }
    val selected = when {
        target == MailView.Inbox -> current == MailView.Inbox
        target is MailView.Mailbox && current is MailView.Mailbox -> target.id == current.id
        target is MailView.Keyword && current is MailView.Keyword -> target.label.keyword == current.label.keyword
        else -> false
    }
    val count = label.count ?: 0
    NavigationDrawerItem(
        label = { Text(target.title) },
        icon = { Icon(if (label.role == null && label is MailboxOverviewItem) Icons.AutoMirrored.Outlined.Label else roleIcon(label.role), null) },
        badge = { if (count > 0) Text(if (count > 999) "999+" else "$count", fontWeight = FontWeight.Bold) },
        selected = selected, onClick = { onSelect(target) },
        colors = NavigationDrawerItemDefaults.colors(),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchSheet(query: AbstractQueryViewModel, onDismiss: () -> Unit, onSearch: (String) -> Unit) {
    val term by query.searchQueryLiveData.observeAsState("")
    val suggestions by query.searchSuggestions.observeAsState(emptyList())
    LaunchedEffect(Unit) { query.setSearchEnabled(true) }
    ModalBottomSheet(onDismissRequest = { query.setSearchEnabled(false); onDismiss() }, sheetGesturesEnabled = true) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp)) {
            androidx.compose.material3.OutlinedTextField(
                value = term.orEmpty(), onValueChange = { query.searchQueryLiveData.value = it },
                placeholder = { Text("Search in mail") }, singleLine = true,
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                trailingIcon = { if (!term.isNullOrEmpty()) IconButton(onClick = { query.searchQueryLiveData.value = "" }) { Icon(Icons.Outlined.Close, "Clear") } },
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Search),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { onSearch(term.orEmpty()) }),
                shape = CircleShape,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
            SearchChips(term.orEmpty()) { query.searchQueryLiveData.value = it }
            Spacer(Modifier.height(4.dp))
            suggestions.take(8).forEach { s ->
                ListItem(
                    headlineContent = { Text(s.value) },
                    leadingContent = { Icon(Icons.Outlined.Search, null) },
                    modifier = Modifier.clickable { onSearch(s.value) },
                )
            }
            Text(
                "Tip: search matches senders, recipients, subjects and text. Chips add from:, to:, subject:, has:attachment and after:/before: dates.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

/** Sterna-style filter chips; each adds an operator that SearchOperators understands. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchChips(term: String, onChange: (String) -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    fun has(op: String) = Regex("(?i)\\b" + op + ":").containsMatchIn(term)
    fun add(token: String) = onChange((term.trimEnd() + " " + token).trimStart())
    fun drop(op: String) = onChange(term.replace(Regex("(?i)\\s*\\b" + op + ":(\"[^\"]*\"|\\S*)"), "").trim())
    var dates by remember { mutableStateOf(false) }
    androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("from" to "From", "to" to "To", "subject" to "Subject").forEach { (op, label) ->
            item { FilterChip(selected = has(op), onClick = { if (has(op)) drop(op) else add("$op:") }, label = { Text(label) }) }
        }
        item { FilterChip(selected = has("has"), onClick = { if (has("has")) drop("has") else add("has:attachment") }, label = { Text("Attachments") }) }
        item {
            Box {
                FilterChip(selected = has("after") || has("before"), onClick = { if (has("after") || has("before")) { drop("after"); drop("before") } else dates = true }, label = { Text("Date") })
                DropdownMenu(dates, onDismissRequest = { dates = false }) {
                    val today = java.time.LocalDate.now()
                    listOf("Last 7 days" to 7L, "Last 30 days" to 30L, "Last year" to 365L).forEach { (label, days) ->
                        DropdownMenuItem(text = { Text(label) }, onClick = { dates = false; add("after:" + today.minusDays(days)) })
                    }
                    DropdownMenuItem(text = { Text("After a date…") }, onClick = {
                        dates = false
                        android.app.DatePickerDialog(ctx, { _, y, m, d -> add("after:" + java.time.LocalDate.of(y, m + 1, d)) }, today.year, today.monthValue - 1, today.dayOfMonth).show()
                    })
                    DropdownMenuItem(text = { Text("Before a date…") }, onClick = {
                        dates = false
                        android.app.DatePickerDialog(ctx, { _, y, m, d -> add("before:" + java.time.LocalDate.of(y, m + 1, d)) }, today.year, today.monthValue - 1, today.dayOfMonth).show()
                    })
                }
            }
        }
    }
}

/** Saves the current folder across rotations. Keyword views fall back to the inbox. */
private val MailViewSaver = androidx.compose.runtime.saveable.Saver<MailView, List<String?>>(
    save = { v ->
        when (v) {
            is MailView.Mailbox -> listOf("m", v.id, v.title, v.role?.name)
            is MailView.Search -> listOf("s", v.term)
            is MailView.Keyword -> listOf("k", v.label.keyword)
            MailView.Unread -> listOf("u")
        }
    },
    restore = { l ->
        when (l.firstOrNull()) {
            "m" -> MailView.Mailbox(l[1], l[2] ?: "", l[3]?.let { runCatching { Role.valueOf(it) }.getOrNull() })
            "s" -> MailView.Search(l[1] ?: "")
            "k" -> l[1]?.let { MailView.Keyword(KeywordLabel.of(it)) } ?: MailView.Inbox
            "u" -> MailView.Unread
            else -> MailView.Inbox
        }
    },
)



@Composable
private fun PinHeader(text: String) {
    Row(Modifier.padding(start = 20.dp, top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (text == "Pinned") Icon(androidx.compose.material.icons.Icons.Outlined.PushPin, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
        Text(text, style = MaterialTheme.typography.labelLarge, color = if (text == "Pinned") MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = if (text == "Pinned") 6.dp else 0.dp))
    }
}


/** "N new senders want to reach you", at the top of the inbox while the Screener holds their mail. */
@Composable
private fun ScreenerCard(count: Int, onOpen: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(onClick = onOpen, shape = RoundedCornerShape(24.dp), color = cs.secondaryContainer, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).clip(androidx.compose.foundation.shape.CircleShape).background(cs.secondary), contentAlignment = Alignment.Center) {
                Icon(androidx.compose.material.icons.Icons.Outlined.FilterAlt, null, Modifier.size(20.dp), tint = cs.onSecondary)
            }
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text(if (count == 1) "1 new sender wants to reach you" else "$count new senders want to reach you", fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold, color = cs.onSecondaryContainer)
                Text("Waiting in the Screener", style = MaterialTheme.typography.bodySmall, color = cs.onSecondaryContainer.copy(alpha = 0.75f))
            }
            Text("Review", style = MaterialTheme.typography.labelLarge, color = cs.secondary, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
        }
    }
}


private fun bytesText(b: Long): String = when {
    b >= 1L shl 30 -> "%.1f GB".format(b / (1L shl 30).toDouble())
    b >= 1L shl 20 -> "%.0f MB".format(b / (1L shl 20).toDouble())
    else -> "${maxOf(1, b / 1024)} KB"
}

/** Storage: "2.1 GB of 15 GB used", with a bar that turns amber, then red, as it fills. */
@Composable
private fun QuotaMeter(q: com.williamsfyi.post.data.JmapExtras.Quota) {
    if (q.limit <= 0) return
    val f = (q.used.toFloat() / q.limit).coerceIn(0f, 1f)
    val cs = MaterialTheme.colorScheme
    val color = when { f >= 0.95f -> cs.error; f >= 0.8f -> androidx.compose.ui.graphics.Color(0xFFF59E0B); else -> cs.primary }
    Column(Modifier.fillMaxWidth().padding(horizontal = 28.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(androidx.compose.material.icons.Icons.Outlined.Cloud, null, Modifier.size(18.dp), tint = cs.onSurfaceVariant)
            Text("Storage", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(start = 8.dp).weight(1f))
            Text("${(f * 100).toInt()}%", style = MaterialTheme.typography.labelMedium, color = color, fontWeight = FontWeight.Bold)
        }
        androidx.compose.material3.LinearProgressIndicator(
            progress = { f }, color = color, trackColor = cs.surfaceContainerHighest,
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
        )
        Text("${bytesText(q.used)} of ${bytesText(q.limit)} used", style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
    }
}
