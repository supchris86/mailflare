package com.williamsfyi.post.settings

import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.PersonOutline
import androidx.compose.material.icons.outlined.GppGood
import androidx.compose.material.icons.outlined.Quickreply
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Unsubscribe
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsOff
import android.app.Application
import android.content.Intent
import android.provider.Settings as AndroidSettings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.BeachAccess
import androidx.compose.material.icons.outlined.Draw
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.DownloadForOffline
import androidx.compose.material.icons.outlined.DoneAll
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.FilterAlt
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Upload
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.CleaningServices
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.FormatSize
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Palette
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Swipe
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Undo
import androidx.compose.material.icons.outlined.Fingerprint
import androidx.compose.material.icons.outlined.PowerSettingsNew
import androidx.compose.material.icons.outlined.Timer
import android.content.Context
import android.content.ContextWrapper
import androidx.fragment.app.FragmentActivity
import com.williamsfyi.post.security.AppLock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.layout.size
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.material.icons.outlined.Check
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import rs.ltt.android.BuildConfig
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.RemoteImages
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.data.SwipeAction
import com.williamsfyi.post.data.await
import com.williamsfyi.post.signin.MailflareAuth
import com.williamsfyi.post.ui.Avatar
import com.williamsfyi.post.ui.ThemeMode
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.entity.AccountName
import rs.ltt.android.repository.MainRepository

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SettingsScreen(
    accountId: Long,
    settings: Settings,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onAddAccount: () -> Unit,
    onSignedOut: (remaining: Long?) -> Unit,
) {
    val context = LocalContext.current
    val app = context.applicationContext as Application
    var lockProblem by remember { mutableStateOf<String?>(null) }
    val prefs = remember { AppPrefs.get(app) }
    val scope = rememberCoroutineScope()
    var looking by remember { mutableStateOf(false) }
    val pickPhoto = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch(kotlinx.coroutines.Dispatchers.IO) { runCatching { com.williamsfyi.post.ui.AccountLook.setPhoto(context, accountId, uri) } }
    }
    if (looking) AccountLookDialog(accountId, onPhoto = { looking = false; pickPhoto.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly)) }) { looking = false }
    var backupMessage by remember { mutableStateOf<String?>(null) }
    val exportTo = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) scope.launch {
            backupMessage = runCatching { SettingsBackup.export(context, uri) }.fold({ "Exported $it settings." }, { "Couldn't export: ${it.message}" })
        }
    }
    val importFrom = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            backupMessage = runCatching { SettingsBackup.import(context, uri) }.fold({ "Imported $it settings." }, { "Couldn't import: ${it.message}" })
        }
    }
    val accounts by remember { MainRepository(app).accountNames }.observeAsState(emptyList())
    var choose by remember { mutableStateOf<String?>(null) }
    var signOut by remember { mutableStateOf<AccountName?>(null) }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    fun set(change: (Settings) -> Settings) = scope.launch { prefs.update(change) }

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text("Settings") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                scrollBehavior = scroll,
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState())) {
            Section("Accounts")
            accounts.forEach { a ->
                ListItem(
                    headlineContent = { Text(a.name) },
                    supportingContent = { Text(if (a.id == accountId) "Current account" else "Signed in") },
                    leadingContent = { com.williamsfyi.post.ui.AccountAvatar(a.id, a.name) },
                    trailingContent = { IconButton(onClick = { signOut = a }) { Icon(Icons.AutoMirrored.Outlined.Logout, "Sign out of ${a.name}") } },
                )
            }
            ListItem(headlineContent = { Text("Add another account") }, leadingContent = { Icon(Icons.Outlined.PersonAdd, null) }, modifier = Modifier.clickable(onClick = onAddAccount))
            if (com.williamsfyi.post.gateway.Gateway.available) ListItem(headlineContent = { Text("Add Gmail, Outlook or other email") }, supportingContent = { Text("iCloud, Yahoo, Fastmail, work mail and other IMAP mailboxes") },
                leadingContent = { Icon(Icons.Outlined.AlternateEmail, null) }, modifier = Modifier.clickable { onOpen("other-account") })

            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("This account")
            ListItem(headlineContent = { Text("Colour and photo") }, supportingContent = { Text("How this account looks in Post and its notifications") },
                leadingContent = { com.williamsfyi.post.ui.AccountAvatar(accountId, accounts.firstOrNull { it.id == accountId }?.name) }, modifier = Modifier.clickable { looking = true })
            ListItem(headlineContent = { Text("Signatures and names") }, supportingContent = { Text("How you appear when you send") },
                leadingContent = { Icon(Icons.Outlined.Draw, null) }, modifier = Modifier.clickable { onOpen("signatures") })
            ListItem(headlineContent = { Text("Vacation responder") }, supportingContent = { Text("Automatic replies while you're away") },
                leadingContent = { Icon(Icons.Outlined.BeachAccess, null) }, modifier = Modifier.clickable { onOpen("vacation") })
            ListItem(headlineContent = { Text("Labels") }, supportingContent = { Text("Create, rename and delete labels") },
                leadingContent = { Icon(Icons.AutoMirrored.Outlined.Label, null) }, modifier = Modifier.clickable { onOpen("folders") })
            // Mailflare accounts use Mailflare's inbox rules; other JMAP servers get their Sieve filters.
            var kind by remember(accountId) { mutableStateOf<String?>(null) }
            LaunchedEffect(accountId) {
                kind = when {
                    prefs.mailflareOrigin(accountId) != null -> "mailflare"
                    runCatching { com.williamsfyi.post.gateway.Gateway.isGatewayHost(AppDatabase.getInstance(app).accountDao().getAccountFuture(accountId).await().credentials.sessionResource?.toString()) }.getOrDefault(false) -> "gateway"
                    else -> "jmap"
                }
            }
            if (kind == "mailflare") ListItem(headlineContent = { Text("Inbox rules") }, supportingContent = { Text("Mailflare's rules: sort, mark as spam or forward new mail") },
                leadingContent = { Icon(Icons.Outlined.FilterAlt, null) }, modifier = Modifier.clickable { onOpen("rules") })
            if (kind == "jmap") ListItem(headlineContent = { Text("Filter rules") }, supportingContent = { Text("Your server's Sieve filters: sort, star, forward or delete new mail") },
                leadingContent = { Icon(Icons.Outlined.FilterAlt, null) }, modifier = Modifier.clickable { onOpen("sieve") })
            var blockedOpen by remember { mutableStateOf(false) }
            if (blockedOpen) com.williamsfyi.post.settings.BlockedSendersDialog(accountId) { blockedOpen = false }
            ListItem(headlineContent = { Text("Blocked senders") }, supportingContent = { Text("People whose mail goes straight to Spam") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.Block, null) }, modifier = Modifier.clickable { blockedOpen = true })
            // OpenKeychain (OpenPGP), when it's installed.
            if (com.williamsfyi.post.pgp.OpenPgp.installed(context)) {
                var pgpOn by remember(accountId) { mutableStateOf(com.williamsfyi.post.pgp.OpenPgp.enabled(context, accountId)) }
                ListItem(headlineContent = { Text("OpenKeychain") },
                    supportingContent = { Text(if (pgpOn) "Reads OpenPGP mail Autocrypt can't open, and can sign or encrypt what you send (⋮ in Compose)" else "Use your OpenKeychain keys for OpenPGP mail") },
                    leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.Key, null) },
                    trailingContent = { Switch(pgpOn, { v -> com.williamsfyi.post.pgp.OpenPgp.setEnabled(context, accountId, v); pgpOn = v }) },
                    modifier = Modifier.clickable { val v = !pgpOn; com.williamsfyi.post.pgp.OpenPgp.setEnabled(context, accountId, v); pgpOn = v })
                if (pgpOn && com.williamsfyi.post.pgp.OpenPgp.signKey(context, accountId) != 0L) {
                    ListItem(headlineContent = { Text("Signing key") },
                        supportingContent = { Text("Chosen in OpenKeychain. Clear it to choose again the next time you sign") },
                        trailingContent = { TextButton(onClick = { com.williamsfyi.post.pgp.OpenPgp.setSignKey(context, accountId, 0L); pgpOn = pgpOn }) { Text("Clear") } })
                }
            }
            var smimeAlias by remember(accountId) { mutableStateOf(com.williamsfyi.post.smime.SMime.alias(context, accountId)) }
            ListItem(headlineContent = { Text("S/MIME certificate") },
                supportingContent = { Text(smimeAlias?.let { "Using “$it” to decrypt and sign" } ?: "Choose a certificate installed in Android's settings, to read S/MIME mail (and send it, where the server sends mail unchanged; Mailflare doesn't)") },
                leadingContent = { Icon(Icons.Outlined.VerifiedUser, null) },
                trailingContent = { if (smimeAlias != null) TextButton(onClick = { com.williamsfyi.post.smime.SMime.setAlias(context, accountId, null); smimeAlias = null }) { Text("Remove") } },
                modifier = Modifier.clickable {
                    (context as? android.app.Activity)?.let { act ->
                        android.security.KeyChain.choosePrivateKeyAlias(act, { alias ->
                            if (alias != null) { com.williamsfyi.post.smime.SMime.setAlias(context, accountId, alias); smimeAlias = alias }
                        }, null, null, null, -1, smimeAlias)
                    }
                })
            ListItem(headlineContent = { Text("Encryption") }, supportingContent = { Text("End-to-end encrypted mail and your key") },
                leadingContent = { Icon(Icons.Outlined.Lock, null) }, modifier = Modifier.clickable { onOpen("encryption") })

            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("General")
            ListItem(headlineContent = { Text("Theme") }, supportingContent = { Text(settings.theme.label()) },
                leadingContent = { Icon(Icons.Outlined.Palette, null) }, modifier = Modifier.clickable { choose = "theme" })
            ListItem(
                headlineContent = { Text("Dynamic colour") }, supportingContent = { Text("Match your wallpaper's colours") },
                trailingContent = { Switch(settings.dynamicColor, { v -> set { it.copy(dynamicColor = v) } }) },
                modifier = Modifier.clickable { set { it.copy(dynamicColor = !it.dynamicColor) } },
            )
            ListItem(headlineContent = { Text("Swipe right") }, supportingContent = { Text(settings.swipeLeft.label()) },
                leadingContent = { Icon(Icons.Outlined.Swipe, null) }, modifier = Modifier.clickable { choose = "left" })
            ListItem(headlineContent = { Text("Swipe left") }, supportingContent = { Text(settings.swipeRight.label()) },
                leadingContent = { Icon(Icons.Outlined.Swipe, null) }, modifier = Modifier.clickable { choose = "right" })
            ListItem(
                headlineContent = { Text("Focused inbox") }, supportingContent = { Text("Focused and Other tabs when Mailflare's Promotions is on") },
                leadingContent = { Icon(Icons.Outlined.Inbox, null) },
                trailingContent = { Switch(settings.focusedInbox, { v -> set { it.copy(focusedInbox = v) } }) },
                modifier = Modifier.clickable { set { it.copy(focusedInbox = !it.focusedInbox) } },
            )
            ListItem(headlineContent = { Text("Images from the web") }, supportingContent = { Text(settings.remoteImages.label()) },
                leadingContent = { Icon(Icons.Outlined.Image, null) }, modifier = Modifier.clickable { choose = "images" })
            ListItem(headlineContent = { Text("Undo send") }, supportingContent = { Text(if (settings.undoSendSeconds == 0) "Off" else "${settings.undoSendSeconds} seconds") },
                leadingContent = { Icon(Icons.Outlined.Undo, null) }, modifier = Modifier.clickable { choose = "undo" })
            ListItem(
                headlineContent = { Text("Forgotten attachment check") }, supportingContent = { Text("Ask before sending when you mention an attachment but none is added") },
                leadingContent = { Icon(Icons.Outlined.AttachFile, null) },
                trailingContent = { Switch(settings.attachmentReminder, { v -> set { it.copy(attachmentReminder = v) } }) },
                modifier = Modifier.clickable { set { it.copy(attachmentReminder = !it.attachmentReminder) } },
            )
            ListItem(headlineContent = { Text("Large recipient list check") }, supportingContent = { Text(if (settings.manyRecipients == 0) "Off" else "Ask before sending to ${settings.manyRecipients} or more people") },
                leadingContent = { Icon(Icons.Outlined.Groups, null) }, modifier = Modifier.clickable { choose = "many" })
            ListItem(
                headlineContent = { Text("Notifications") }, supportingContent = { Text("Instant mail, quick actions, quiet hours, sounds") },
                leadingContent = { Icon(Icons.Outlined.Notifications, null) },
                modifier = Modifier.clickable { onOpen("notifications") },
            )
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("Reading")
            ListItem(
                headlineContent = { Text("Mark as read when opened") }, supportingContent = { Text("Off: conversations stay unread until you mark them read") },
                leadingContent = { Icon(Icons.Outlined.MarkEmailRead, null) },
                trailingContent = { Switch(settings.markReadOnOpen, { v -> set { it.copy(markReadOnOpen = v) } }) },
                modifier = Modifier.clickable { set { it.copy(markReadOnOpen = !it.markReadOnOpen) } },
            )
            ListItem(
                headlineContent = { Text("Sender logos") }, supportingContent = { Text("Show companies' logos instead of initials (fetched from Google's icon service)") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.Storefront, null) },
                trailingContent = { Switch(settings.senderLogos, { v -> set { it.copy(senderLogos = v) } }) },
                modifier = Modifier.clickable { set { it.copy(senderLogos = !it.senderLogos) } },
            )
            val photoCtx = androidx.compose.ui.platform.LocalContext.current
            val askContacts = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
                com.williamsfyi.post.ui.ContactPhotos.reset()
                if (ok) set { it.copy(contactPhotos = true) }
            }
            fun toggleContactPhotos(on: Boolean) {
                if (on && !com.williamsfyi.post.ui.ContactPhotos.allowed(photoCtx)) askContacts.launch(android.Manifest.permission.READ_CONTACTS)
                else set { it.copy(contactPhotos = on) }
            }
            val photosOn = settings.contactPhotos && com.williamsfyi.post.ui.ContactPhotos.allowed(photoCtx)
            ListItem(
                headlineContent = { Text("Contact photos") }, supportingContent = { Text("Show people's photos from your phone's contacts. Read on your phone only.") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.PersonOutline, null) },
                trailingContent = { Switch(photosOn, { v -> toggleContactPhotos(v) }) },
                modifier = Modifier.clickable { toggleContactPhotos(!photosOn) },
            )
            ListItem(
                headlineContent = { Text("Block email trackers") }, supportingContent = { Text("Remove hidden pixels that tell senders when you open their mail") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.GppGood, null) },
                trailingContent = { Switch(settings.blockTrackers, { v -> set { it.copy(blockTrackers = v) } }) },
                modifier = Modifier.clickable { set { it.copy(blockTrackers = !it.blockTrackers) } },
            )
            ListItem(
                headlineContent = { Text("Smart replies") }, supportingContent = { Text("Quick reply suggestions under the newest message, made on your phone") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.Quickreply, null) },
                trailingContent = { Switch(settings.smartReplies, { v -> set { it.copy(smartReplies = v) } }) },
                modifier = Modifier.clickable { set { it.copy(smartReplies = !it.smartReplies) } },
            )
            ListItem(
                headlineContent = { Text("Reply nudges") }, supportingContent = { Text("Show people waiting 3 to 14 days for your reply at the top of the inbox") },
                leadingContent = { Icon(androidx.compose.material.icons.Icons.Outlined.NotificationsActive, null) },
                trailingContent = { Switch(settings.nudges, { v -> set { it.copy(nudges = v) } }) },
                modifier = Modifier.clickable { set { it.copy(nudges = !it.nudges) } },
            )
            ListItem(
                headlineContent = { Text("Read receipts") }, supportingContent = { Text("Ask before sending one when a sender requests it") },
                leadingContent = { Icon(Icons.Outlined.DoneAll, null) },
                trailingContent = { Switch(settings.readReceipts, { v -> set { it.copy(readReceipts = v) } }) },
                modifier = Modifier.clickable { set { it.copy(readReceipts = !it.readReceipts) } },
            )
            ListItem(
                headlineContent = { Text("Download messages in advance") }, supportingContent = { Text("On Wi-Fi, keeps your newest mail's full text on the phone for reading offline") },
                leadingContent = { Icon(Icons.Outlined.DownloadForOffline, null) },
                trailingContent = { Switch(settings.downloadAhead, { v -> set { it.copy(downloadAhead = v) }; com.williamsfyi.post.data.DownloadAhead.schedule(context, v) }) },
                modifier = Modifier.clickable { val v = !settings.downloadAhead; set { it.copy(downloadAhead = v) }; com.williamsfyi.post.data.DownloadAhead.schedule(context, v) },
            )
            ListItem(headlineContent = { Text("Text size") }, supportingContent = { Text("${settings.textSize}%") },
                leadingContent = { Icon(Icons.Outlined.FormatSize, null) }, modifier = Modifier.clickable { choose = "textsize" })
            ListItem(
                headlineContent = { Text("Check links before opening") }, supportingContent = { Text("Shows where a link goes, with Open and Copy") },
                leadingContent = { Icon(Icons.Outlined.Link, null) },
                trailingContent = { Switch(settings.confirmLinks, { v -> set { it.copy(confirmLinks = v) } }) },
                modifier = Modifier.clickable { set { it.copy(confirmLinks = !it.confirmLinks) } },
            )
            ListItem(
                headlineContent = { Text("Remove link tracking") }, supportingContent = { Text("Strips utm_, fbclid, gclid and similar from links you open") },
                leadingContent = { Icon(Icons.Outlined.CleaningServices, null) },
                trailingContent = { Switch(settings.cleanLinks, { v -> set { it.copy(cleanLinks = v) } }) },
                modifier = Modifier.clickable { set { it.copy(cleanLinks = !it.cleanLinks) } },
            )
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("Privacy and startup")
            // App lock: switching it either way asks first, so someone else holding the phone can't turn it off.
            fun toggleLock(on: Boolean) {
                AppLock.unavailable(context)?.let { if (on) { lockProblem = it; return } }
                val activity = context.findActivity()
                if (activity == null) { set { it.copy(appLock = on) }; return }
                AppLock.ask(activity, if (on) "Turn on app lock" else "Turn off app lock", "Confirm it's you") { ok -> if (ok) set { it.copy(appLock = on) } }
            }
            ListItem(
                headlineContent = { Text("App lock") },
                supportingContent = { Text("Ask for your fingerprint, face or screen lock to open Post") },
                leadingContent = { Icon(Icons.Outlined.Fingerprint, null) },
                trailingContent = { Switch(settings.appLock, { v -> toggleLock(v) }) },
                modifier = Modifier.clickable { toggleLock(!settings.appLock) },
            )
            if (settings.appLock) {
                ListItem(headlineContent = { Text("Lock after") }, supportingContent = { Text(lockAfterLabel(settings.lockAfterSeconds)) },
                    leadingContent = { Icon(Icons.Outlined.Timer, null) }, modifier = Modifier.clickable { choose = "lockafter" })
            }
            ListItem(
                headlineContent = { Text("Start when the phone starts") },
                supportingContent = { Text("Keeps new mail coming after a restart. When off, Post stays closed until you open it, which can let the phone start a little faster. Firebase push notifications arrive either way; with Always connected, mail waits until you open Post.") },
                leadingContent = { Icon(Icons.Outlined.PowerSettingsNew, null) },
                trailingContent = { Switch(settings.startAtBoot, { v -> set { it.copy(startAtBoot = v) } }) },
                modifier = Modifier.clickable { set { it.copy(startAtBoot = !it.startAtBoot) } },
            )
            ListItem(headlineContent = { Text("Export settings") }, supportingContent = { Text("Save your settings to a file (accounts and keys aren't included)") },
                leadingContent = { Icon(Icons.Outlined.Upload, null) }, modifier = Modifier.clickable { exportTo.launch("post-settings.json") })
            ListItem(headlineContent = { Text("Import settings") }, supportingContent = { Text("Load settings from a file you exported") },
                leadingContent = { Icon(Icons.Outlined.Download, null) }, modifier = Modifier.clickable { importFrom.launch(arrayOf("application/json", "text/plain", "*/*")) })
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            ListItem(headlineContent = { Text("About Post") }, supportingContent = { Text("Version ${BuildConfig.VERSION_NAME} · licences") },
                leadingContent = { Icon(Icons.Outlined.Info, null) }, modifier = Modifier.clickable { onOpen("about") })
        }
    }

    when (choose) {
        "theme" -> Choice("Theme", ThemeMode.entries, settings.theme, { it.label() }, { v -> set { it.copy(theme = v) } }) { choose = null }
        "left" -> Choice("Swipe right", SwipeAction.entries, settings.swipeLeft, { it.label() }, { v -> set { it.copy(swipeLeft = v) } }) { choose = null }
        "right" -> Choice("Swipe left", SwipeAction.entries, settings.swipeRight, { it.label() }, { v -> set { it.copy(swipeRight = v) } }) { choose = null }
        "images" -> Choice("Images from the web", RemoteImages.entries, settings.remoteImages, { it.label() }, { v -> set { it.copy(remoteImages = v) } }) { choose = null }
        "lockafter" -> Choice("Lock after", listOf(0, 60, 300, 900), settings.lockAfterSeconds, { lockAfterLabel(it) }, { v -> set { it.copy(lockAfterSeconds = v) } }) { choose = null }
        "many" -> Choice("Large recipient list check", listOf(0, 5, 10, 20, 50), settings.manyRecipients, { if (it == 0) "Off" else "$it or more" }, { v -> set { it.copy(manyRecipients = v) } }) { choose = null }
        "textsize" -> Choice("Text size", listOf(75, 90, 100, 115, 130, 150, 175, 200), settings.textSize, { "$it%" }, { v -> set { it.copy(textSize = v) } }) { choose = null }
        "undo" -> Choice("Undo send", listOf(0, 5, 10, 20, 30), settings.undoSendSeconds, { if (it == 0) "Off" else "$it seconds" }, { v -> set { it.copy(undoSendSeconds = v) } }) { choose = null }
    }

    backupMessage?.let { m ->
        AlertDialog(onDismissRequest = { backupMessage = null }, title = { Text("Settings") }, text = { Text(m) },
            confirmButton = { TextButton(onClick = { backupMessage = null }) { Text("OK") } })
    }
    lockProblem?.let { why ->
        AlertDialog(
            onDismissRequest = { lockProblem = null },
            title = { Text("App lock isn't available") },
            text = { Text(why) },
            confirmButton = { TextButton(onClick = { lockProblem = null }) { Text("OK") } },
        )
    }

    signOut?.let { a ->
        AlertDialog(
            onDismissRequest = { signOut = null },
            title = { Text("Sign out of ${a.name}?") },
            text = { Text("Its mail is removed from this phone. Your mail stays on the server.") },
            confirmButton = {
                TextButton(onClick = {
                    signOut = null
                    scope.launch {
                        // A Mailflare device key is revoked on the server too, so it disappears from Settings → Devices.
                        val origin = prefs.mailflareOrigin(a.id)?.toHttpUrlOrNull()
                        if (origin != null) {
                            val creds = runCatching { AppDatabase.getInstance(app).accountDao().getAccountFuture(a.id).await() }.getOrNull()
                            // Stop Google push first, while the key still works at the Worker.
                            creds?.let { runCatching { com.williamsfyi.post.push.GooglePush.remove(app, it) } }
                            creds?.credentials?.let { c -> runCatching { MailflareAuth.revoke(origin, c.password) } }
                            // The session other Post apps signed in through goes too.
                            com.williamsfyi.post.signin.MailflareSso.forget(app)
                        }
                        // An IMAP mailbox (through the gateway inside Post) is removed from the gateway too.
                        runCatching {
                            val acc = AppDatabase.getInstance(app).accountDao().getAccountFuture(a.id).await()
                            if (com.williamsfyi.post.gateway.Gateway.isGatewayHost(acc.credentials.sessionResource?.toString())) {
                                com.williamsfyi.post.gateway.Gateway.remove(app, acc.accountId)
                            }
                        }
                        runCatching { MainRepository(app).removeAccountAsync(a.id).await() }
                        prefs.forgetAccount(a.id)
                        com.williamsfyi.post.push.NotifySettings.forget(app, a.id)
                        com.williamsfyi.post.push.InstantMailService.start(app)
                        val left = accounts.firstOrNull { it.id != a.id }?.id
                        onSignedOut(left)
                    }
                }) { Text("Sign out") }
            },
            dismissButton = { TextButton(onClick = { signOut = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun Section(title: String) {
    Text(title, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp))
}

@Composable
private fun <T> Choice(title: String, options: List<T>, current: T, label: (T) -> String, onPick: (T) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column {
                options.forEach { o ->
                    ListItem(
                        headlineContent = { Text(label(o)) },
                        leadingContent = { RadioButton(selected = o == current, onClick = null) },
                        modifier = Modifier.selectable(o == current) { onPick(o); onDismiss() },
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}

fun ThemeMode.label() = when (this) { ThemeMode.SYSTEM -> "System default"; ThemeMode.LIGHT -> "Light"; ThemeMode.DARK -> "Dark" }
fun SwipeAction.label() = when (this) {
    SwipeAction.ARCHIVE -> "Archive"; SwipeAction.DELETE -> "Delete"; SwipeAction.READ_UNREAD -> "Mark read"
    SwipeAction.STAR -> "Star"; SwipeAction.NONE -> "None"
}
fun RemoteImages.label() = when (this) {
    RemoteImages.ASK -> "Ask before showing"; RemoteImages.ALWAYS -> "Always show"; RemoteImages.NEVER -> "Never show"
}

fun lockAfterLabel(seconds: Int) = when (seconds) {
    0 -> "Immediately"; 60 -> "After 1 minute"; else -> "After ${seconds / 60} minutes"
}

/** The activity behind a Compose context (Android's fingerprint prompt needs it). */
private fun Context.findActivity(): FragmentActivity? {
    var c: Context? = this
    while (c is ContextWrapper) { if (c is FragmentActivity) return c; c = c.baseContext }
    return null
}

/** An account's colour and photo (Sterna's per-account look). */
@Composable
private fun AccountLookDialog(accountId: Long, onPhoto: () -> Unit, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val v by com.williamsfyi.post.ui.AccountLook.version.collectAsState()
    val current = remember(v) { com.williamsfyi.post.ui.AccountLook.color(context, accountId) }
    val hasPhoto = remember(v) { com.williamsfyi.post.ui.AccountLook.photo(context, accountId) != null }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Colour and photo") },
        text = {
            Column {
                androidx.compose.foundation.layout.FlowRow(horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp)) {
                    com.williamsfyi.post.ui.AccountLook.colors.forEach { c ->
                        androidx.compose.foundation.layout.Box(
                            Modifier.size(40.dp).clip(androidx.compose.foundation.shape.CircleShape).background(androidx.compose.ui.graphics.Color(c))
                                .clickable { com.williamsfyi.post.ui.AccountLook.setColor(context, accountId, c) },
                            contentAlignment = androidx.compose.ui.Alignment.Center,
                        ) { if (current == c) Icon(Icons.Outlined.Check, "Chosen", tint = androidx.compose.ui.graphics.Color.White) }
                    }
                }
                TextButton(onClick = { com.williamsfyi.post.ui.AccountLook.setColor(context, accountId, null) }) { Text("Automatic colour") }
                androidx.compose.foundation.layout.Row {
                    TextButton(onClick = onPhoto) { Text(if (hasPhoto) "Change photo" else "Choose a photo") }
                    if (hasPhoto) TextButton(onClick = { com.williamsfyi.post.ui.AccountLook.setPhoto(context, accountId, null) }) { Text("Remove photo") }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
    )
}
