package com.williamsfyi.post.settings

import android.app.Application
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.home.labelsOnly
import com.williamsfyi.post.ui.EmptyState
import com.williamsfyi.post.ui.roleIcon
import com.williamsfyi.post.ui.roleName
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.launch
import rs.ltt.android.BuildConfig
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.jmap.common.entity.Identity

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SubScreen(title: String, onBack: () -> Unit, snackbar: SnackbarHostState? = null, fab: @Composable () -> Unit = {}, content: @Composable () -> Unit) {
    Scaffold(
        topBar = { TopAppBar(title = { Text(title) }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }) },
        floatingActionButton = fab,
        snackbarHost = { if (snackbar != null) SnackbarHost(snackbar) },
    ) { padding -> Box(Modifier.fillMaxSize().padding(padding)) { content() } }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Loading() = Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }

// Signatures: each sending identity's name and plain-text signature (Identity/set).

@Composable
fun SignaturesScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    var list by remember { mutableStateOf<List<Identity>?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<Identity?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { runCatching { extras.identities() }.onSuccess { list = it }.onFailure { failure = it.message ?: "Couldn't load" } }
    SubScreen("Signatures and names", onBack, snackbar) {
        when {
            failure != null -> EmptyState(Icons.Outlined.Edit, "Couldn't load your identities", failure)
            list == null -> Loading()
            else -> Column(Modifier.verticalScroll(rememberScrollState())) {
                list!!.forEach { id ->
                    ListItem(
                        headlineContent = { Text(id.name?.ifBlank { null } ?: id.email) },
                        supportingContent = { Text(id.email + "\n" + (id.textSignature?.ifBlank { null } ?: "No signature"), maxLines = 3) },
                        trailingContent = { Icon(Icons.Outlined.Edit, "Edit") },
                        modifier = Modifier.clickable { editing = id },
                    )
                }
            }
        }
    }
    editing?.let { id ->
        var name by remember(id) { mutableStateOf(id.name.orEmpty()) }
        var sig by remember(id) { mutableStateOf(id.textSignature.orEmpty()) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text(id.email) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(name, { name = it }, label = { Text("Name people see") }, singleLine = true)
                    OutlinedTextField(sig, { sig = it }, label = { Text("Signature") }, modifier = Modifier.heightIn(min = 120.dp))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    editing = null
                    scope.launch {
                        runCatching { extras.setIdentity(id.id, name, sig) }
                            .onSuccess { list = runCatching { extras.identities() }.getOrNull() ?: list; snackbar.showSnackbar("Saved") }
                            .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save") }
                    }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } },
        )
    }
}

// Vacation responder (VacationResponse/set), when the server supports it.

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VacationScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    var supported by remember { mutableStateOf<Boolean?>(null) }
    var enabled by remember { mutableStateOf(false) }
    var subject by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    var from by remember { mutableStateOf<LocalDate?>(null) }
    var to by remember { mutableStateOf<LocalDate?>(null) }
    var picking by remember { mutableStateOf<String?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        supported = extras.supportsVacation()
        if (supported == true) runCatching { extras.vacation() }.getOrNull()?.let { v ->
            enabled = v.isEnabled == true; subject = v.subject.orEmpty(); text = v.textBody.orEmpty()
            from = v.fromDate?.atZone(ZoneId.systemDefault())?.toLocalDate(); to = v.toDate?.atZone(ZoneId.systemDefault())?.toLocalDate()
        }
    }
    SubScreen("Vacation responder", onBack, snackbar) {
        when (supported) {
            null -> Loading()
            false -> EmptyState(Icons.Outlined.Edit, "Not available on this server", "Your mail server doesn't offer automatic replies over JMAP. Set them up in its web app instead.")
            true -> Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                ListItem(headlineContent = { Text("Automatic replies") }, supportingContent = { Text(if (enabled) "On" else "Off") },
                    trailingContent = { Switch(enabled, { enabled = it }) })
                val fmt = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { picking = "from" }) { Text("From: " + (from?.let(fmt::format) ?: "now")) }
                    OutlinedButton(onClick = { picking = "to" }) { Text("Until: " + (to?.let(fmt::format) ?: "turned off")) }
                }
                OutlinedTextField(subject, { subject = it }, label = { Text("Subject (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(text, { text = it }, label = { Text("Message") }, modifier = Modifier.fillMaxWidth().heightIn(min = 180.dp))
                Button(onClick = {
                    scope.launch {
                        val zone = ZoneId.systemDefault()
                        runCatching {
                            extras.setVacation(enabled, subject, text, from?.atStartOfDay(zone)?.toInstant(), to?.plusDays(1)?.atStartOfDay(zone)?.toInstant())
                        }.onSuccess { snackbar.showSnackbar(if (enabled) "Automatic replies are on" else "Automatic replies are off") }
                            .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save") }
                    }
                }, modifier = Modifier.align(Alignment.End)) { Text("Save") }
            }
        }
    }
    picking?.let { which ->
        val state = rememberDatePickerState()
        DatePickerDialog(
            onDismissRequest = { picking = null },
            confirmButton = {
                TextButton(onClick = {
                    val d = state.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate() }
                    if (which == "from") from = d else to = d
                    picking = null
                }) { Text("OK") }
            },
            dismissButton = { TextButton(onClick = { if (which == "from") from = null else to = null; picking = null }) { Text("Clear") } },
        ) { DatePicker(state) }
    }
}

