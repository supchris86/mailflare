package com.williamsfyi.davsync

import android.accounts.Account
import android.app.Application
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.format.DateUtils
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Watch
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Post's orange, for phones before Android 12 (later ones use the wallpaper's colours). */
object PostColors {
    val light = lightColorScheme(primary = Color(0xFFB3330C), onPrimary = Color.White, primaryContainer = Color(0xFFFFDBCF), onPrimaryContainer = Color(0xFF3A0B00))
    val dark = darkColorScheme(primary = Color(0xFFFFB59A), onPrimary = Color(0xFF5C1900), primaryContainer = Color(0xFF842400), onPrimaryContainer = Color(0xFFFFDBCF))
}

/** The app's one screen, in Post's colours (or the wallpaper's on Android 12 and later). */
class SetupActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            val dark = isSystemInDarkTheme()
            val context = LocalContext.current
            val colors = when {
                Build.VERSION.SDK_INT >= 31 -> if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
                dark -> PostColors.dark
                else -> PostColors.light
            }
            MaterialTheme(colorScheme = colors) { SetupScreen() }
        }
    }
}

/**
 * Before it's set up: the email address, the server and a Mailflare app password with "Calendar
 * and contacts" on. Once it is: the button that opens Mailflare's web app (where things are viewed
 * and edited), the sync switch and its status, and the Pebble hint for the calendar.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SetupScreen() {
    val cfg = DavApp.config
    val context = LocalContext.current
    val app = context.applicationContext as Application
    val scope = rememberCoroutineScope()
    var tick by remember { mutableIntStateOf(0) }
    val account: Account? = remember(tick) { DavAccounts.current(app) }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val isCalendar = cfg.kind == DavClient.Kind.CALENDAR

    var email by remember { mutableStateOf("") }
    var server by remember { mutableStateOf("") }
    var serverEdited by remember { mutableStateOf(false) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var pushProblem by remember { mutableStateOf<String?>(null) }
    var askDisconnect by remember { mutableStateOf(false) }
    var newPassword by remember { mutableStateOf<String?>(null) }
    // Signing in with the account password (default), or pasting an app password made by hand.
    var useAppPassword by remember { mutableStateOf(false) }
    var editServer by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var step by remember { mutableStateOf<MailflareSignIn.Step?>(null) }
    var note by remember { mutableStateOf<String?>(null) }

    // The server, guessed from the address as it's typed (mail.<domain>), until it's edited by hand.
    LaunchedEffect(email) {
        if (!serverEdited) server = email.substringAfter('@', "").trim().takeIf { it.contains('.') }?.let { "mail.$it" }.orEmpty()
    }
    // Registers for instant wake-ups whenever the screen opens (cheap when already registered).
    LaunchedEffect(account) {
        val a = account ?: return@LaunchedEffect
        pushProblem = withContext(Dispatchers.IO) { runCatching { DavPush.ensure(app, a) }.getOrElse { it.message } }
    }
    // Sync runs in the background: refresh the status line while the screen is open.
    LaunchedEffect(account) { while (account != null) { delay(2000); tick++ } }

    fun granted() = cfg.permissions.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }

    /** Checks an app password against the server's sync and adds the account. */
    suspend fun finish(origin: HttpUrl, key: String, session: String? = null) {
        try {
            DavAccounts.check(origin, email.trim(), key)
            val added = DavAccounts.connect(app, email.trim(), origin, key, enable = granted())
            session?.let { t -> runCatching { cfg.onSignedIn?.invoke(app, added, t) } }
            password = ""; code = ""; step = null; note = null
            tick++
        } catch (e: DavAuthException) {
            problem = if (e.code == 401) "That app password wasn't accepted. In Mailflare, make sure \"Calendar and contacts\" is on for it."
                      else "Mailflare refused: ${e.message}. An administrator may need to turn on Calendar and contacts sync (Admin → General)."
        } catch (e: DavException) {
            problem = if (e.code == 404) "${cfg.noun.replaceFirstChar { it.uppercase() }} sync isn't on for this server. In Mailflare, an administrator turns it on in Admin → General." else e.message
        }
    }

    fun connect() {
        val origin = originOf(server)
        if (!email.contains('@')) { problem = "Enter your email address."; return }
        if (origin == null) { problem = "Enter your Mailflare server's address, like mail.example.com."; editServer = true; return }
        if (password.isBlank()) { problem = if (useAppPassword) "Paste the app password." else "Enter your password."; return }
        val current = step
        if ((current is MailflareSignIn.Step.NeedsCode || current is MailflareSignIn.Step.NeedsFreshCode) && code.isBlank()) { problem = "Enter the code from your authenticator app."; return }
        busy = true; problem = null
        scope.launch {
            try {
                if (useAppPassword) { finish(origin, password.trim()); return@launch }
                val name = "${cfg.appName} on ${Build.MODEL}"
                var r: MailflareSignIn.Step = when (current) {
                    is MailflareSignIn.Step.NeedsCode -> MailflareSignIn.verify(origin, current.challengeToken, code)
                    is MailflareSignIn.Step.NeedsFreshCode -> MailflareSignIn.createAppPassword(origin, current.token, password, code, name, keepSession = cfg.onSignedIn != null)
                    else -> MailflareSignIn.signIn(origin, email, password)
                }
                if (r is MailflareSignIn.Step.Session) {
                    r = if (current is MailflareSignIn.Step.NeedsCode) {
                        // Mailflare takes each code once: the app password needs the authenticator's next one.
                        MailflareSignIn.Step.NeedsFreshCode(r.token)
                    } else MailflareSignIn.createAppPassword(origin, r.token, password, null, name, keepSession = cfg.onSignedIn != null)
                }
                code = ""
                when (r) {
                    is MailflareSignIn.Step.AppPassword -> finish(origin, r.key, r.session)
                    is MailflareSignIn.Step.NeedsCode -> { step = r; note = "Enter the 6-digit code from your authenticator app." }
                    is MailflareSignIn.Step.NeedsFreshCode -> { step = r; note = "Signed in. To make the app's password, enter the authenticator's next code (it changes every 30 seconds)." }
                    is MailflareSignIn.Step.Failed -> { problem = r.message; step = null; note = null }
                    is MailflareSignIn.Step.Session -> {}
                }
            } finally { busy = false }
        }
    }

    var afterGrant by remember { mutableStateOf<(() -> Unit)?>(null) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val next = afterGrant
        afterGrant = null
        if (result.values.all { it }) next?.invoke()
        else problem = "${cfg.appName} needs permission to put your ${cfg.noun} on the phone. You can allow it in Android's settings for ${cfg.appName}."
    }
    fun withPermission(then: () -> Unit) {
        if (granted()) then() else { afterGrant = then; permissions.launch(cfg.permissions) }
    }

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text(cfg.appName) },
                subtitle = { Text(account?.name ?: "Mailflare ${cfg.noun} on your phone") },
                scrollBehavior = scroll,
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState())) {
            Text(
                "Your Mailflare ${cfg.noun} on this phone, kept in sync both ways. ${if (isCalendar) "It shows" else "They show"} under " +
                    (account?.name ?: email.ifEmpty { "your address" }) +
                    (if (isCalendar) " in your calendar apps and in the Pebble app's calendar." else " in your Contacts app and anywhere you pick a contact."),
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )

            if (account == null) {
                Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    val needsCode = step is MailflareSignIn.Step.NeedsCode || step is MailflareSignIn.Step.NeedsFreshCode
                    Text(
                        if (useAppPassword) "In Mailflare, open Settings → App passwords, create one with \"Calendar and contacts\" on, and paste it here."
                        else "Sign in with your Mailflare email and password.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    OutlinedTextField(email, { email = it; step = null; note = null }, label = { Text("Email address") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        enabled = !needsCode, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                    if (editServer || useAppPassword) {
                        OutlinedTextField(server, { server = it; serverEdited = true; step = null }, label = { Text("Server") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                            enabled = !needsCode, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
                    } else if (server.isNotBlank()) {
                        androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            Text("Server: $server", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                            TextButton(onClick = { editServer = true }) { Text("Change") }
                        }
                    }
                    if (useAppPassword) {
                        OutlinedButton(onClick = { originOf(server)?.let { openWeb(context, it, "mail", "/settings/app-passwords") } }) {
                            Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp)); Spacer(Modifier.size(8.dp)); Text("Open App passwords")
                        }
                    }
                    OutlinedTextField(password, { password = it }, label = { Text(if (useAppPassword) "App password" else "Password") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        enabled = !needsCode, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                    if (needsCode) {
                        note?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                        OutlinedTextField(code, { code = it.filter { c -> c.isLetterOrDigit() || c == '-' }.take(32) }, label = { Text("Authenticator code") }, singleLine = true,
                            modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword))
                    }
                    problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
                    Button(onClick = { withPermission { connect() } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(if (needsCode) "Continue" else if (useAppPassword) "Connect" else "Sign in")
                    }
                    if (!useAppPassword) Text(
                        "${cfg.appName} makes its own app password for calendar and contacts sync (you'll see it in Mailflare under Settings → App passwords) and doesn't keep your password.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(onClick = { useAppPassword = !useAppPassword; step = null; note = null; problem = null; password = "" }) {
                        Text(if (useAppPassword) "Sign in with your password instead" else "Use an app password instead")
                    }
                    Spacer(Modifier.height(16.dp))
                }
            } else {
                val origin = DavAccounts.origin(app, account)
                Button(onClick = { origin?.let { openWeb(context, it, cfg.webHost, "/") } }, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp)); Spacer(Modifier.size(8.dp)); Text(cfg.webLabel)
                }
                val on = remember(tick) { DavAccounts.isEnabled(account) }
                val active = remember(tick) { runCatching { ContentResolver.isSyncActive(account, cfg.authority) || ContentResolver.isSyncPending(account, cfg.authority) }.getOrDefault(false) }
                val status = remember(tick) { SyncStatus.read(context, account) }
                val line = when {
                    !on -> "Off"
                    active -> "Syncing…"
                    status == null -> "Waiting to sync"
                    status.error != null -> status.error
                    System.currentTimeMillis() - status.at < 60_000 -> "Synced just now"
                    else -> "Synced " + DateUtils.getRelativeTimeSpanString(status.at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
                }
                fun toggle(v: Boolean) {
                    if (v) withPermission { DavAccounts.setEnabled(app, account, true); tick++ } else { DavAccounts.setEnabled(app, account, false); tick++ }
                }
                ListItem(
                    headlineContent = { Text("Sync ${cfg.noun}") },
                    supportingContent = { Text(line, color = if (on && status?.error != null && !active) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) },
                    trailingContent = { Switch(on, { toggle(it) }) },
                    modifier = Modifier.clickable { toggle(!on) },
                )
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp)) }
                ListItem(headlineContent = { Text("Sync now") },
                    supportingContent = { Text(pushProblem?.let { "Instant sync is off: $it. Changes still sync every 30 minutes." } ?: "Changes also sync on their own as they happen") },
                    leadingContent = { Icon(Icons.Outlined.Sync, null) }, modifier = Modifier.clickable { DavAccounts.syncNow(account); tick++ })
                ListItem(headlineContent = { Text("Change app password") }, supportingContent = { Text("If you revoked the old one in Mailflare") },
                    leadingContent = { Icon(Icons.Outlined.Key, null) }, modifier = Modifier.clickable { newPassword = "" })
                if (isCalendar) {
                    HorizontalDivider(Modifier.padding(vertical = 8.dp))
                    ListItem(
                        headlineContent = { Text("Calendar pins on your Pebble") },
                        supportingContent = { Text("In the Pebble app: Settings → Calendar → Calendars, tick the calendars under ${account.name}.") },
                        leadingContent = { Icon(Icons.Outlined.Watch, null) },
                    )
                }
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                ListItem(headlineContent = { Text("Disconnect") }, supportingContent = { Text("Removes your Mailflare ${cfg.noun} from this phone. Nothing changes in Mailflare.") },
                    leadingContent = { Icon(Icons.Outlined.LinkOff, null) }, modifier = Modifier.clickable { askDisconnect = true })
            }
        }
    }

    if (askDisconnect && account != null) {
        AlertDialog(
            onDismissRequest = { askDisconnect = false },
            title = { Text("Disconnect?") },
            text = { Text("Your Mailflare ${cfg.noun} will be removed from this phone and its apps. Nothing changes in Mailflare.") },
            confirmButton = {
                TextButton(onClick = {
                    askDisconnect = false
                    scope.launch {
                        withContext(Dispatchers.IO) { runCatching { DavPush.remove(app, account) } }
                        DavAccounts.disconnect(app, account)
                        tick++
                    }
                }) { Text("Disconnect") }
            },
            dismissButton = { TextButton(onClick = { askDisconnect = false }) { Text("Cancel") } },
        )
    }

    newPassword?.let { value ->
        AlertDialog(
            onDismissRequest = { newPassword = null },
            title = { Text("New app password") },
            text = {
                OutlinedTextField(value, { newPassword = it }, label = { Text("App password") }, singleLine = true,
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            },
            confirmButton = {
                TextButton(enabled = value.isNotBlank() && account != null, onClick = {
                    val a = account ?: return@TextButton
                    val origin = DavAccounts.origin(app, a) ?: return@TextButton
                    val typed = value
                    newPassword = null
                    scope.launch {
                        try {
                            DavAccounts.check(origin, a.name, typed)
                            DavAccounts.setPassword(app, a, typed)
                            problem = null
                            pushProblem = withContext(Dispatchers.IO) { runCatching { DavPush.ensure(app, a) }.getOrElse { it.message } }
                        } catch (e: DavException) {
                            problem = if (e is DavAuthException) "That app password wasn't accepted." else e.message
                        }
                        tick++
                    }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { newPassword = null }) { Text("Cancel") } },
        )
    }
}

/** The https origin for what was typed as a server ("mail.example.com", a URL), or null. */
fun originOf(input: String): HttpUrl? {
    val t = input.trim().trimEnd('/')
    if (t.isEmpty()) return null
    val url = (if (t.startsWith("http://") || t.startsWith("https://")) t else "https://$t").toHttpUrlOrNull() ?: return null
    if (url.scheme != "https") return null
    return url.newBuilder().encodedPath("/").query(null).fragment(null).build()
}

/** Mailflare's apps each live on their own host (mail., calendar., contacts., …). */
private val APP_HOSTS = setOf("mail", "calendar", "contacts", "drive", "notes", "clock", "photos")

/** The https address of Mailflare's [app] host on the same domain as [origin], e.g. calendar.example.com/ from mail.example.com. */
fun appUrl(origin: HttpUrl, app: String, path: String): HttpUrl? {
    val host = origin.host
    val first = host.substringBefore('.')
    val domain = if (first in APP_HOSTS && host.contains('.')) host.substringAfter('.') else host
    return "https://$app.$domain".toHttpUrlOrNull()?.resolve(path)
}

/** Opens one of Mailflare's web apps (the installed one, when Chrome has it, or the browser). */
private fun openWeb(context: Context, origin: HttpUrl, app: String, path: String) {
    val url = appUrl(origin, app, path) ?: return
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
