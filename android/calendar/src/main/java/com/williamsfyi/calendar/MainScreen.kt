package com.williamsfyi.calendar

import android.Manifest
import android.accounts.Account
import android.app.Application
import android.content.ContentResolver
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Contacts
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Watch
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.williamsfyi.calendar.dav.DavAccounts
import com.williamsfyi.calendar.dav.DavAuthException
import com.williamsfyi.calendar.dav.DavException
import com.williamsfyi.calendar.dav.SyncStatus
import com.williamsfyi.calendar.push.CalendarPush
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Post Calendar's one screen. Before it's set up: the server, the email address and a Mailflare app
 * password with "Calendar and contacts" on. Once it is: Open Calendar (Mailflare's Calendar web
 * app, where events are viewed and edited), and the sync switches and status.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun MainScreen() {
    val context = LocalContext.current
    val app = context.applicationContext as Application
    val scope = rememberCoroutineScope()
    var tick by remember { mutableIntStateOf(0) }
    val account: Account? = remember(tick) { DavAccounts.current(app) }
    var email by remember { mutableStateOf("") }
    var pushProblem by remember { mutableStateOf<String?>(null) }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    var server by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var wantCalendar by remember { mutableStateOf(true) }
    var wantContacts by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var askDisconnect by remember { mutableStateOf(false) }
    var newPassword by remember { mutableStateOf<String?>(null) }
    // A switch turned on that's waiting for Android's permission prompt.
    var pendingEnable by remember { mutableStateOf<String?>(null) }

    // The server, guessed from the address as it's typed (mail.<domain>), until it's edited by hand.
    var serverEdited by remember { mutableStateOf(false) }
    LaunchedEffect(email) {
        if (!serverEdited) server = email.substringAfter('@', "").trim().takeIf { it.contains('.') }?.let { "mail.$it" }.orEmpty()
    }
    // Registers for instant wake-ups whenever the screen opens (cheap when already registered).
    LaunchedEffect(account) {
        val a = account ?: return@LaunchedEffect
        pushProblem = withContext(Dispatchers.IO) { runCatching { CalendarPush.ensure(app, a) }.getOrElse { it.message } }
    }
    // Sync runs in the background: refresh the status lines while the screen is open.
    LaunchedEffect(account) { while (account != null) { delay(2000); tick++ } }

    fun granted(vararg p: String) = p.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
    val calendarPerms = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    val contactsPerms = arrayOf(Manifest.permission.READ_CONTACTS, Manifest.permission.WRITE_CONTACTS)

    fun connect() {
        val origin = originOf(server)
        if (origin == null) { problem = "Enter your mail server's address, like mail.example.com."; return }
        if (!email.contains('@')) { problem = "Enter your email address."; return }
        if (password.isBlank()) { problem = "Paste the app password."; return }
        if (!wantCalendar && !wantContacts) { problem = "Choose the calendar, contacts, or both."; return }
        busy = true; problem = null
        scope.launch {
            try {
                val (hasCalendar, hasContacts) = DavAccounts.check(origin, email.trim(), password)
                if (wantCalendar && !hasCalendar && !(wantContacts && hasContacts)) throw DavException(404, "The server doesn't offer calendar sync.")
                DavAccounts.connect(app, email.trim(), origin, password, wantCalendar && hasCalendar && granted(*calendarPerms), wantContacts && hasContacts && granted(*contactsPerms))
                password = ""
                tick++
            } catch (e: DavAuthException) {
                problem = if (e.code == 401) "That app password wasn't accepted. In Mailflare, make sure \"Calendar and contacts\" is ticked for it (your account password won't work here)."
                          else "Mailflare refused: ${e.message}. An administrator may need to turn on Calendar and contacts sync (Admin → General)."
            } catch (e: DavException) {
                problem = if (e.code == 404) "Calendar and contacts sync isn't on for this server. In Mailflare, an administrator turns it on in Admin → General." else e.message
            } finally { busy = false }
        }
    }

    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val which = pendingEnable
        pendingEnable = null
        if (which == "connect") {
            if (wantCalendar && !granted(*calendarPerms)) wantCalendar = false
            if (wantContacts && !granted(*contactsPerms)) wantContacts = false
            if (!wantCalendar && !wantContacts) { problem = "Post needs permission to add your calendar or contacts to the phone."; return@rememberLauncherForActivityResult }
            connect()
            return@rememberLauncherForActivityResult
        }
        val a = account ?: return@rememberLauncherForActivityResult
        if (which != null && result.values.all { it }) { DavAccounts.setEnabled(app, a, which, true); tick++ }
        else problem = "Post needs that permission to sync to the phone. You can allow it in Android's settings for Post."
    }

    fun startConnect() {
        val need = buildList { if (wantCalendar) addAll(calendarPerms); if (wantContacts) addAll(contactsPerms) }.filterNot { granted(it) }
        if (need.isEmpty()) connect() else { pendingEnable = "connect"; permissions.launch(need.toTypedArray()) }
    }

    fun toggle(a: Account, authority: String, on: Boolean) {
        val perms = if (authority == DavAccounts.CALENDAR) calendarPerms else contactsPerms
        if (on && !granted(*perms)) { pendingEnable = authority; permissions.launch(perms); return }
        DavAccounts.setEnabled(app, a, authority, on)
        tick++
    }

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text("Post Calendar") },
                subtitle = { Text(account?.name ?: "Mailflare calendar and contacts") },
                scrollBehavior = scroll,
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState())) {
            Text(
                "Your Mailflare calendar and contacts on this phone, kept in sync both ways. They show under " +
                    (account?.name ?: email.ifEmpty { "your address" }) + " in your calendar and contacts apps, and in the Pebble app's calendar.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )

            if (account == null) {
                Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        "In Mailflare, open Settings → App passwords, create one with \"Calendar and contacts\" ticked, and paste it here. " +
                            "Your account password won't work for this.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    OutlinedTextField(email, { email = it }, label = { Text("Email address") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                    OutlinedButton(onClick = {
                        originOf(server)?.resolve("/settings/app-passwords")?.let { u -> runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u.toString()))) } }
                    }) {
                        Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp)); Spacer(Modifier.size(8.dp)); Text("Open App passwords")
                    }
                    OutlinedTextField(server, { server = it; serverEdited = true }, label = { Text("Server") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
                    OutlinedTextField(password, { password = it }, label = { Text("App password") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { wantCalendar = !wantCalendar }) {
                        Checkbox(wantCalendar, { wantCalendar = it }); Text("Calendar")
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { wantContacts = !wantContacts }) {
                        Checkbox(wantContacts, { wantContacts = it }); Text("Contacts")
                    }
                    problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
                    Button(onClick = { startConnect() }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("Connect")
                    }
                    Spacer(Modifier.height(16.dp))
                }
            } else {
                val origin = DavAccounts.origin(app, account)
                Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Button(onClick = { origin?.let { openWeb(context, it, "/calendar") } }) {
                        Icon(Icons.Outlined.CalendarMonth, null, Modifier.size(18.dp)); Spacer(Modifier.size(8.dp)); Text("Open Calendar")
                    }
                    OutlinedButton(onClick = { origin?.let { openWeb(context, it, "/contacts") } }) {
                        Icon(Icons.Outlined.Contacts, null, Modifier.size(18.dp)); Spacer(Modifier.size(8.dp)); Text("Contacts")
                    }
                }
                Section("Syncing")
                SyncRow(account, DavAccounts.CALENDAR, "Calendar", Icons.Outlined.CalendarMonth, tick) { on -> toggle(account, DavAccounts.CALENDAR, on) }
                SyncRow(account, DavAccounts.CONTACTS, "Contacts", Icons.Outlined.Contacts, tick) { on -> toggle(account, DavAccounts.CONTACTS, on) }
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp)) }
                ListItem(headlineContent = { Text("Sync now") }, supportingContent = { Text(pushProblem?.let { "Instant sync is off: $it. Changes still sync every 30 minutes." } ?: "Changes also sync on their own as they happen") },
                    leadingContent = { Icon(Icons.Outlined.Sync, null) }, modifier = Modifier.clickable { DavAccounts.syncNow(app, account); tick++ })
                ListItem(headlineContent = { Text("Change app password") }, supportingContent = { Text("If you revoked the old one in Mailflare") },
                    leadingContent = { Icon(Icons.Outlined.Key, null) }, modifier = Modifier.clickable { newPassword = "" })

                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                Section("Pebble")
                ListItem(
                    headlineContent = { Text("Calendar pins on your watch") },
                    supportingContent = { Text("In the Pebble app: Settings → Calendar → Calendars, tick the calendars under ${account.name}.") },
                    leadingContent = { Icon(Icons.Outlined.Watch, null) },
                )

                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                ListItem(headlineContent = { Text("Disconnect") }, supportingContent = { Text("Removes the calendar and contacts from this phone. They stay in Mailflare.") },
                    leadingContent = { Icon(Icons.Outlined.LinkOff, null) }, modifier = Modifier.clickable { askDisconnect = true })
            }
        }
    }

    if (askDisconnect && account != null) {
        AlertDialog(
            onDismissRequest = { askDisconnect = false },
            title = { Text("Disconnect calendar and contacts?") },
            text = { Text("The Mailflare calendar and contacts are removed from this phone and its apps. Nothing changes in Mailflare.") },
            confirmButton = {
                TextButton(onClick = {
                    askDisconnect = false
                    scope.launch {
                        withContext(Dispatchers.IO) { runCatching { CalendarPush.remove(app, account) } }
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
                            pushProblem = withContext(Dispatchers.IO) { runCatching { CalendarPush.ensure(app, a) }.getOrElse { it.message } }
                            problem = null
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

@Composable
private fun SyncRow(account: Account, authority: String, title: String, icon: androidx.compose.ui.graphics.vector.ImageVector, tick: Int, onToggle: (Boolean) -> Unit) {
    val context = LocalContext.current
    val on = remember(tick) { DavAccounts.isEnabled(account, authority) }
    val active = remember(tick) { ContentResolver.isSyncActive(account, authority) || ContentResolver.isSyncPending(account, authority) }
    val status = remember(tick) { SyncStatus.read(context, account, authority) }
    val line = when {
        !on -> "Off"
        active -> "Syncing…"
        status == null -> "Waiting to sync"
        status.error != null -> status.error
        else -> "Synced " + DateUtils.getRelativeTimeSpanString(status.at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
    }
    ListItem(
        headlineContent = { Text(title) },
        supportingContent = { Text(line, color = if (on && status?.error != null && !active) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) },
        leadingContent = { Icon(icon, null) },
        trailingContent = { Switch(on, onToggle) },
        modifier = Modifier.clickable { onToggle(!on) },
    )
}

@Composable
private fun Section(title: String) {
    Text(title, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp))
}

/** The https origin for what was typed as a server ("mail.example.com", a URL), or null. */
fun originOf(input: String): HttpUrl? {
    val t = input.trim().trimEnd('/')
    if (t.isEmpty()) return null
    val url = (if (t.startsWith("http://") || t.startsWith("https://")) t else "https://$t").toHttpUrlOrNull() ?: return null
    if (url.scheme != "https") return null
    return url.newBuilder().encodedPath("/").query(null).fragment(null).build()
}

/** Opens one of Mailflare's apps (the installed web app, when Chrome has it, or the browser). */
private fun openWeb(context: android.content.Context, origin: HttpUrl, path: String) {
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(origin.resolve(path).toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
