package com.williamsfyi.post.compose

import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.ShortText
import android.app.Application
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.LockOpen
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import com.williamsfyi.post.i18n.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import rs.ltt.android.repository.ContactRepository
import rs.ltt.android.ui.ComposeAction
import rs.ltt.android.ui.model.ComposeViewModel
import rs.ltt.jmap.mua.util.MailToUri
import rs.ltt.jmap.mua.util.EmailAddressUtil

data class ComposeArgs(
    val action: ComposeAction,
    val accountId: Long?,
    val emailId: String?,
    val mailto: String? = null,
    val shared: List<Uri> = emptyList(),
    val restore: Boolean = false,
    /** A smart reply to start the message with. */
    val body: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ComposeScreen(args: ComposeArgs, currentAccountId: Long, undoSeconds: Int, onClose: (message: String?) -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val restored = remember { if (args.restore) UndoSend.take() else null }
    val vm: ComposeViewModel = restored ?: viewModel(
        key = "compose-${args.action}-${args.emailId}",
        factory = ComposeViewModel.Factory(
            app,
            ComposeViewModel.Parameter(if (args.action == ComposeAction.NEW) null else args.accountId, true, args.action, args.emailId),
        ),
    )
    DisposableEffect(Unit) { onDispose { if (restored != null) UndoSend.release() } }
    LaunchedEffect(args.mailto, args.shared) {
        if (restored == null) {
            args.mailto?.let { runCatching { vm.setMailToUri(MailToUri.get(it)) } }
            if (args.shared.isNotEmpty()) vm.addAttachments(args.shared)
        }
    }
    val to by vm.to.observeAsState("")
    val cc by vm.cc.observeAsState("")
    val subject by vm.subject.observeAsState("")
    val body by vm.body.observeAsState("")
    var templating by remember { mutableStateOf(false) }
    // Follow-up reminder (Sterna): "remind me if no reply in N days" (0: off).
    var followDays by remember { mutableStateOf(0) }
    var followPicking by remember { mutableStateOf(false) }
    if (followPicking) androidx.compose.material3.AlertDialog(
        onDismissRequest = { followPicking = false },
        title = { Text("Remind me if no reply") },
        text = {
            Column {
                listOf(0 to "Don't remind me", 1 to "In 1 day", 2 to "In 2 days", 3 to "In 3 days", 7 to "In a week").forEach { (d, label) ->
                    Row(Modifier.fillMaxWidth().clickable { followDays = d; followPicking = false }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        androidx.compose.material3.RadioButton(selected = followDays == d, onClick = { followDays = d; followPicking = false })
                        Text(label, modifier = Modifier.padding(start = 8.dp))
                    }
                }
            }
        },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { followPicking = false }) { Text("Done") } },
    )
    fun scheduleFollowUp() {
        // People you write to get past the Screener.
        runCatching {
            val to = (EmailAddressUtil.parse(to.orEmpty()) + EmailAddressUtil.parse(cc.orEmpty())).mapNotNull { it.email }
            com.williamsfyi.post.data.Screener.allow(app, args.accountId ?: currentAccountId, to)
        }
        if (followDays <= 0) return
        val all = (EmailAddressUtil.parse(to.orEmpty()) + EmailAddressUtil.parse(cc.orEmpty())).mapNotNull { it.email }
        com.williamsfyi.post.later.FollowUps.schedule(app, args.accountId ?: currentAccountId, subject.orEmpty(), all, followDays)
    }
    // A smart reply goes in once the reply (subject, quote, signature) has been set up.
    var pendingReply by remember { mutableStateOf(args.body) }
    LaunchedEffect(subject, pendingReply) {
        val text = pendingReply ?: return@LaunchedEffect
        if (subject.isNullOrEmpty()) return@LaunchedEffect
        kotlinx.coroutines.delay(150)
        vm.body.value = Templates.insert(vm.body.value.orEmpty(), Template("", text))
        pendingReply = null
    }
    if (templating) TemplatesSheet(body.orEmpty(), subject.orEmpty(), onDismiss = { templating = false }) { t ->
        templating = false
        vm.body.value = Templates.insert(body.orEmpty(), t)
    }
    val identities by vm.identities.observeAsState(emptyList())
    val attachments by vm.attachments.observeAsState(emptyList())
    val errors by vm.errorMessage.observeAsState()
    val encryptionOptions by vm.encryptionOptions.observeAsState()
    val encryptionSupport by produceState<com.williamsfyi.post.data.Encryption.Support?>(null, currentAccountId) {
        value = runCatching { com.williamsfyi.post.data.Encryption(app, currentAccountId).support() }.getOrNull()
    }
    // Where the server can't carry encrypted mail, never try: send in the clear, as the rest of Mailflare does.
    LaunchedEffect(encryptionSupport) {
        if (encryptionSupport == com.williamsfyi.post.data.Encryption.Support.MAILFLARE) vm.setUserEncryptionChoice(ComposeViewModel.UserEncryptionChoice.CLEARTEXT)
    }
    val canEncrypt = encryptionSupport == com.williamsfyi.post.data.Encryption.Support.SUPPORTED
    val encrypted = canEncrypt && encryptionOptions?.encrypted() == true
    val keysKnown = encryptionOptions != null && encryptionOptions?.decision != rs.ltt.autocrypt.client.Decision.DISABLE
    var showCc by remember { mutableStateOf(!cc.isNullOrBlank()) }
    var identityIndex by remember { mutableStateOf(vm.selectedIdentityPosition ?: 0) }
    val snackbar = remember { SnackbarHostState() }
    val contacts = remember(currentAccountId) { ContactRepository(app, currentAccountId) }
    val lastTerm = (to ?: "").substringAfterLast(',').trim()
    val suggestions by remember(lastTerm) { contacts.getContactSuggestions(lastTerm) }.observeAsState(emptyList())

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (uris.isNotEmpty()) vm.addAttachments(uris)
    }
    LaunchedEffect(errors) { errors?.takeIf { it.isConsumable }?.consume()?.let { snackbar.showSnackbar(it) } }

    fun close() {
        val saved = runCatching { vm.saveDraft() }.getOrNull()
        onClose(if (saved != null) "Draft saved" else null)
    }
    BackHandler { close() }

    var scheduling by remember { mutableStateOf(false) }
    if (scheduling) com.williamsfyi.post.later.LaterSheet("Schedule send", onDismiss = { scheduling = false }) { at ->
        scheduling = false
        val recipients = EmailAddressUtil.parse(to.orEmpty())
        when {
            recipients.isEmpty() -> kotlinx.coroutines.MainScope().launchSnack(snackbar, "Add at least one recipient")
            recipients.any { !EmailAddressUtil.isValid(it) } -> kotlinx.coroutines.MainScope().launchSnack(snackbar, "Check the recipients' addresses")
            com.williamsfyi.post.later.Later.scheduleSend(app, vm, at, subject.orEmpty(), recipients.joinToString(", ") { it.email }) ->
                onClose("Scheduled for ${com.williamsfyi.post.later.whenText(at)}")
            else -> kotlinx.coroutines.MainScope().launchSnack(snackbar, "Couldn't schedule this message")
        }
    }

    val prefs by remember { com.williamsfyi.post.data.AppPrefs.get(app).settings }.collectAsState(com.williamsfyi.post.data.Settings())
    var warnings by remember { mutableStateOf<List<String>?>(null) }
    var smime by remember { mutableStateOf<com.williamsfyi.post.smime.SmimeSend.Mode?>(null) }
    val smimeReady = canEncrypt && remember(currentAccountId) { com.williamsfyi.post.smime.SMime.alias(app, currentAccountId) != null }
    var smimeSending by remember { mutableStateOf(false) }
    /** S/MIME sends right away (no undo): put together, signed (and encrypted) on the phone, sent as it is. */
    fun sendSmime(mode: com.williamsfyi.post.smime.SmimeSend.Mode) {
        val identity = vm.currentIdentity() ?: return
        smimeSending = true
        kotlinx.coroutines.MainScope().launch {
            try {
                val (key, chain) = com.williamsfyi.post.smime.SMime.myKey(app, currentAccountId) ?: error("Choose your S/MIME certificate in Settings first")
                val toList = EmailAddressUtil.parse(to.orEmpty()).map { it.email }
                val ccList = EmailAddressUtil.parse(cc.orEmpty()).map { it.email }
                val certs = if (mode == com.williamsfyi.post.smime.SmimeSend.Mode.SIGN) emptyList() else {
                    val missing = (toList + ccList).filter { com.williamsfyi.post.smime.SMime.certificateFor(app, it) == null }
                    if (missing.isNotEmpty()) throw com.williamsfyi.post.smime.SmimeSend.MissingCertificates(missing)
                    (toList + ccList).mapNotNull { com.williamsfyi.post.smime.SMime.certificateFor(app, it) }
                }
                val extras = com.williamsfyi.post.data.JmapExtras(app, currentAccountId)
                val parts = attachments.map { a ->
                    val bytes = if (a is rs.ltt.android.cache.LocalAttachment) rs.ltt.android.cache.LocalAttachment.asFile(app, a).readBytes() else extras.download(a)
                    com.williamsfyi.post.smime.SmimeSend.Part(a.name ?: "attachment", a.type ?: "application/octet-stream", bytes)
                }
                val raw = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                    com.williamsfyi.post.smime.SmimeSend.build(identity.email, identity.name, toList, ccList, subject.orEmpty(), body.orEmpty(), parts, key, chain, mode, certs)
                }
                com.williamsfyi.post.smime.SmimeSend.send(app, currentAccountId, identity, raw)
                vm.discard()
                scheduleFollowUp()
                onClose(if (mode == com.williamsfyi.post.smime.SmimeSend.Mode.SIGN) "Sent, signed" else "Sent, signed and encrypted")
            } catch (e: Exception) {
                smimeSending = false
                snackbar.showSnackbar(e.message ?: "Couldn't send with S/MIME")
            }
        }
    }
    // OpenKeychain (OpenPGP): the text is signed, or signed and encrypted, by OpenKeychain, then sent as usual.
    var pgp by remember { mutableStateOf<String?>(null) }
    val pgpReady = remember(currentAccountId) { com.williamsfyi.post.pgp.OpenPgp.enabled(app, currentAccountId) }
    var pgpBusy by remember { mutableStateOf(false) }
    var pgpRetry by remember { mutableStateOf<((android.content.Intent?) -> Unit)?>(null) }
    val pgpLauncher = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult()) { r ->
        val again = pgpRetry
        pgpRetry = null
        if (r.resultCode == android.app.Activity.RESULT_OK && again != null) again(r.data) else pgpBusy = false
    }
    fun sendPgp(mode: String, answer: android.content.Intent?) {
        val identity = vm.currentIdentity() ?: run { pgpBusy = false; return }
        kotlinx.coroutines.MainScope().launch {
            val P = com.williamsfyi.post.pgp.OpenPgp
            fun ask(r: com.williamsfyi.post.pgp.OpenPgp.Result.NeedsUser) {
                pgpRetry = { data -> sendPgp(mode, data) }
                pgpLauncher.launch(androidx.activity.result.IntentSenderRequest.Builder(r.intent.intentSender).build())
            }
            // First, which key signs (OpenKeychain asks once).
            if (P.signKey(app, currentAccountId) == 0L) {
                when (val r = P.run(app, (answer ?: android.content.Intent()).setAction(P.ACTION_GET_SIGN_KEY_ID), null)) {
                    is com.williamsfyi.post.pgp.OpenPgp.Result.NeedsUser -> { ask(r); return@launch }
                    is com.williamsfyi.post.pgp.OpenPgp.Result.Failure -> { pgpBusy = false; snackbar.showSnackbar("OpenKeychain: ${r.message}"); return@launch }
                    is com.williamsfyi.post.pgp.OpenPgp.Result.Success -> {
                        val key = r.data.getLongExtra(P.EXTRA_SIGN_KEY_ID, 0L)
                        if (key == 0L) { pgpBusy = false; snackbar.showSnackbar("Choose a key in OpenKeychain first"); return@launch }
                        P.setSignKey(app, currentAccountId, key)
                        sendPgp(mode, null); return@launch
                    }
                }
            }
            val data = (answer ?: android.content.Intent()).putExtra(P.EXTRA_SIGN_KEY_ID, P.signKey(app, currentAccountId))
            if (mode == "encrypt") {
                val everyone = (EmailAddressUtil.parse(to.orEmpty()) + EmailAddressUtil.parse(cc.orEmpty())).mapNotNull { it.email } + listOfNotNull(identity.email)
                data.setAction(P.ACTION_SIGN_AND_ENCRYPT).putExtra(P.EXTRA_USER_IDS, everyone.distinct().toTypedArray()).putExtra(P.EXTRA_ASCII_ARMOR, true)
            } else data.setAction(P.ACTION_CLEARTEXT_SIGN)
            when (val r = P.run(app, data, body.orEmpty().toByteArray())) {
                is com.williamsfyi.post.pgp.OpenPgp.Result.NeedsUser -> ask(r)
                is com.williamsfyi.post.pgp.OpenPgp.Result.Failure -> { pgpBusy = false; snackbar.showSnackbar("OpenKeychain: ${r.message}") }
                is com.williamsfyi.post.pgp.OpenPgp.Result.Success -> {
                    vm.body.value = String(r.output, Charsets.UTF_8)
                    scheduleFollowUp()
                    UndoSend.schedule(vm, undoSeconds)
                    onClose(if (mode == "encrypt") "Sent, encrypted with OpenKeychain" else "Sent, signed with OpenKeychain")
                }
            }
        }
    }

    fun send(force: Boolean = false) {
        val recipients = EmailAddressUtil.parse(to.orEmpty())
        val bad = recipients.firstOrNull { !EmailAddressUtil.isValid(it) }
        when {
            identities.isEmpty() -> return
            recipients.isEmpty() -> { kotlinx.coroutines.MainScope().launchSnack(snackbar, "Add at least one recipient") }
            bad != null -> { kotlinx.coroutines.MainScope().launchSnack(snackbar, "${bad.email} isn't a valid address") }
            canEncrypt && vm.hasImpossibleEncryptionChoice() -> {
                kotlinx.coroutines.MainScope().launchSnack(snackbar, "Can't encrypt: not every recipient has shared a key. Turn encryption off to send.")
            }
            else -> {
                // Sterna's checks: a mentioned attachment that isn't there, and a long recipient list.
                val warns = mutableListOf<String>()
                if (prefs.attachmentReminder && attachments.isEmpty() && SendChecks.mentionsAttachment(subject.orEmpty(), body.orEmpty())) {
                    warns += "Your message mentions an attachment, but nothing is attached."
                }
                val count = recipients.size + EmailAddressUtil.parse(cc.orEmpty()).size
                if (prefs.manyRecipients in 1..count) warns += "This message goes to $count people."
                if (warns.isNotEmpty() && !force) { warnings = warns; return }
                smime?.let { if (!smimeSending) sendSmime(it); return }
                pgp?.let { mode ->
                    if (mode == "encrypt" && attachments.isNotEmpty()) {
                        kotlinx.coroutines.MainScope().launchSnack(snackbar, "OpenKeychain encrypts the text only: remove the attachments, or choose Sign")
                        return
                    }
                    if (!pgpBusy) { pgpBusy = true; sendPgp(mode, null) }
                    return
                }
                scheduleFollowUp()
                UndoSend.schedule(vm, undoSeconds); onClose(null)
            }
        }
    }
    warnings?.let { w ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { warnings = null },
            title = { Text("Send anyway?") },
            text = { Text(w.joinToString("\n\n")) },
            confirmButton = { androidx.compose.material3.TextButton(onClick = { warnings = null; send(force = true) }) { Text("Send") } },
            dismissButton = {
                androidx.compose.material3.TextButton(onClick = {
                    warnings = null
                    if (w.first().startsWith("Your message mentions")) pick.launch("*/*")
                }) { Text(if (w.first().startsWith("Your message mentions")) "Attach a file" else "Go back") }
            },
        )
    }

    Scaffold(
        topBar = {
            var menu by remember { mutableStateOf(false) }
            TopAppBar(
                title = { Text(when (args.action) { ComposeAction.REPLY, ComposeAction.REPLY_ALL -> "Reply"; ComposeAction.FORWARD -> "Forward"; else -> "Compose" }) },
                navigationIcon = { IconButton(onClick = { close() }) { Icon(Icons.Outlined.Close, "Close and save draft") } },
                actions = {
                    if (canEncrypt) IconButton(onClick = {
                        when {
                            encrypted -> vm.setUserEncryptionChoice(ComposeViewModel.UserEncryptionChoice.CLEARTEXT)
                            keysKnown -> vm.setUserEncryptionChoice(ComposeViewModel.UserEncryptionChoice.ENCRYPTED)
                            else -> kotlinx.coroutines.MainScope().launchSnack(snackbar, "To encrypt, every recipient needs to have sent you mail from an app that shares keys (Autocrypt).")
                        }
                    }) {
                        if (encrypted) Icon(Icons.Outlined.Lock, "Encrypted. Turn encryption off", tint = MaterialTheme.colorScheme.primary)
                        else Icon(Icons.Outlined.LockOpen, if (keysKnown) "Not encrypted. Turn encryption on" else "Encryption unavailable for these recipients",
                            tint = if (keysKnown) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.38f))
                    }
                    IconButton(onClick = { pick.launch("*/*") }) { Icon(Icons.Outlined.AttachFile, "Attach files") }
                    // Tap to send; press and hold to pick a time (send later).
                    Box(
                        Modifier.size(48.dp).clip(androidx.compose.foundation.shape.CircleShape)
                            .combinedClickable(onClickLabel = "Send", onLongClickLabel = "Send later", onLongClick = { scheduling = true }, onClick = { send() }),
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.AutoMirrored.Filled.Send, "Send (hold to send later)", tint = MaterialTheme.colorScheme.primary) }
                    IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
                    DropdownMenu(menu, onDismissRequest = { menu = false }) {
                        if (pgpReady) {
                            listOf(null to "OpenPGP: off", "sign" to "OpenPGP: sign", "encrypt" to "OpenPGP: sign and encrypt").forEach { (m, label) ->
                                DropdownMenuItem(text = { Text(label) }, trailingIcon = { if (pgp == m) Icon(androidx.compose.material.icons.Icons.Outlined.Check, null) },
                                    onClick = {
                                        menu = false; pgp = m
                                        if (m != null && canEncrypt) vm.setUserEncryptionChoice(ComposeViewModel.UserEncryptionChoice.CLEARTEXT)
                                    })
                            }
                        }
                        // S/MIME (like Sterna), for accounts whose server sends messages as they are (not Mailflare).
                        if (smimeReady) {
                            DropdownMenuItem(text = { Text("S/MIME: off") }, trailingIcon = { if (smime == null) Icon(androidx.compose.material.icons.Icons.Outlined.Check, null) }, onClick = { menu = false; smime = null })
                            DropdownMenuItem(text = { Text("S/MIME: sign") }, trailingIcon = { if (smime == com.williamsfyi.post.smime.SmimeSend.Mode.SIGN) Icon(androidx.compose.material.icons.Icons.Outlined.Check, null) }, onClick = { menu = false; smime = com.williamsfyi.post.smime.SmimeSend.Mode.SIGN })
                            DropdownMenuItem(text = { Text("S/MIME: sign and encrypt") }, trailingIcon = { if (smime == com.williamsfyi.post.smime.SmimeSend.Mode.SIGN_AND_ENCRYPT) Icon(androidx.compose.material.icons.Icons.Outlined.Check, null) }, onClick = { menu = false; smime = com.williamsfyi.post.smime.SmimeSend.Mode.SIGN_AND_ENCRYPT })
                        }
                        DropdownMenuItem(text = { Text(if (followDays > 0) "Reminder: in $followDays day${if (followDays > 1) "s" else ""}" else "Remind me if no reply") },
                            leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.NotificationsActive, null) }, onClick = { menu = false; followPicking = true })
                        DropdownMenuItem(text = { Text("Templates") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.ShortText, null) }, onClick = {
                            menu = false; templating = true
                        })
                        DropdownMenuItem(text = { Text("Schedule send") }, leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.Schedule, null) }, onClick = {
                            menu = false; scheduling = true
                        })
                        DropdownMenuItem(text = { Text("Discard") }, leadingIcon = { Icon(Icons.Outlined.DeleteOutline, null) }, onClick = {
                            menu = false; vm.discard(); onClose("Draft discarded")
                        })
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).imePadding().verticalScroll(rememberScrollState())) {
            val plain = TextFieldDefaults.colors(
                focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
            )
            // From: the identity to send as
            if (identities.size > 1) {
                var open by remember { mutableStateOf(false) }
                Row(Modifier.fillMaxWidth().clickable { open = true }.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("From", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.width(56.dp))
                    val id = identities.getOrNull(identityIndex)
                    Text(id?.let { if (it.name.isNullOrBlank()) it.email else "${it.name} <${it.email}>" } ?: "", modifier = Modifier.weight(1f))
                    Icon(Icons.Outlined.ExpandMore, null)
                    DropdownMenu(open, onDismissRequest = { open = false }) {
                        identities.forEachIndexed { i, it ->
                            DropdownMenuItem(text = { Text(if (it.name.isNullOrBlank()) it.email else "${it.name} <${it.email}>") }, onClick = {
                                identityIndex = i; vm.setSelectedIdentityPosition(i); open = false
                            })
                        }
                    }
                }
                HorizontalDivider()
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextField(
                    to.orEmpty(), { vm.to.value = it }, colors = plain,
                    prefix = { Text("To  ", color = MaterialTheme.colorScheme.onSurfaceVariant) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { showCc = !showCc }) { Icon(if (showCc) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, if (showCc) "Hide Cc" else "Show Cc") }
            }
            if (lastTerm.length >= 2 && suggestions.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    suggestions.filter { it.value != lastTerm }.forEach { s ->
                        InputChip(selected = false, onClick = {
                            val head = to.orEmpty().substringBeforeLast(',', "").trim()
                            vm.to.value = (if (head.isEmpty()) "" else "$head, ") + s.value + ", "
                        }, label = { Text(s.value) })
                    }
                }
            }
            HorizontalDivider()
            if (showCc) {
                TextField(cc.orEmpty(), { vm.cc.value = it }, colors = plain,
                    prefix = { Text("Cc  ", color = MaterialTheme.colorScheme.onSurfaceVariant) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                HorizontalDivider()
            }
            TextField(subject.orEmpty(), { vm.subject.value = it }, colors = plain, placeholder = { Text("Subject") }, modifier = Modifier.fillMaxWidth())
            if (followDays > 0) androidx.compose.material3.AssistChip(
                onClick = { followPicking = true }, modifier = Modifier.padding(horizontal = 12.dp),
                label = { Text("Remind me if no reply in $followDays day${if (followDays > 1) "s" else ""}") },
                leadingIcon = { Icon(androidx.compose.material.icons.Icons.Outlined.NotificationsActive, null, Modifier.size(18.dp)) },
            )
            HorizontalDivider()
            if (encrypted) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Lock, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(8.dp))
                    Text("End-to-end encrypted. The subject line is not.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
                HorizontalDivider()
            }
            if (attachments.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    attachments.forEach { a ->
                        InputChip(selected = false, onClick = { vm.open(a) }, label = { Text(a.name ?: "Attachment") },
                            leadingIcon = { Icon(Icons.Outlined.AttachFile, null) },
                            trailingIcon = { Icon(Icons.Outlined.Close, "Remove", Modifier.clickable { vm.deleteAttachment(a) }) })
                    }
                }
            }
            // Formatting (Sterna): marks shown styled while writing, sent as a formatted message.
            var field by remember { mutableStateOf(androidx.compose.ui.text.input.TextFieldValue(body.orEmpty())) }
            if (field.text != body.orEmpty()) field = field.copy(text = body.orEmpty(), selection = androidx.compose.ui.text.TextRange(minOf(field.selection.start, body.orEmpty().length)))
            var focused by remember { mutableStateOf(false) }
            androidx.compose.animation.AnimatedVisibility(focused && !encrypted && smime == null) {
                FormatBar(field, { v -> field = v; vm.body.value = v.text }, Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            }
            val styled = remember(MaterialTheme.colorScheme.primary) {
                RichText.Styled(mark = androidx.compose.ui.graphics.Color.Gray, link = androidx.compose.ui.graphics.Color(0xFF3B82F6))
            }
            TextField(field, { v -> field = v; vm.body.value = v.text }, colors = plain, placeholder = { Text("Compose email") },
                visualTransformation = if (encrypted || smime != null) androidx.compose.ui.text.input.VisualTransformation.None else styled,
                modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp).onFocusChanged { focused = it.isFocused })
            Spacer(Modifier.heightIn(min = 48.dp))
        }
    }
}

private fun kotlinx.coroutines.CoroutineScope.launchSnack(host: SnackbarHostState, text: String) {
    launch { host.showSnackbar(text) }
}
