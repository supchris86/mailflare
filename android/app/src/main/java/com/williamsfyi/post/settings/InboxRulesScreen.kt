package com.williamsfyi.post.settings

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.FilterAlt
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.williamsfyi.post.signin.MailflareSso
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** One of Mailflare's inbox rules (Settings → Inbox → Rules in the web app). */
data class InboxRule(
    val id: String, val matchField: String, val matchOperator: String, val matchValue: String,
    val action: String, val folderId: String?, val forwardTo: String?, val keepCopy: Boolean, val priority: Int,
) {
    val destination: String get() = if (action in setOf("spam", "trash", "forward")) action else folderId?.let { "folder:$it" } ?: ""
}

/** Mailflare's rules API, with Post's Sign in with Mailflare session. */
class InboxRulesApi(private val origin: HttpUrl, private val session: String) {
    class Failed(message: String, val status: Int) : Exception(message)

    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    private val JSON = "application/json".toMediaType()

    private suspend fun call(method: String, path: String, body: JsonObject? = null): JsonObject = withContext(Dispatchers.IO) {
        val url = origin.resolve(path)!!
        val req = Request.Builder().url(url).header("Authorization", "Bearer $session").header("Accept", "application/json")
            .method(method, body?.toString()?.toRequestBody(JSON)).build()
        http.newCall(req).execute().use { r ->
            val text = r.body?.string().orEmpty()
            val j = runCatching { JsonParser.parseString(text).asJsonObject }.getOrNull() ?: JsonObject()
            if (!r.isSuccessful) {
                val err = j.get("error")?.let { if (it.isJsonPrimitive) it.asString else null }
                throw Failed(err ?: "Mailflare said ${r.code}", r.code)
            }
            j
        }
    }

    private fun JsonObject.str(k: String) = get(k)?.takeIf { it.isJsonPrimitive }?.asString

    suspend fun mailboxes(): List<Pair<String, String>> =
        (call("GET", "/api/mailboxes?view=selection").getAsJsonArray("mailboxes") ?: JsonArray()).map { it.asJsonObject }.map { m ->
            val label = m.str("address") ?: m.str("email") ?: listOfNotNull(m.str("localPart"), m.str("hostname") ?: m.str("domain") ?: runCatching { m.getAsJsonObject("domain")?.str("hostname") }.getOrNull()).joinToString("@").ifBlank { m.str("name") ?: "Mailbox" }
            m.str("id")!! to label
        }

    suspend fun folders(mailboxId: String): List<Pair<String, String>> =
        (call("GET", "/api/folders?mailboxId=" + Uri.encode(mailboxId)).getAsJsonArray("folders") ?: JsonArray()).map { it.asJsonObject }
            .map { (it.str("id") ?: "") to (it.str("name") ?: "Folder") }

    suspend fun rules(mailboxId: String): List<InboxRule> =
        (call("GET", "/api/routing-rules?mailboxId=" + Uri.encode(mailboxId)).getAsJsonArray("rules") ?: JsonArray()).map { it.asJsonObject }.map { r ->
            InboxRule(
                id = r.str("id")!!, matchField = r.str("matchField") ?: "email", matchOperator = r.str("matchOperator") ?: "contains",
                matchValue = r.str("matchValue") ?: r.str("pattern") ?: "", action = r.str("action") ?: "store",
                folderId = r.str("folderId"), forwardTo = r.str("forwardTo"), keepCopy = r.get("keepCopy")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
                priority = r.get("priority")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            )
        }.sortedBy { it.priority }

    private fun input(mailboxId: String, field: String, op: String, value: String, destination: String, forwardTo: String?, keepCopy: Boolean, priority: Int) =
        JsonObject().apply {
            addProperty("mailboxId", mailboxId); addProperty("matchField", field); addProperty("matchOperator", op)
            addProperty("matchValue", value); addProperty("destination", destination); addProperty("priority", priority)
            if (destination == "forward") { addProperty("forwardTo", forwardTo.orEmpty()); addProperty("keepCopy", keepCopy) }
        }