// Labels: create, rename and delete (Mailbox/set; a label is a mailbox without a role).

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun FoldersScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    val boxes by remember(accountId) { LttrsRepository(app, accountId).mailboxes }.observeAsState(emptyList())
    var dialog by remember { mutableStateOf<Pair<String?, String>?>(null) } // (id or null for new, name)
    var deleting by remember { mutableStateOf<Pair<String, String>?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    SubScreen("Labels", onBack, snackbar, fab = {
        ExtendedFloatingActionButton(onClick = { dialog = null to "" }, icon = { Icon(Icons.Outlined.Add, null) }, text = { Text("New label") })
    }) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            boxes.labelsOnly().sortedWith(compareBy({ it.sortOrder ?: 0 }, { it.name?.lowercase() })).forEach { mb ->
                ListItem(
                    headlineContent = { Text(roleName(mb.role, mb.name)) },
                    supportingContent = { Text("${mb.totalEmails ?: 0} messages") },
                    leadingContent = { Icon(Icons.AutoMirrored.Outlined.Label, null) },
                    trailingContent = {
                        if (mb.role == null) Row {
                            IconButton(onClick = { dialog = mb.id to mb.name }) { Icon(Icons.Outlined.Edit, "Rename ${mb.name}") }
                            IconButton(onClick = { deleting = mb.id to mb.name }) { Icon(Icons.Outlined.Delete, "Delete ${mb.name}") }
                        }
                    },
                )
            }
            Spacer(Modifier.height(96.dp))
        }
    }
    dialog?.let { (id, start) ->
        var name by remember(id) { mutableStateOf(start) }
        AlertDialog(
            onDismissRequest = { dialog = null },
            title = { Text(if (id == null) "New label" else "Rename label") },
            text = { OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true) },
            confirmButton = {
                TextButton(enabled = name.isNotBlank(), onClick = {
                    dialog = null
                    scope.launch {
                        runCatching { if (id == null) extras.createFolder(name.trim(), null) else extras.renameFolder(id, name.trim()) }
                            .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save the label") }
                    }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text("Cancel") } },
        )
    }
    deleting?.let { (id, name) ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete “$name”?") },
            text = { Text("Only empty labels can be deleted. Remove it from its conversations first.") },
            confirmButton = {
                TextButton(onClick = {
                    deleting = null
                    scope.launch { runCatching { extras.deleteFolder(id) }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't delete") } }
                }) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
fun AboutScreen(onBack: () -> Unit) {
    val uri = LocalUriHandler.current
    SubScreen("About Post", onBack) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Post ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.headlineSmall)
            Text("An email app for Mailflare and any other JMAP mail server.")
            Text("Built on Ltt.rs by Daniel Gultsch (Apache License 2.0), whose database, sync and push code this app uses, and the jmap-mua library. Features inspired by Twake Mail by LINAGORA.", style = MaterialTheme.typography.bodyMedium)
            Text("This app is free software under the GNU General Public License v3.", style = MaterialTheme.typography.bodyMedium)
            TextButton(onClick = { uri.openUri(PRIVACY_POLICY_URL) }) { Text("Privacy policy") }
            TextButton(onClick = { uri.openUri("https://codeberg.org/iNPUTmice/lttrs-android") }) { Text("Ltt.rs source code") }
            TextButton(onClick = { uri.openUri("https://www.apache.org/licenses/LICENSE-2.0") }) { Text("Apache License 2.0") }
            TextButton(onClick = { uri.openUri("https://www.gnu.org/licenses/gpl-3.0.html") }) { Text("GNU GPL v3") }
            Spacer(Modifier.size(8.dp))
        }
    }
}

/** Post's privacy policy, also linked from the Play Store listing. */
const val PRIVACY_POLICY_URL = "https://williamsfyi.com/post/privacy"

