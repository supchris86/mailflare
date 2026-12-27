package com.williamsfyi.post

import androidx.compose.ui.unit.dp
import com.williamsfyi.post.i18n.Text
import androidx.compose.material.icons.outlined.Email
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import com.williamsfyi.post.security.AppLock
import com.williamsfyi.post.security.LockScreen
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.williamsfyi.post.compose.ComposeArgs
import com.williamsfyi.post.compose.ComposeScreen
import com.williamsfyi.post.compose.UndoSend
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.home.AppMessage
import com.williamsfyi.post.home.HomeScreen
import com.williamsfyi.post.settings.AboutScreen
import com.williamsfyi.post.settings.FoldersScreen
import com.williamsfyi.post.settings.SettingsScreen
import com.williamsfyi.post.settings.SignaturesScreen
import com.williamsfyi.post.settings.VacationScreen
import com.williamsfyi.post.signin.SignInScreen
import com.williamsfyi.post.thread.ThreadScreen
import com.williamsfyi.post.ui.PostTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import rs.ltt.android.LttrsApplication
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.ui.ComposeAction
import rs.ltt.android.ui.Intents

/**
 * Post's single activity: everything is Compose, with navigation between the screens. (A FragmentActivity, which
 * Android's fingerprint and face prompt needs.)
 */
class MainActivity : FragmentActivity() {

    /** Intents that arrive while running (a notification tapped, a mailto: link, a share). */
    private val incoming = MutableStateFlow<Intent?>(null)

