package com.williamsfyi.post.home

import android.app.Application
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.LabelOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.JmapExtras
import kotlinx.coroutines.launch
import rs.ltt.android.entity.MailboxOverviewItem
import rs.ltt.android.repository.MailboxRepository
import rs.ltt.jmap.common.entity.IdentifiableMailboxWithRoleAndName
import rs.ltt.jmap.common.entity.Role

/**
 * Mailboxes that hold the system mailboxes: Mailflare lists one per address ("Dom <dom@…>"), with
 * Inbox, Sent, Trash and the rest inside it. It has no role, but it is the address, not a label,
 * and its count is all unread mail at that address, Trash included.
 */
fun List<MailboxOverviewItem>.containerIds(): Set<String> = mapNotNullTo(HashSet()) { if (it.role != null) it.parentId else null }

/** A label: a mailbox without a role (a folder, on servers that keep one per email) that isn't a container. */
fun MailboxOverviewItem.isLabel(containers: Set<String>): Boolean = role == null && id !in containers

/** The account's labels, without Mailflare's per-address containers. */
fun List<MailboxOverviewItem>.labelsOnly(): List<MailboxOverviewItem> = containerIds().let { c -> filter { it.isLabel(c) } }

/** Whether this account's server lets a conversation carry several labels; null while it is being asked. */
@Composable
fun rememberSeveralLabels(accountId: Long): Boolean? {
    val app = LocalContext.current.applicationContext as Application
    val state by produceState<Boolean?>(null, accountId) { value = runCatching { JmapExtras(app, accountId).allowsSeveralLabels() }.getOrDefault(true) }
    return state
}

/** A small label tag, as shown on inbox rows. */
@Composable
fun LabelTag(name: String) {
    Surface(shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.secondaryContainer) {
        Text(
            name, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSecondaryContainer,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
        )
    }
}

/**
 * Choose the labels of one or more conversations, or make a new one.
 *
 * Servers with several labels per email (Fastmail, Stalwart, …): checkboxes; labels are added and removed and the
 * conversation stays where it is. Servers with one (Mailflare): one choice; the label replaces where the conversation
 * is filed, and "No label" puts it back in the Inbox.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LabelSheet(
    accountId: Long,
    threadIds: List<String>,
    mailboxes: List<MailboxOverviewItem>,
    onDismiss: () -> Unit,
    onDone: (String) -> Unit,
) {
    val app = LocalContext.current.applicationContext as Application
    val scope = rememberCoroutineScope()
    val several = rememberSeveralLabels(accountId)
    val repo = remember(accountId) { MailboxRepository(app, accountId) }
    val current by remember(threadIds) { repo.getMailboxIdsForThreadsLiveData(threadIds.toTypedArray()) }.observeAsState()
    val labels = remember(mailboxes) { mailboxes.labelsOnly().sortedBy { it.name?.lowercase() } }
    val inbox = mailboxes.firstOrNull { it.role == Role.INBOX }
    val checked = remember(threadIds) { mutableStateListOf<String>() }
    var single by remember(threadIds) { mutableStateOf<String?>(null) }
    var ready by remember(threadIds) { mutableStateOf(false) }
    var creating by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(current, labels) {
        val ids = current ?: return@LaunchedEffect
        if (ready) return@LaunchedEffect
        val on = labels.filter { it.id in ids }.mapNotNull { it.id }
        checked.clear(); checked.addAll(on)
        single = on.firstOrNull()
        ready = true
    }

    fun apply() {
        val ids = current.orEmpty()
        if (several != false) {
            val before = labels.filter { it.id in ids }
            val add = labels.filter { it.id in checked && it !in before }
            val remove = before.filter { it.id !in checked }
            repo.modifyLabels(threadIds, add, remove)
            onDone(
                when {
                    add.isEmpty() && remove.isEmpty() -> ""
                    add.size == 1 && remove.isEmpty() -> "Labelled ${add[0].name}"
                    else -> "Labels updated"
                },
            )
        } else {
            // One mailbox per email: the chosen label replaces where the conversation is (Inbox, Archive or another label).
            val chosen = labels.firstOrNull { it.id == single }
            val currentLabel = labels.firstOrNull { it.id in ids }
            if (chosen?.id == currentLabel?.id) { onDone(""); return }
            val containers = mailboxes.containerIds()
            val movable = mailboxes.filter { it.id in ids && (it.isLabel(containers) || it.role == Role.INBOX || it.role == Role.ARCHIVE) }
            val target: IdentifiableMailboxWithRoleAndName = chosen ?: inbox ?: run { onDone(""); return }
            repo.modifyLabels(threadIds, listOf(target), movable.filter { it.id != target.id }, true)
            onDone(if (chosen != null) "Labelled ${chosen.name}" else "Label removed")
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
            Text("Labels", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp))
            if (several == false) {
                Text(
                    "This server allows one label per conversation. Labelled mail is filed under its label.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 2.dp),
                )
            }
            Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()).padding(top = 4.dp)) {
                if (several == false) {
                    ListItem(
                        headlineContent = { Text("No label") },
                        leadingContent = { Icon(Icons.Outlined.LabelOff, null) },
                        trailingContent = { RadioButton(selected = single == null, onClick = { single = null }) },
                        modifier = Modifier.clickable { single = null },
                    )
                }
                if (labels.isEmpty()) {
                    Text(
                        "No labels yet. Make one below.", style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                    )
                }
                labels.forEach { label ->
                    val id = label.id ?: return@forEach
                    val on = if (several == false) single == id else id in checked
                    val toggle = { if (several == false) single = id else if (id in checked) checked.remove(id) else checked.add(id) }
                    ListItem(
                        headlineContent = { Text(label.name ?: "", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        leadingContent = { Icon(Icons.AutoMirrored.Outlined.Label, null) },
                        trailingContent = {
                            if (several == false) RadioButton(selected = on, onClick = { toggle() })
                            else Checkbox(checked = on, onCheckedChange = { toggle() })
                        },
                        modifier = Modifier.clickable { toggle() },
                    )
                }
            }
            ListItem(
                headlineContent = { Text("New label") },
                leadingContent = { Icon(Icons.Outlined.Add, null) },
                modifier = Modifier.clickable { creating = true },
            )
            Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDismiss) { Text("Cancel") }
                Spacer(Modifier.size(8.dp))
                Button(onClick = { apply() }, enabled = ready && several != null) { Text("Apply") }
            }
        }
    }

    if (creating) {
        NewLabelDialog(
            accountId = accountId,
            onDismiss = { creating = false },
            onCreated = { creating = false },
            onError = { scope.launch { onDone(it) } },
        )
    }
}

/** Makes a label (a mailbox without a role). */
@Composable
fun NewLabelDialog(accountId: Long, onDismiss: () -> Unit, onCreated: (String) -> Unit, onError: (String) -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.AutoMirrored.Outlined.Label, null) },
        title = { Text("New label") },
        text = {
            OutlinedTextField(value = name, onValueChange = { name = it }, singleLine = true, label = { Text("Name") }, modifier = Modifier.fillMaxWidth())
        },
        confirmButton = {
            TextButton(
                enabled = name.isNotBlank() && !busy,
                onClick = {
                    busy = true
                    scope.launch {
                        runCatching { JmapExtras(app, accountId).createFolder(name.trim(), null) }
                            .onSuccess { onCreated(name.trim()) }
                            .onFailure { onError(it.message ?: "Couldn't make the label"); onDismiss() }
                        busy = false
                    }
                },
            ) { Text("Create") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
