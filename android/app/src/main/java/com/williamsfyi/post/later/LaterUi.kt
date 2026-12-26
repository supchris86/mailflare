package com.williamsfyi.post.later

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Snooze
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.material.icons.outlined.Weekend
import androidx.compose.material.icons.outlined.DateRange
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.ui.EmptyState
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

/** "When?" for snooze and scheduled send: the usual choices, or a date and time of your own. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LaterSheet(title: String, onDismiss: () -> Unit, onPick: (Long) -> Unit) {
    var custom by remember { mutableStateOf(false) }
    val choices = remember { Later.choices() }
    if (!custom) {
        ModalBottomSheet(onDismissRequest = onDismiss) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            Column(Modifier.padding(bottom = 24.dp)) {
                choices.forEach { c ->
                    ListItem(
                        headlineContent = { Text(c.label) }, trailingContent = { Text(c.detail) },
                        leadingContent = { Icon(when (c.label) { "Later today" -> Icons.Outlined.Schedule; "Tomorrow" -> Icons.Outlined.WbSunny; "This weekend" -> Icons.Outlined.Weekend; else -> Icons.Outlined.DateRange }, null) },
                        modifier = Modifier.clickable { onPick(c.at) },
                    )
                }
                ListItem(headlineContent = { Text("Pick date & time") }, leadingContent = { Icon(Icons.Outlined.CalendarMonth, null) }, modifier = Modifier.clickable { custom = true })
            }
        }
    } else PickDateTime(onDismiss, onPick)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PickDateTime(onDismiss: () -> Unit, onPick: (Long) -> Unit) {
    var step by remember { mutableIntStateOf(0) }
    val date = rememberDatePickerState(initialSelectedDateMillis = System.currentTimeMillis())
    val time = rememberTimePickerState(initialHour = 8, initialMinute = 0)
    if (step == 0) {
        DatePickerDialog(
            onDismissRequest = onDismiss,
            confirmButton = { TextButton(onClick = { step = 1 }, enabled = date.selectedDateMillis != null) { Text("Next") } },
            dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        ) { DatePicker(date) }
    } else {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("Time") },
            text = { TimePicker(time) },
            confirmButton = {
                TextButton(onClick = {
                    // The date picker answers a UTC midnight; the time is local.
                    val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { timeInMillis = date.selectedDateMillis ?: System.currentTimeMillis() }
                    val at = Calendar.getInstance().apply {
                        clear(); set(utc.get(Calendar.YEAR), utc.get(Calendar.MONTH), utc.get(Calendar.DAY_OF_MONTH), time.hour, time.minute, 0)
                    }.timeInMillis
                    onPick(at.coerceAtLeast(System.currentTimeMillis() + 60_000))
                }) { Text("Done") }
            },
            dismissButton = { TextButton(onClick = { step = 0 }) { Text("Back") } },
        )
    }
}

fun whenText(at: Long): String = SimpleDateFormat("EEE, MMM d 'at' h:mm a", Locale.getDefault()).format(at)

/** Snoozed conversations and scheduled messages, each with a way to undo it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LaterScreen(accountId: Long, scheduledSends: Boolean, onBack: () -> Unit) {
    val ctx = LocalContext.current.applicationContext
    var tick by remember { mutableIntStateOf(0) }
    val snoozed = remember(tick) { Later.snoozed(ctx, accountId) }
    val scheduled = remember(tick) { Later.scheduled(ctx, accountId) }
    Scaffold(topBar = {
        TopAppBar(title = { Text(if (scheduledSends) "Scheduled" else "Snoozed") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } })
    }) { pad ->
        val empty = if (scheduledSends) scheduled.isEmpty() else snoozed.isEmpty()
        if (empty) {
            EmptyState(
                if (scheduledSends) Icons.Outlined.Schedule else Icons.Outlined.Snooze,
                if (scheduledSends) "Nothing scheduled" else "Nothing snoozed",
                if (scheduledSends) "Choose Schedule send in a new message's menu." else "Snooze a conversation and it comes back to your Inbox when you choose.",
                Modifier.padding(pad).padding(top = 80.dp),
            )
        } else LazyColumn(Modifier.fillMaxSize().padding(pad)) {
            if (scheduledSends) items(scheduled, key = { it.id }) { s ->
                ListItem(
                    headlineContent = { Text(s.subject) },
                    supportingContent = { Text("To ${s.to.ifBlank { "…" }} · ${whenText(s.sendAt)}") },
                    trailingContent = { IconButton(onClick = { Later.cancelSend(ctx, s.id); tick++ }) { Icon(Icons.Outlined.Close, "Cancel send (keep in Drafts)") } },
                )
            } else items(snoozed, key = { it.id }) { s ->
                ListItem(
                    headlineContent = { Text(s.subject) },
                    supportingContent = { Text("Back ${whenText(s.until)}") },
                    trailingContent = { TextButton(onClick = { Later.unsnooze(ctx, s.id); tick++ }) { Text("Unsnooze") } },
                )
            }
        }
    }
}