    // App lock (Settings → App lock): Post's screens stay underneath, covered until the person unlocks.
    private val locked = MutableStateFlow(false)
    private var lockOn = false
    private var lockAfterMs = 0L
    private var hiddenAt = 0L          // when Post went to the background
    private var asking = false         // Android's prompt is up (it can stop and start this activity itself)

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) { if (!ssoReturn(intent)) incoming.value = intent }
        // Packages: look for deliveries every 30 minutes (WorkManager keeps it across restarts).
        com.williamsfyi.post.packages.Packages.schedule(applicationContext)
        // Read once before the first frame, so no mail shows before the lock does.
        val start = runBlocking { runCatching { AppPrefs.get(applicationContext).current() }.getOrNull() }
        lockOn = start?.appLock == true; lockAfterMs = (start?.lockAfterSeconds ?: 0) * 1000L
        locked.value = lockOn
        hideFromRecents(lockOn)
        lifecycleScope.launch {
            AppPrefs.get(applicationContext).settings.collect { s ->
                lockOn = s.appLock; lockAfterMs = s.lockAfterSeconds * 1000L
                hideFromRecents(lockOn)
                if (!lockOn) locked.value = false
            }
        }
        setContent {
            val prefs = remember { AppPrefs.get(applicationContext) }
            val settings by prefs.settings.collectAsState(initial = Settings())
            PostTheme(mode = settings.theme, dynamicColor = settings.dynamicColor) {
              androidx.compose.runtime.CompositionLocalProvider(com.williamsfyi.post.ui.LocalSenderLogos provides settings.senderLogos, com.williamsfyi.post.ui.LocalContactPhotos provides settings.contactPhotos) {
                val isLocked by locked.collectAsState()
                Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize()) {
                        // Underneath the lock: kept, so unlocking returns to the same place; hidden from screen readers.
                        Box(if (isLocked) Modifier.fillMaxSize().clearAndSetSemantics { } else Modifier.fillMaxSize()) { App(settings, incoming) }
                        if (isLocked) LockScreen(onUnlock = { askToUnlock() })
                        val help by com.williamsfyi.post.keys.Shortcuts.help.collectAsState()
                        if (help && !isLocked) com.williamsfyi.post.keys.ShortcutsHelp { com.williamsfyi.post.keys.Shortcuts.help.value = false }
                    }
                }
            }
          }
            }
    }

    // Keyboard shortcuts: only keys nothing on screen (such as a text field) used get here.
    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent): Boolean =
        (!locked.value && com.williamsfyi.post.keys.Shortcuts.onKey(keyCode, event)) || super.onKeyDown(keyCode, event)

    override fun onStart() {
        super.onStart()
        // Back from the background for long enough (Settings → Lock after): lock again.
        if (!asking && !AppLock.prompting && lockOn && !locked.value && hiddenAt > 0 && SystemClock.elapsedRealtime() - hiddenAt >= lockAfterMs) locked.value = true
    }

    override fun onStop() {
        super.onStop()
        if (!asking && !AppLock.prompting && !isChangingConfigurations) hiddenAt = SystemClock.elapsedRealtime()
    }

    private fun askToUnlock() {
        if (asking || !locked.value) return
        // No fingerprint, face or screen lock any more (removed from the phone): nothing to ask with, so don't
        // lock the person out of their own mail.
        if (AppLock.unavailable(this) != null) { locked.value = false; return }
        asking = true
        AppLock.ask(this, "Unlock Post", "Use your fingerprint, face or screen lock") { ok ->
            asking = false
            if (ok) locked.value = false
        }
    }

    /** With the app lock on, the recent-apps view shows no mail (Android 13 and later). */
    private fun hideFromRecents(hide: Boolean) {
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!hide)
    }

    override fun onResume() {
        super.onResume()
        if (locked.value) askToUnlock()
        // (Re)arm instant mail while the app is in front, where a foreground service may start.
        com.williamsfyi.post.push.InstantMailService.start(applicationContext)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!ssoReturn(intent)) incoming.value = intent
    }

    /** "Sign in with Mailflare" coming back from the browser: hand it to the sign-in screen. */
    private fun ssoReturn(intent: Intent?): Boolean {
        val data = intent?.data ?: return false
        if (data.scheme != "com.post.email" || data.path != "/sso") return false
        com.williamsfyi.post.signin.MailflareSso.incoming.value = data
        return true
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun App(settings: Settings, incoming: MutableStateFlow<Intent?>) {
    val app = LocalContext.current.applicationContext as Application
    val main = remember { MainRepository(app) }
    val accounts by main.accountNames.observeAsState()
    var accountId by remember { mutableStateOf<Long?>(null) }
    var message by remember { mutableStateOf<AppMessage?>(null) }
    val nav = rememberNavController()
    val intent by incoming.collectAsState()

    // Which account to show: the last one used, or the first one signed in.
    LaunchedEffect(accounts) {
        val list = accounts ?: return@LaunchedEffect
        if (list.isEmpty()) { accountId = null; return@LaunchedEffect }
        if (accountId == null || list.none { it.id == accountId }) {
            val recent = withContext(Dispatchers.IO) { runCatching { LttrsApplication.get(app).mostRecentlySelectedAccountId }.getOrNull() }
            accountId = list.firstOrNull { it.id == recent }?.id ?: list.first().id
        }
    }

    NotificationPermission(enabled = accountId != null)

    // Undo send: the inbox shows "Sending…" with Undo until the message goes.
    LaunchedEffect(UndoSend.waiting) {
        if (UndoSend.waiting) message = AppMessage("Sending…", "Undo") {
            if (UndoSend.undo()) nav.navigate("compose?restore=true")
        }
    }
    LaunchedEffect(UndoSend.error) { UndoSend.error?.let { message = AppMessage(it, "Edit") { nav.navigate("compose?restore=true") }; UndoSend.clearError() } }

    when {
        accounts == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
        accounts!!.isEmpty() -> SignInScreen(onSignedIn = { id -> accountId = id; com.williamsfyi.post.push.InstantMailService.start(app) })
        accountId == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
        else -> {
            val current = accountId!!
            LaunchedEffect(intent, current) { intent?.let { handle(it, nav, current) { accountId = it }; incoming.value = null } }
            MailNav(nav, current, settings, message, { message = null }, onAccount = { id ->
                accountId = id; main.setSelectedAccount(id)
            }, onMessage = { message = it })
        }
    }
}

@Composable
private fun MailNav(
    nav: NavHostController,
    accountId: Long,
    settings: Settings,
    message: AppMessage?,
    onMessageShown: () -> Unit,
    onAccount: (Long) -> Unit,
    onMessage: (AppMessage) -> Unit,
) {
    NavHost(nav, startDestination = "home") {
        composable("home") {
            // Tablets, foldables and wide windows: the list and the open conversation side by side.
            val wide = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp >= 840
            var paneThread by androidx.compose.runtime.saveable.rememberSaveable(accountId) { mutableStateOf<String?>(null) }
            var paneLabel by androidx.compose.runtime.saveable.rememberSaveable(accountId) { mutableStateOf<String?>(null) }
            @Composable
            fun list(modifier: Modifier) = Box(modifier) {
            HomeScreen(
                accountId = accountId, settings = settings,
                onOpenThread = { thread, label ->
                    if (wide) { paneThread = thread; paneLabel = label }
                    else nav.navigate("thread/${Uri.encode(thread)}?label=${Uri.encode(label ?: "")}")
                },
                openThread = if (wide) paneThread else null,
                onCompose = { nav.navigate("compose?action=NEW") },
                onSwitchAccount = onAccount,
                onAddAccount = { nav.navigate("signin") },
                onSettings = { nav.navigate("settings") },
                onPackages = { nav.navigate("packages") },
                onLater = { scheduled -> nav.navigate(if (scheduled) "scheduled" else "snoozed") },
                onAllInboxes = { vip -> nav.navigate("all-inboxes?vip=$vip") },
                onFollowUps = { nav.navigate("followups") },
                onAttachments = { nav.navigate("attachments") },
                onScreener = { nav.navigate("screener") },
                onCleanUp = { nav.navigate("cleanup") },
                message = message, onMessageShown = onMessageShown,
            )
            }
            if (!wide) list(Modifier.fillMaxSize())
            else androidx.compose.foundation.layout.Row(Modifier.fillMaxSize()) {
                list(Modifier.weight(0.42f).fillMaxHeight())
                androidx.compose.material3.VerticalDivider()
                Box(Modifier.weight(0.58f).fillMaxHeight()) {
                    val t = paneThread
                    if (t == null) {
                        Column(Modifier.fillMaxSize(), verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center, horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally) {
                            androidx.compose.material3.Icon(androidx.compose.material.icons.Icons.Outlined.Email, null, Modifier.size(56.dp), tint = MaterialTheme.colorScheme.outline)
                            Text("Pick a conversation to read it here", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp))
                        }
                    } else androidx.compose.runtime.key(t) {
                        ThreadScreen(
                            accountId = accountId, threadId = t, label = paneLabel, settings = settings,
                            onBack = { paneThread = null },
                            onCompose = { action, emailId -> nav.navigate("compose?action=${action.name}&email=${Uri.encode(emailId)}") },
                            onQuickReply = { emailId, text -> nav.navigate("compose?action=REPLY&email=${Uri.encode(emailId)}&body=${Uri.encode(text)}") },
                            onOpenPackages = { nav.navigate("packages") { launchSingleTop = true } },
                        )
                    }
                }
            }
        }
        composable("screener") { com.williamsfyi.post.cleanup.ScreenerScreen(accountId, onBack = { nav.popBackStack() }) }
        composable("cleanup") { com.williamsfyi.post.cleanup.CleanUpScreen(accountId, onBack = { nav.popBackStack() }) }
        composable("attachments") {
            com.williamsfyi.post.later.AttachmentsScreen(accountId, onBack = { nav.popBackStack() },
                onOpenThread = { t -> nav.navigate("thread/${Uri.encode(t)}?label=") })
        }
        composable("followups") { com.williamsfyi.post.later.FollowUpsScreen { nav.popBackStack() } }
        composable("all-inboxes?vip={vip}") { entry ->
            com.williamsfyi.post.home.AllInboxesScreen(
                vip = entry.arguments?.getString("vip") == "true", settings = settings,
                onBack = { nav.popBackStack() },
                onOpen = { id, thread ->
                    if (id != accountId) onAccount(id)
                    nav.navigate("thread/${Uri.encode(thread)}?label=")
                },
            )
        }
        composable("thread/{thread}?label={label}") { entry ->
            val thread = entry.arguments?.getString("thread") ?: return@composable
            val label = entry.arguments?.getString("label")?.ifEmpty { null }
            ThreadScreen(
                accountId = accountId, threadId = thread, label = label, settings = settings,
                onBack = { nav.popBackStack() },
                onCompose = { action, emailId -> nav.navigate("compose?action=${action.name}&email=${Uri.encode(emailId)}") },
                onQuickReply = { emailId, text -> nav.navigate("compose?action=REPLY&email=${Uri.encode(emailId)}&body=${Uri.encode(text)}") },
                onOpenPackages = { nav.navigate("packages") { launchSingleTop = true } },
            )
        }
        composable("compose?action={action}&email={email}&mailto={mailto}&restore={restore}&body={body}") { entry ->
            val a = entry.arguments
            val args = ComposeArgs(
                action = ComposeAction.of(a?.getString("action")?.ifEmpty { null }),
                accountId = accountId,
                emailId = a?.getString("email")?.ifEmpty { null },
                mailto = a?.getString("mailto")?.ifEmpty { null },
                shared = SharedUris.take(),
                restore = a?.getString("restore") == "true",
                body = a?.getString("body")?.ifEmpty { null },
            )
            ComposeScreen(args, accountId, settings.undoSendSeconds) { text ->
                nav.popBackStack()
                if (text != null) onMessage(AppMessage(text))
            }
        }
        composable("signin") {
            val ctx = LocalContext.current
            SignInScreen(onSignedIn = { id -> onAccount(id); com.williamsfyi.post.push.InstantMailService.start(ctx); nav.popBackStack("home", false) }, onCancel = { nav.popBackStack() },
                onOtherEmail = { nav.navigate("other-account") })
        }
        composable("settings") {
            SettingsScreen(
                accountId = accountId, settings = settings, onBack = { nav.popBackStack() },
                onOpen = { nav.navigate(it) }, onAddAccount = { nav.navigate("signin") },
                onSignedOut = { left -> if (left != null) onAccount(left); nav.popBackStack("home", false) },
            )
        }
        composable("signatures") { SignaturesScreen(accountId) { nav.popBackStack() } }
        composable("vacation") { VacationScreen(accountId) { nav.popBackStack() } }
        composable("folders") { FoldersScreen(accountId) { nav.popBackStack() } }
        composable("encryption") { com.williamsfyi.post.settings.EncryptionScreen(accountId) { nav.popBackStack() } }
        composable("about") { AboutScreen { nav.popBackStack() } }
        composable("other-account") {
            val ctx = LocalContext.current
            com.williamsfyi.post.gateway.AddOtherAccountScreen(
                onAdded = { id -> onAccount(id); com.williamsfyi.post.push.InstantMailService.start(ctx); nav.popBackStack("home", false) },
                onCancel = { nav.popBackStack() },
            )
        }
        composable("rules") { com.williamsfyi.post.settings.InboxRulesScreen { nav.popBackStack() } }
        composable("sieve") { com.williamsfyi.post.settings.SieveScreen(accountId) { nav.popBackStack() } }
        composable("snoozed") { com.williamsfyi.post.later.LaterScreen(accountId, scheduledSends = false) { nav.popBackStack() } }
        composable("scheduled") { com.williamsfyi.post.later.LaterScreen(accountId, scheduledSends = true) { nav.popBackStack() } }
        composable("packages") { com.williamsfyi.post.packages.PackagesScreen(accountId) { nav.popBackStack() } }
        composable("notifications") { com.williamsfyi.post.settings.NotificationsScreen { nav.popBackStack() } }
    }
}