    suspend fun save(id: String?, mailboxId: String, field: String, op: String, value: String, destination: String, forwardTo: String?, keepCopy: Boolean, priority: Int) {
        val body = input(mailboxId, field, op, value, destination, forwardTo, keepCopy, priority)
        if (id == null) call("POST", "/api/routing-rules", body) else call("PATCH", "/api/routing-rules/" + Uri.encode(id), body)
    }

    suspend fun delete(id: String) { call("DELETE", "/api/routing-rules/" + Uri.encode(id)) }
}

private val FIELDS = listOf("email" to "Sender's address", "title" to "Subject", "content" to "Message text", "mail_type" to "Mail type")
private val OPS = listOf("contains" to "contains", "exact" to "is exactly")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxRulesScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val signedIn = remember { MailflareSso.session(ctx) }
    val api = remember { signedIn?.let { InboxRulesApi(it.first, it.second) } }
    var mailboxes by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var mailbox by remember { mutableStateOf<String?>(null) }
    var folders by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var rules by remember { mutableStateOf<List<InboxRule>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<InboxRule?>(null) }
    var adding by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<InboxRule?>(null) }
    var reload by remember { mutableIntStateOf(0) }

    LaunchedEffect(api) {
        if (api == null) return@LaunchedEffect
        runCatching { api.mailboxes() }.onSuccess { mailboxes = it; mailbox = it.firstOrNull()?.first }.onFailure {
            if ((it as? InboxRulesApi.Failed)?.status == 401) { MailflareSso.dropSession(ctx); problem = "Your Mailflare sign-in has ended. Sign in with Mailflare again to manage rules here." }
            else problem = it.message ?: "Couldn't reach Mailflare."
        }
    }
    LaunchedEffect(mailbox, reload) {
        val m = mailbox ?: return@LaunchedEffect
        runCatching { folders = api!!.folders(m); rules = api.rules(m) }.onFailure { problem = it.message }
    }
    fun folderName(id: String?) = folders.firstOrNull { it.first == id }?.second ?: "a folder"
    fun describe(r: InboxRule): String {
        val field = FIELDS.firstOrNull { it.first == r.matchField }?.second ?: r.matchField
        val op = OPS.firstOrNull { it.first == r.matchOperator }?.second ?: r.matchOperator
        val to = when (r.action) {
            "spam" -> "Spam"; "trash" -> "Trash"; "reject" -> "reject"
            "forward" -> "forward to ${r.forwardTo}" + if (r.keepCopy) " (keep a copy)" else ""
            else -> folderName(r.folderId)
        }
        return "$field $op \"${r.matchValue}\" → $to"
    }
    fun openWeb() {
        val origin = signedIn?.first?.toString() ?: "https://mail.williamsfyi.com/"
        runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(origin.trimEnd('/') + "/settings/inbox")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Inbox rules") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }) },
        floatingActionButton = { if (api != null && mailbox != null) ExtendedFloatingActionButton(onClick = { adding = true }, icon = { Icon(Icons.Outlined.Add, null) }, text = { Text("New rule") }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                api == null || problem != null -> Column(Modifier.fillMaxWidth().padding(24.dp)) {
                    Text(problem ?: "Inbox rules are kept on Mailflare. To manage them here, sign in to Post with \"Sign in with Mailflare\" (Settings → Accounts). You can also edit them in the web app.",
                        style = MaterialTheme.typography.bodyLarge)
                    Spacer(Modifier.height(16.dp))
                    FilledTonalButton(onClick = { openWeb() }) { Text("Open rules in the web app") }
                }
                rules == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { androidx.compose.material3.CircularProgressIndicator() }
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    if (mailboxes.size > 1) item {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            mailboxes.forEach { (id, label) ->
                                androidx.compose.material3.FilterChip(selected = id == mailbox, onClick = { mailbox = id; rules = null }, label = { Text(label) })
                            }
                        }
                    }
                    item {
                        Text("Mailflare checks new mail against these rules in order, before it reaches your inbox.", style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                    }
                    if (rules!!.isEmpty()) item { Text("No rules yet.", modifier = Modifier.padding(16.dp)) }
                    items(rules!!, key = { it.id }) { r ->
                        ListItem(
                            headlineContent = { Text(describe(r)) },
                            leadingContent = { Icon(Icons.Outlined.FilterAlt, null) },
                            trailingContent = { IconButton(onClick = { deleting = r }) { Icon(Icons.Outlined.DeleteOutline, "Delete") } },
                            modifier = Modifier.clickable { editing = r },
                        )
                    }
                }
            }
        }
    }

    if (adding || editing != null) {
        val r = editing
        RuleDialog(
            rule = r, folders = folders, nextPriority = (rules?.maxOfOrNull { it.priority } ?: 0) + 1,
            onDismiss = { adding = false; editing = null },
        ) { field, op, value, dest, fwd, keep, prio ->
            scope.launch {
                runCatching { api!!.save(r?.id, mailbox!!, field, op, value, dest, fwd, keep, prio) }
                    .onSuccess { adding = false; editing = null; reload++; snackbar.showSnackbar(if (r == null) "Rule added" else "Rule saved") }
                    .onFailure {
                        val msg = if ((it as? InboxRulesApi.Failed)?.status == 401 && dest == "forward")
                            "Forwarding to another address needs you to confirm it's you. Add this rule in the web app."
                        else it.message ?: "Couldn't save the rule."
                        snackbar.showSnackbar(msg)
                    }
            }
        }
    }
    deleting?.let { r ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this rule?") },
            text = { Text(describe(r)) },
            confirmButton = {
                TextButton(onClick = {
                    deleting = null
                    scope.launch { runCatching { api!!.delete(r.id) }.onSuccess { reload++ }.onFailure { snackbar.showSnackbar(it.message ?: "Couldn't delete it.") } }
                }) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun Picker(label: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedTextField(
            value = options.firstOrNull { it.first == value }?.second ?: "", onValueChange = {}, readOnly = true, enabled = false, label = { Text(label) },
            colors = androidx.compose.material3.OutlinedTextFieldDefaults.colors(
                disabledTextColor = MaterialTheme.colorScheme.onSurface, disabledLabelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                disabledBorderColor = MaterialTheme.colorScheme.outline,
            ),
            modifier = Modifier.fillMaxWidth().clickable { open = true },
        )
        androidx.compose.material3.DropdownMenu(open, { open = false }) {
            options.forEach { (k, v) -> DropdownMenuItem(text = { Text(v) }, onClick = { onPick(k); open = false }) }
        }
    }
}

@Composable
private fun RuleDialog(
    rule: InboxRule?, folders: List<Pair<String, String>>, nextPriority: Int, onDismiss: () -> Unit,
    onSave: (field: String, op: String, value: String, destination: String, forwardTo: String?, keepCopy: Boolean, priority: Int) -> Unit,
) {
    var field by remember { mutableStateOf(rule?.matchField ?: "email") }
    var op by remember { mutableStateOf(rule?.matchOperator ?: "contains") }
    var value by remember { mutableStateOf(rule?.matchValue ?: "") }
    var dest by remember { mutableStateOf(rule?.destination?.ifBlank { null } ?: folders.firstOrNull()?.let { "folder:${it.first}" } ?: "spam") }
    var forwardTo by remember { mutableStateOf(rule?.forwardTo ?: "") }
    var keep by remember { mutableStateOf(rule?.keepCopy ?: true) }
    val destinations = folders.map { "folder:${it.first}" to "Move to ${it.second}" } + listOf("spam" to "Mark as spam", "trash" to "Move to Trash", "forward" to "Forward")
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (rule == null) "New rule" else "Edit rule") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Picker("When", FIELDS, field) { field = it }
                Picker("Match", OPS, op) { op = it }
                OutlinedTextField(value, { value = it }, label = { Text("Text") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Picker("Then", destinations, dest) { dest = it }
                if (dest == "forward") {
                    OutlinedTextField(forwardTo, { forwardTo = it }, label = { Text("Forward to") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(keep, { keep = it }); Text("Keep a copy in Post") }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = value.isNotBlank() && (dest != "forward" || forwardTo.contains('@')),
                onClick = { onSave(field, op, value.trim(), dest, forwardTo.trim().ifBlank { null }, keep, rule?.priority ?: nextPriority) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