// Encryption: Autocrypt (OpenPGP) end to end, with the key backed up to the mailbox.

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun EncryptionScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val encryption = remember(accountId) { com.williamsfyi.post.data.Encryption(app, accountId) }
    val vm: rs.ltt.android.ui.model.AutocryptViewModel = androidx.lifecycle.viewmodel.compose.viewModel(
        key = "autocrypt-$accountId", factory = rs.ltt.android.ui.model.AutocryptViewModel.Factory(app, accountId),
    )
    val enabled by vm.isAutocryptEnabled.observeAsState()
    val preference by vm.encryptionPreference.observeAsState()
    val error by vm.errorMessage.observeAsState()
    var support by remember { mutableStateOf<com.williamsfyi.post.data.Encryption.Support?>(null) }
    var busy by remember { mutableStateOf(false) }
    var shownCode by remember { mutableStateOf<String?>(null) }
    var restoring by remember { mutableStateOf<String?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { support = encryption.support() }
    LaunchedEffect(error) { error?.takeIf { it.isConsumable }?.consume()?.let { snackbar.showSnackbar(it) } }
    SubScreen("Encryption", onBack, snackbar) {
        when (support) {
            null -> Loading()
            com.williamsfyi.post.data.Encryption.Support.MAILFLARE -> EmptyState(
                Icons.Outlined.Lock, "Not available on Mailflare yet",
                "End-to-end encryption needs the server to send your mail exactly as Post writes it and to pass on the " +
                    "key details in incoming mail. Mailflare doesn't do either yet, so Post leaves encryption off for this account. " +
                    "Your mail is still protected on the way to and from your server.",
            )
            else -> Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
                ListItem(
                    headlineContent = { Text("End-to-end encryption") },
                    supportingContent = { Text("Share your key with the people you write to, and encrypt mail to anyone who has shared theirs. Only you and them can read it.") },
                    trailingContent = { Switch(enabled == true, { vm.setAutocryptEnabled(it) }) },
                )
                ListItem(
                    headlineContent = { Text("Encrypt by default") },
                    supportingContent = { Text("Tell others you prefer encrypted mail. When both sides prefer it, new mail is encrypted automatically.") },
                    trailingContent = {
                        Switch(preference == rs.ltt.autocrypt.client.header.EncryptionPreference.MUTUAL, {
                            vm.setEncryptionPreference(if (it) rs.ltt.autocrypt.client.header.EncryptionPreference.MUTUAL else rs.ltt.autocrypt.client.header.EncryptionPreference.NO_PREFERENCE)
                        }, enabled = enabled == true)
                    },
                )
                Text("Your key", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp))
                Text(
                    "Your secret key lives on this phone. Back it up to read encrypted mail on another device or after reinstalling Post.",
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
                Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(enabled = !busy, onClick = {
                        scope.launch {
                            busy = true
                            runCatching { encryption.backUp() }
                                .onSuccess { shownCode = it }
                                .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save the backup") }
                            busy = false
                        }
                    }) { Text("Back up key") }
                    OutlinedButton(enabled = !busy, onClick = {
                        scope.launch {
                            busy = true
                            runCatching { encryption.findBackup() }
                                .onSuccess { if (it == null) snackbar.showSnackbar("No key backup found in your mailbox") else restoring = it }
                                .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't look for a backup") }
                            busy = false
                        }
                    }) { Text("Restore from backup") }
                }
                if (busy) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { LoadingIndicator(Modifier.size(36.dp)) }
            }
        }
    }
    shownCode?.let { code ->
        val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
        AlertDialog(
            onDismissRequest = {},
            title = { Text("Write down this setup code") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Your key is saved in your mailbox as \"Autocrypt Setup Message\", locked with this code. You'll need it to restore the key. Post can't show it again.")
                    androidx.compose.foundation.text.selection.SelectionContainer {
                        Text(com.williamsfyi.post.data.Encryption.formatSetupCode(code), style = MaterialTheme.typography.titleMedium,
                            fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace, modifier = Modifier.semantics { contentDescription = "Setup code" })
                    }
                }
            },
            confirmButton = { TextButton(onClick = { shownCode = null }) { Text("I've written it down") } },
            dismissButton = { TextButton(onClick = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(com.williamsfyi.post.data.Encryption.formatSetupCode(code))) }) { Text("Copy") } },
        )
    }
    restoring?.let { message ->
        var typed by remember { mutableStateOf("") }
        val parsed = com.williamsfyi.post.data.Encryption.parseSetupCode(typed)
        AlertDialog(
            onDismissRequest = { restoring = null },
            title = { Text("Restore your key") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Found a key backup in your mailbox. Enter the 36-digit setup code shown when it was made. This replaces the key on this phone.")
                    OutlinedTextField(typed, { typed = it }, label = { Text("Setup code") },
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number),
                        supportingText = { Text("${typed.count(Char::isDigit)} of 36 digits") }, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                TextButton(enabled = parsed != null, onClick = {
                    restoring = null
                    scope.launch {
                        busy = true
                        runCatching { encryption.restore(message, parsed!!) }
                            .onSuccess { snackbar.showSnackbar("Key restored") }
                            .onFailure { snackbar.showSnackbar("That code didn't unlock the backup") }
                        busy = false
                    }
                }) { Text("Restore") }
            },
            dismissButton = { TextButton(onClick = { restoring = null }) { Text("Cancel") } },
        )
    }
}
