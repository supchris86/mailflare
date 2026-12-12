package com.williamsfyi.post

import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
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

/** Post's single activity: everything is Compose, with navigation between the screens. */
class MainActivity : ComponentActivity() {

    /** Intents that arrive while running (a notification tapped, a mailto: link, a share). */
    private val incoming = MutableStateFlow<Intent?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) incoming.value = intent
        setContent {
            val prefs = remember { AppPrefs.get(applicationContext) }
            val settings by prefs.settings.collectAsState(initial = Settings())
            PostTheme(mode = settings.theme, dynamicColor = settings.dynamicColor) {
                Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
                    App(settings, incoming)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // (Re)arm instant mail while the app is in front, where a foreground service may start.
        com.williamsfyi.post.push.InstantMailService.start(applicationContext)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        incoming.value = intent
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
            HomeScreen(
                accountId = accountId, settings = settings,
                onOpenThread = { thread, label -> nav.navigate("thread/${Uri.encode(thread)}?label=${Uri.encode(label ?: "")}") },
                onCompose = { nav.navigate("compose?action=NEW") },
                onSwitchAccount = onAccount,
                onAddAccount = { nav.navigate("signin") },
                onSettings = { nav.navigate("settings") },
                message = message, onMessageShown = onMessageShown,
            )
        }
        composable("thread/{thread}?label={label}") { entry ->
            val thread = entry.arguments?.getString("thread") ?: return@composable
            val label = entry.arguments?.getString("label")?.ifEmpty { null }
            ThreadScreen(
                accountId = accountId, threadId = thread, label = label, settings = settings,
                onBack = { nav.popBackStack() },
                onCompose = { action, emailId -> nav.navigate("compose?action=${action.name}&email=${Uri.encode(emailId)}") },
            )
        }
        composable("compose?action={action}&email={email}&mailto={mailto}&restore={restore}") { entry ->
            val a = entry.arguments
            val args = ComposeArgs(
                action = ComposeAction.of(a?.getString("action")?.ifEmpty { null }),
                accountId = accountId,
                emailId = a?.getString("email")?.ifEmpty { null },
                mailto = a?.getString("mailto")?.ifEmpty { null },
                shared = SharedUris.take(),
                restore = a?.getString("restore") == "true",
            )
            ComposeScreen(args, accountId, settings.undoSendSeconds) { text ->
                nav.popBackStack()
                if (text != null) onMessage(AppMessage(text))
            }
        }
        composable("signin") {
            val ctx = LocalContext.current
            SignInScreen(onSignedIn = { id -> onAccount(id); com.williamsfyi.post.push.InstantMailService.start(ctx); nav.popBackStack("home", false) }, onCancel = { nav.popBackStack() })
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
    when (intent.action) {
        Intent.ACTION_VIEW, Intent.ACTION_SENDTO -> {
            val data = intent.data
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
