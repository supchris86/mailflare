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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.FilterAlt
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.williamsfyi.post.data.SieveApi
import com.williamsfyi.post.data.SieveRule
import com.williamsfyi.post.data.SieveRules
import com.williamsfyi.post.i18n.I18n
import com.williamsfyi.post.i18n.SnackbarHost
import com.williamsfyi.post.i18n.Text
import com.williamsfyi.post.ui.EmptyState
import com.williamsfyi.post.ui.roleName
import kotlinx.coroutines.launch
import rs.ltt.android.entity.MailboxOverviewItem
import rs.ltt.android.repository.LttrsRepository
import rs.ltt.jmap.common.entity.Role

private val FIELDS = listOf("from" to "From", "to" to "To or Cc", "subject" to "Subject", "any" to "From, To or Subject")
private val OPS = listOf("contains" to "contains", "is" to "is exactly", "starts" to "starts with", "ends" to "ends with")
private val ACTIONS = listOf(
    "move" to "Move to a label", "read" to "Mark as read", "flag" to "Star it", "trash" to "Move to Trash",
    "forward" to "Forward it", "discard" to "Delete it forever",
)

/**
 * Filter rules for other JMAP servers (Sieve over JMAP, RFC 9661). Post's own rule builder writes one script,
 * "Post rules"; any other scripts on the server can be opened, edited as text, checked, turned on and deleted.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SieveScreen(accountId: Long, onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val api = remember(accountId) { SieveApi(app, accountId) }
    val boxes by remember(accountId) { LttrsRepository(app, accountId).mailboxes }.observeAsState(emptyList())
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    var info by remember { mutableStateOf<SieveApi.Info?>(null) }
    var supported by remember { mutableStateOf<Boolean?>(null) }
    var scripts by remember { mutableStateOf<List<SieveApi.Script>>(emptyList()) }
    var rules by remember { mutableStateOf<List<SieveRule>?>(null) }  // the builder's rules (empty when there's no Post script)
    var reload by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var editingRule by remember { mutableStateOf<Pair<Int, SieveRule>?>(null) } // index (-1 for new), rule
    var editingScript by remember { mutableStateOf<Pair<SieveApi.Script?, String>?>(null) }
    var confirmTakeOver by remember { mutableStateOf<(() -> Unit)?>(null) }
    var deleting by remember { mutableStateOf<SieveApi.Script?>(null) }

    LaunchedEffect(reload) {
        if (supported == null) {
            info = api.info()
            supported = info != null
        }
        if (supported != true) return@LaunchedEffect
        runCatching {
            val list = api.scripts()
            scripts = list
            rules = list.firstOrNull { it.name == SieveApi.POST_SCRIPT }?.let { SieveRules.parse(api.content(it)) } ?: emptyList()
        }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't load the filters") }
    }

    val postScript = scripts.firstOrNull { it.name == SieveApi.POST_SCRIPT }
    val otherActive = scripts.firstOrNull { it.active && it.name != SieveApi.POST_SCRIPT }

    fun pathOf(id: String?): String? {
        val byId = boxes.associateBy { it.id }
        var mb = byId[id] ?: return null
        val parts = mutableListOf(mb.name ?: return null)
        var guard = 0
        while (mb.parentId != null && guard++ < 10) { mb = byId[mb.parentId] ?: break; parts.add(0, mb.name ?: break) }
        return if (parts.size == 1 && byId[id]?.role == Role.INBOX) "INBOX" else parts.joinToString("/")
    }

    /** Writes the builder's rules to the server, turning them on if asked (or if they're already on). */
    fun publish(next: List<SieveRule>, activate: Boolean? = null) {
        val withPaths = next.map { r ->
            val target = if (r.action == "trash") boxes.firstOrNull { it.role == Role.TRASH }?.id else r.folder
            r.copy(folder = target, folderPath = pathOf(target))
        }
        val on = activate ?: (postScript?.active ?: true)
        val go = {
            busy = true
            scope.launch {
                runCatching {
                    val text = SieveRules.script(withPaths, info?.extensions ?: emptySet())
                    api.validate(text)?.let { throw SieveApi.Failed(it) }
                    api.save(postScript?.id, SieveApi.POST_SCRIPT, text, if (on) true else if (postScript?.active == true) false else null)
                }.onSuccess { rules = withPaths; reload++ }
                    .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save the filters") }
                busy = false
            }
        }
        if (on && otherActive != null && postScript?.active != true) confirmTakeOver = { go() } else go()
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Filter rules") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }) },
        floatingActionButton = {
            if (supported == true && rules != null) ExtendedFloatingActionButton(onClick = { editingRule = -1 to SieveRule() }, icon = { Icon(Icons.Outlined.Add, null) }, text = { Text("New rule") })
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                supported == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                supported == false -> EmptyState(Icons.Outlined.FilterAlt, "Not available on this server",
                    "Your mail server doesn't offer Sieve filters over JMAP. Stalwart, Cyrus and other servers that do will show their filters here.")
                rules == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    Text("Your mail server runs these rules on new mail before it reaches your inbox, so they work on every device, even when Post is closed.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp, 8.dp, 16.dp, 4.dp))
                    ListItem(
                        headlineContent = { Text("Post rules", fontWeight = FontWeight.SemiBold) },
                        supportingContent = {
                            Text(when {
                                postScript == null -> "Not on the server yet: add a rule"
                                postScript.active -> "On"
                                otherActive != null -> "Off: “${otherActive.name}” is running instead"
                                else -> "Off"
                            })
                        },
                        trailingContent = {
                            Switch(postScript?.active == true, enabled = !busy && postScript != null, onCheckedChange = { on ->
                                if (on && otherActive != null) confirmTakeOver = { scope.launch { runCatching { api.setActive(postScript!!.id) }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't turn it on") }; reload++ } }
                                else scope.launch { runCatching { api.setActive(if (on) postScript!!.id else null) }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't change it") }; reload++ }
                            })
                        },
                    )
                    if (rules!!.isEmpty()) Text("No rules yet. Tap New rule to sort, star, forward or delete mail as it arrives.",
                        style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(16.dp))
                    rules!!.forEachIndexed { i, r ->
                        RuleRow(r, boxes, onClick = { editingRule = i to r }, onDelete = { publish(rules!!.filterIndexed { j, _ -> j != i }) })
                    }
                    HorizontalDivider(Modifier.padding(top = 12.dp))
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Scripts on the server", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.weight(1f))
                        TextButton(onClick = { editingScript = null to "require [\"fileinto\"];\n\n" }) { Text("New script") }
                    }
                    Text("The server runs one script at a time. Scripts written by hand or by another app can be edited here as Sieve.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp))
                    scripts.forEach { s ->
                        var menu by remember(s.id) { mutableStateOf(false) }
                        ListItem(
                            headlineContent = { Text(s.name) },
                            supportingContent = { Text(if (s.active) "Running" else "Off") },
                            leadingContent = { Icon(Icons.Outlined.Code, null) },
                            trailingContent = {
                                Box {
                                    IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More for ${s.name}") }
                                    DropdownMenu(menu, { menu = false }) {
                                        DropdownMenuItem(text = { Text(if (s.active) "Turn off" else "Turn on") }, onClick = {
                                            menu = false
                                            scope.launch { runCatching { api.setActive(if (s.active) null else s.id) }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't change it") }; reload++ }
                                        })
                                        DropdownMenuItem(text = { Text("Delete") }, onClick = { menu = false; deleting = s })
                                    }
                                }
                            },
                            modifier = Modifier.clickable {
                                scope.launch { runCatching { api.content(s) }.onSuccess { editingScript = s to it }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't open it") } }
                            },
                        )
                    }
                    info?.implementation?.let {
                        Text("Server: $it", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                    }
                    Spacer(Modifier.height(96.dp))
                }
            }
            if (busy) LoadingIndicator(Modifier.align(Alignment.TopCenter).padding(top = 8.dp))
        }
    }

    editingRule?.let { (index, start) ->
        RuleDialog(start, boxes, onDismiss = { editingRule = null }) { r ->
            editingRule = null
            val list = rules.orEmpty().toMutableList()
            if (index < 0) list.add(r) else list[index] = r
            publish(list)
        }
    }

    editingScript?.let { (script, start) ->
        ScriptEditor(script, start, api, onDismiss = { editingScript = null }) { name, text, activate ->
            scope.launch {
                runCatching { api.save(script?.id, name, text, if (activate) true else null) }
                    .onSuccess { editingScript = null; snackbar.showSnackbar("Saved"); reload++ }
                    .onFailure { snackbar.showSnackbar(it.message ?: "Couldn't save") }
            }
        }
    }

    confirmTakeOver?.let { go ->
        AlertDialog(
            onDismissRequest = { confirmTakeOver = null },
            title = { Text("Turn on Post rules?") },
            text = { Text("Your server runs one script at a time, so “${otherActive?.name}” will stop running. It stays on the server and you can turn it back on here.") },
            confirmButton = { TextButton(onClick = { confirmTakeOver = null; go() }) { Text("Turn on") } },
            dismissButton = { TextButton(onClick = { confirmTakeOver = null }) { Text("Cancel") } },
        )
    }

    deleting?.let { s ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete “${s.name}”?") },
            text = { Text(if (s.active) "It's running now. Deleting it stops it, and new mail won't be filtered until another script is turned on." else "It's removed from the server.") },
            confirmButton = {
                TextButton(onClick = {
                    deleting = null
                    scope.launch { runCatching { api.delete(s) }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't delete it") }; reload++ }
                }) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

private fun tr(s: String) = I18n.tr(s)

private fun describe(r: SieveRule, boxes: List<MailboxOverviewItem>): Pair<String, String> {
    val field = tr(FIELDS.firstOrNull { it.first == r.field }?.second ?: r.field)
    val op = tr(OPS.firstOrNull { it.first == r.op }?.second ?: r.op)
    val then = when (r.action) {
        "move" -> { val name = boxes.firstOrNull { it.id == r.folder }?.let { roleName(it.role, it.name) } ?: r.folderPath ?: tr("a label"); tr("Move to $name") }
        "forward" -> { val to = r.forwardTo.orEmpty(); if (r.keepCopy) tr("Forward to $to (keep a copy)") else tr("Forward to $to") }
        else -> tr(ACTIONS.firstOrNull { it.first == r.action }?.second ?: r.action)
    }
    val keep = if (r.stop && r.action !in setOf("read", "flag")) "" else tr(", then keep checking")
    return "$field $op “${r.value}”" to then + keep
}

@Composable
private fun RuleRow(r: SieveRule, boxes: List<MailboxOverviewItem>, onClick: () -> Unit, onDelete: () -> Unit) {
    val (cond, then) = describe(r, boxes)
    Surface(
        shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).clickable(onClick = onClick),
    ) {
        Row(Modifier.padding(start = 16.dp, top = 12.dp, bottom = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("IF", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                Text(cond, style = MaterialTheme.typography.bodyLarge)
                Text("THEN", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
                Text(then, style = MaterialTheme.typography.bodyMedium)
            }
            IconButton(onClick = onDelete) { Icon(Icons.Outlined.DeleteOutline, "Delete rule") }
        }
    }
}

@Composable
private fun Choice(label: String, options: List<Pair<String, String>>, selected: String?, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) {
            Text(tr(label) + ": " + tr(options.firstOrNull { it.first == selected }?.second ?: "Choose"), maxLines = 1)
        }
        DropdownMenu(open, { open = false }) {
            options.forEach { (k, v) -> DropdownMenuItem(text = { Text(v) }, onClick = { open = false; onSelect(k) }) }
        }
    }
}

@Composable
private fun RuleDialog(start: SieveRule, boxes: List<MailboxOverviewItem>, onDismiss: () -> Unit, onSave: (SieveRule) -> Unit) {
    var r by remember(start) { mutableStateOf(start) }
    val folders = boxes.filter { it.id != null && it.role != Role.TRASH && it.role != Role.DRAFTS && it.role != Role.SENT && it.role != Role.ALL }
        .sortedWith(compareBy({ it.role == null }, { it.name?.lowercase() }))
        .map { it.id!! to roleName(it.role, it.name) }
    val ok = r.value.isNotBlank() && when (r.action) {
        "move" -> r.folder != null
        "forward" -> r.forwardTo?.contains("@") == true
        else -> true
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (start.value.isBlank()) "New rule" else "Edit rule") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("When new mail's…", style = MaterialTheme.typography.labelLarge)
                Choice("Field", FIELDS, r.field) { r = r.copy(field = it) }
                Choice("Match", OPS, r.op) { r = r.copy(op = it) }
                OutlinedTextField(r.value, { r = r.copy(value = it) }, label = { Text("Text") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Text("then…", style = MaterialTheme.typography.labelLarge)
                Choice("Action", ACTIONS, r.action) { r = r.copy(action = it) }
                when (r.action) {
                    "move" -> Choice("Label", folders, r.folder) { r = r.copy(folder = it) }
                    "forward" -> {
                        OutlinedTextField(r.forwardTo.orEmpty(), { r = r.copy(forwardTo = it) }, label = { Text("Forward to") }, singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(r.keepCopy, { r = r.copy(keepCopy = it) }); Text("Keep a copy here too")
                        }
                    }
                    "discard" -> Text("It's thrown away without going to Trash and can't be recovered.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                if (r.action !in setOf("read", "flag")) Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(r.stop, { r = r.copy(stop = it) }); Text("Don't check the rules after this one")
                }
            }
        },
        confirmButton = { TextButton(enabled = ok, onClick = { onSave(r) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScriptEditor(script: SieveApi.Script?, start: String, api: SieveApi, onDismiss: () -> Unit, onSave: (String, String, Boolean) -> Unit) {
    var name by remember { mutableStateOf(script?.name ?: "My filters") }
    var text by remember { mutableStateOf(start) }
    var problem by remember { mutableStateOf<String?>(null) }
    var checked by remember { mutableStateOf(false) }
    var activate by remember { mutableStateOf(script?.active ?: false) }
    val scope = rememberCoroutineScope()
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(script?.name ?: "New script") },
                    navigationIcon = { IconButton(onClick = onDismiss) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                    actions = {
                        TextButton(onClick = {
                            scope.launch { runCatching { api.validate(text) }.onSuccess { problem = it; checked = it == null }.onFailure { problem = it.message } }
                        }) { Text("Check") }
                        Button(enabled = name.isNotBlank() && name != SieveApi.POST_SCRIPT, onClick = {
                            scope.launch {
                                val p = runCatching { api.validate(text) }.getOrElse { it.message }
                                problem = p; checked = p == null
                                if (p == null) onSave(name.trim(), text, activate)
                            }
                        }, modifier = Modifier.padding(end = 8.dp)) { Text("Save") }
                    },
                )
            },
        ) { pad ->
            Column(Modifier.fillMaxSize().padding(pad).imePadding().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it; checked = false }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(activate, { activate = it }); Text("Run this script (turns off the one running now)")
                }
                when {
                    problem != null -> Text(problem!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    checked -> Text("The server accepted the script.", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
                }
                OutlinedTextField(
                    text, { text = it; checked = false; problem = null },
                    textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                    modifier = Modifier.fillMaxWidth().weight(1f).heightIn(min = 200.dp),
                )
            }
        }
    }
}
