package com.williamsfyi.post.settings

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.data.Quiet
import com.williamsfyi.post.signin.MailflareSso
import kotlinx.coroutines.launch

/** Mailflare spam rules for blocked senders, so a block holds on the server (every device, the web app). */
object BlockRules {
    private suspend fun api(app: Application, extras: JmapExtras): Pair<InboxRulesApi, String>? {
        val (origin, session) = MailflareSso.session(app) ?: return null
        val api = InboxRulesApi(origin, session)
        val me = runCatching { extras.identities().map { it.email.lowercase() } }.getOrDefault(emptyList())
        val boxes = runCatching { api.mailboxes() }.getOrNull() ?: return null
        val box = boxes.firstOrNull { it.second.lowercase() in me } ?: boxes.singleOrNull() ?: return null
        return api to box.first
    }

    suspend fun add(app: Application, extras: JmapExtras, address: String) {
        runCatching {
            val (api, box) = api(app, extras) ?: return
            if (api.rules(box).any { it.action == "spam" && it.matchValue.equals(address, true) }) return
            api.save(null, box, "email", "exact", address, "spam", null, false, 0)
        }
    }

    suspend fun remove(app: Application, extras: JmapExtras, address: String) {
        runCatching {
            val (api, box) = api(app, extras) ?: return
            api.rules(box).filter { it.action == "spam" && it.matchField == "email" && it.matchValue.equals(address, true) }.forEach { api.delete(it.id) }
        }
    }
}

@Composable
fun BlockedSendersDialog(accountId: Long, onDismiss: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf(Quiet.blocked(app, accountId).sorted()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Outlined.Block, null) },
        title = { Text("Blocked senders") },
        text = {
            if (list.isEmpty()) Text("No one is blocked. To block someone, open one of their emails and choose ⋮ → Block.")
            else Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                list.forEach { a ->
                    ListItem(
                        headlineContent = { Text(a, style = MaterialTheme.typography.bodyLarge) },
                        trailingContent = {
                            TextButton(onClick = {
                                Quiet.setBlocked(app, accountId, a, false)
                                list = Quiet.blocked(app, accountId).sorted()
                                scope.launch { BlockRules.remove(app, extras, a) }
                            }) { Text("Unblock") }
                        },
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
    )
}