/** Files shared into the app (Share → Post), waiting for the compose screen. */
object SharedUris {
    private var uris: List<Uri> = emptyList()
    fun put(list: List<Uri>) { uris = list }
    fun take(): List<Uri> = uris.also { uris = emptyList() }
}

private fun handle(intent: Intent, nav: NavHostController, current: Long, switch: (Long) -> Unit) {
    // A follow-up reminder tapped.
    if (intent.getBooleanExtra("post.followups", false)) { nav.navigate("followups") { launchSingleTop = true }; return }
    when (intent.action) {
        com.williamsfyi.post.packages.Packages.ACTION_OPEN -> {
            // A package notification tapped.
            val account = intent.getLongExtra(Intents.EXTRA_ACCOUNT_ID, -1)
            if (account >= 0 && account != current) switch(account)
            nav.navigate("packages") { launchSingleTop = true }
        }
        Intent.ACTION_VIEW, Intent.ACTION_SENDTO -> {
            val data = intent.data
            // The Newest unread widget: open the Unread view.
            if (data?.scheme == "postwidget" && data.host == "unread") {
                val account = intent.getLongExtra(Intents.EXTRA_ACCOUNT_ID, -1)
                if (account >= 0 && account != current) switch(account)
                com.williamsfyi.post.home.HomeRequests.view.value = com.williamsfyi.post.home.MailView.Unread
                nav.popBackStack(nav.graph.startDestinationId, false)
                return
            }
            if (data?.scheme == "mailto") {
                nav.navigate("compose?action=NEW&mailto=${Uri.encode(data.toString())}")
                return
            }
            val account = intent.getLongExtra(Intents.EXTRA_ACCOUNT_ID, -1)
            val thread = intent.getStringExtra(Intents.EXTRA_THREAD_ID)
            if (account >= 0 && account != current) switch(account)
            if (thread != null) nav.navigate("thread/${Uri.encode(thread)}?label=")
        }
        Intent.ACTION_SEND -> {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { SharedUris.put(listOf(it)) }
            val text = intent.getStringExtra(Intent.EXTRA_TEXT)
            val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
            val mailto = if (text != null || subject != null)
                "mailto:?subject=" + Uri.encode(subject.orEmpty()) + "&body=" + Uri.encode(text.orEmpty()) else ""
            nav.navigate("compose?action=NEW&mailto=${Uri.encode(mailto)}")
        }
        Intent.ACTION_SEND_MULTIPLE -> {
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { SharedUris.put(it) }
            nav.navigate("compose?action=NEW")
        }
    }
}

@Composable
private fun NotificationPermission(enabled: Boolean) {
    if (!enabled || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}
