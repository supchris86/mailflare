package com.williamsfyi.post.later

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

/** Follow-ups: sent mail waiting for a reply (due ones first), with Done to stop reminding. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FollowUpsScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val list by remember { FollowUps.flow(ctx) }.collectAsState()
    val sorted = list.sortedWith(compareByDescending<FollowUps.FollowUp> { it.due }.thenBy { it.dueAt })
    Scaffold(topBar = {
        TopAppBar(title = { Text("Follow-ups") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } })
    }) { pad ->
        if (sorted.isEmpty()) {
            Column(Modifier.fillMaxSize().padding(pad).padding(32.dp)) {
                Text("No follow-ups", style = MaterialTheme.typography.titleMedium)
                Text("When you send a message, choose ⋮ → Remind me if no reply. If nobody writes back in time, it shows up here.",
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
            }
            return@Scaffold
        }
        LazyColumn(Modifier.fillMaxSize().padding(pad)) {
            items(sorted, key = { it.id }) { f ->
                val who = f.to.firstOrNull().orEmpty() + if (f.to.size > 1) " +${f.to.size - 1}" else ""
                ListItem(
                    headlineContent = { Text(f.subject.ifBlank { "(no subject)" }) },
                    supportingContent = {
                        Text(
                            if (f.due) "No reply yet from $who · sent " + DateUtils.getRelativeTimeSpanString(f.sentAt)
                            else "To $who · checking " + DateUtils.getRelativeTimeSpanString(f.dueAt),
                            color = if (f.due) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    trailingContent = { TextButton(onClick = { FollowUps.dismiss(ctx, f.id) }) { Text(if (f.due) "Done" else "Cancel") } },
                )
            }
        }
    }
}
