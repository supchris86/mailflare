package com.williamsfyi.post.settings

import android.app.Application
import android.content.Intent
import android.provider.Settings as AndroidSettings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.BatterySaver
import androidx.compose.material.icons.outlined.Bedtime
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.MusicNote
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.push.Delivery
import com.williamsfyi.post.push.GooglePush
import com.williamsfyi.post.push.InstantMailService
import com.williamsfyi.post.push.LinkState
import com.williamsfyi.post.push.NotificationPrefs
import com.williamsfyi.post.push.NotifySettings
import com.williamsfyi.post.push.QuickAction
import com.williamsfyi.post.ui.Avatar
import kotlinx.coroutines.launch
import rs.ltt.android.entity.AccountName
import rs.ltt.android.repository.MainRepository

/** Notifications, like Sterna's: per account delivery, quick actions, quiet hours, sounds. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NotificationsScreen(onBack: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val scope = rememberCoroutineScope()
    val accounts by remember { MainRepository(app).accountNames }.observeAsState(emptyList())
    val prefs by remember { NotifySettings.prefs(app) }.collectAsState(NotificationPrefs())
    var editing by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current

    Scaffold(topBar = {
        TopAppBar(title = { Text("Notifications") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } })
    }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState())) {
            Header("Accounts")
            accounts.forEach { a -> AccountRow(app, a) { scope.launch { it(); InstantMailService.start(app) } } }
            Text(
                "Firebase works like Gmail: Google's Firebase Cloud Messaging wakes Post when mail arrives, with no connection kept open " +
                    "and no ongoing notification. The wake-up is encrypted and carries nothing about the email; Post then fetches it from your server. " +
                    "Connected keeps a connection open to your mail server instead, with no Google services involved; Android shows a quiet ongoing " +
                    "notification for it, which you can hide in Sounds and channels. 15 min checks every 15 minutes.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Header("On each notification")
            ListItem(
                headlineContent = { Text("Quick actions") },
                supportingContent = { Text(prefs.quickActions.joinToString(", ") { it.label }.ifEmpty { "None" }) },
                modifier = Modifier.clickable { editing = "actions" },
            )
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Header("Quiet hours")
            ListItem(
                headlineContent = { Text("Quiet hours") },
                supportingContent = { Text(if (prefs.quietHours) "Silent from ${hhmm(prefs.quietFrom)} to ${hhmm(prefs.quietTo)}" else "Off") },
                leadingContent = { Icon(Icons.Outlined.Bedtime, null) },
                trailingContent = { Switch(prefs.quietHours, { v -> scope.launch { NotifySettings.setQuietHours(app, v, prefs.quietFrom, prefs.quietTo) } }) },
            )
            if (prefs.quietHours) {
                Row(Modifier.padding(horizontal = 56.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { editing = "from" }) { Text("From ${hhmm(prefs.quietFrom)}") }
                    TextButton(onClick = { editing = "to" }) { Text("To ${hhmm(prefs.quietTo)}") }
                }
                Text(
                    "Mail still shows up during quiet hours, just without sound or vibration.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            ListItem(
                headlineContent = { Text("Sounds and channels") },
                supportingContent = { Text("Each account has its own channel, so each can have its own sound") },
                leadingContent = { Icon(Icons.Outlined.MusicNote, null) },
                modifier = Modifier.clickable {
                    context.startActivity(Intent(AndroidSettings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(AndroidSettings.EXTRA_APP_PACKAGE, context.packageName))
                },
            )
        }
    }

    when (editing) {
        "actions" -> ActionsDialog(prefs.quickActions, onDone = { list -> scope.launch { NotifySettings.setQuickActions(app, list) }; editing = null })
        "from", "to" -> {
            val start = if (editing == "from") prefs.quietFrom else prefs.quietTo
            val state = rememberTimePickerState(initialHour = start / 60, initialMinute = start % 60)
            AlertDialog(
                onDismissRequest = { editing = null },
                title = { Text(if (editing == "from") "Quiet from" else "Quiet until") },
                text = { TimePicker(state) },
                confirmButton = {
                    TextButton(onClick = {
                        val m = state.hour * 60 + state.minute
                        val (f, t) = if (editing == "from") m to prefs.quietTo else prefs.quietFrom to m
                        scope.launch { NotifySettings.setQuietHours(app, true, f, t) }
                        editing = null
                    }) { Text("OK") }
                },
                dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun AccountRow(app: Application, a: AccountName, change: (suspend () -> Unit) -> Unit) {
    val google = remember { NotifySettings.hasGooglePush(app) }
    val unified = remember { NotifySettings.hasUnifiedPush(app) }
    val state by remember(a.id) { NotifySettings.account(app, a.id) }.collectAsState(true to (if (google) Delivery.GOOGLE_PUSH else Delivery.INSTANT))
    val (on, delivery) = state
    val link = InstantMailService.states[a.id]
    Column(Modifier.padding(bottom = 8.dp)) {
        ListItem(
            headlineContent = { Text(a.name) },
            supportingContent = {
                Text(
                    when {
                        !on -> "No notifications"
                        delivery == Delivery.BATTERY_SAVER -> "Battery saver: checks every 15 minutes"
                        link == LinkState.GOOGLE -> "Firebase: new mail arrives through Google, no connection kept open"
                        link == LinkState.UNIFIED -> "UnifiedPush: new mail arrives through your UnifiedPush app (ntfy), no Google"
                        delivery == Delivery.UNIFIED_PUSH && (link == LinkState.CONNECTED || link == LinkState.CONNECTING || link == LinkState.WAITING) ->
                            "UnifiedPush isn't working yet" + (com.williamsfyi.post.push.UnifiedPushRelay.problems[a.id]?.let { ": $it" } ?: "") + ". Post stays connected meanwhile."
                        delivery == Delivery.UNIFIED_PUSH -> "UnifiedPush: setting up…"
                        delivery == Delivery.GOOGLE_PUSH && link == LinkState.PUSH -> "Your server wakes Post when mail arrives"
                        delivery == Delivery.GOOGLE_PUSH && (link == LinkState.CONNECTED || link == LinkState.CONNECTING || link == LinkState.WAITING) ->
                            "Firebase isn't working for this account" + (GooglePush.problems[a.id]?.let { ": $it" } ?: "") + ". Post stays connected meanwhile."
                        delivery == Delivery.GOOGLE_PUSH -> "Firebase: setting up…"
                        link == LinkState.CONNECTED -> "Always connected: connected"
                        link == LinkState.CONNECTING -> "Always connected: connecting…"
                        link == LinkState.WAITING -> "Always connected: reconnecting when the network is back"
                        link == LinkState.PUSH -> "Your server pushes new mail"
                        link == LinkState.PERIODIC -> "Checks every 15 minutes (no live connection on this server)"
                        else -> "Always connected"
                    },
                )
            },
            leadingContent = { Avatar(a.name, a.name) },
            trailingContent = { Switch(on, { v -> change { NotifySettings.setNotifications(app, a.id, v) } }) },
        )
        if (on) {
            Row(Modifier.padding(start = 72.dp), horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween)) {
                // Google push (FCM, battery-friendly), Always connected (no Google), Battery saver.
                if (google) ToggleButton(
                    checked = delivery == Delivery.GOOGLE_PUSH,
                    onCheckedChange = { change { NotifySettings.setDelivery(app, a.id, Delivery.GOOGLE_PUSH) } },
                    shapes = ButtonGroupDefaults.connectedLeadingButtonShapes(),
                    modifier = Modifier.semantics { contentDescription = "Firebase" },
                ) { Text("Firebase") }
                ToggleButton(
                    checked = delivery == Delivery.INSTANT,
                    onCheckedChange = { change { NotifySettings.setDelivery(app, a.id, Delivery.INSTANT) } },
                    shapes = if (google) ButtonGroupDefaults.connectedMiddleButtonShapes() else ButtonGroupDefaults.connectedLeadingButtonShapes(),
                    modifier = Modifier.semantics { contentDescription = "Always connected" },
                ) { Icon(Icons.Outlined.Bolt, null, Modifier.padding(end = 6.dp)); Text("Connected") }
                ToggleButton(
                    checked = delivery == Delivery.BATTERY_SAVER,
                    onCheckedChange = { change { NotifySettings.setDelivery(app, a.id, Delivery.BATTERY_SAVER) } },
                    shapes = ButtonGroupDefaults.connectedTrailingButtonShapes(),
                    modifier = Modifier.semantics { contentDescription = "Battery saver, every 15 minutes" },
                ) { Text("15 min") }
            }
            if (unified) Row(Modifier.padding(start = 72.dp, top = 4.dp)) {
                ToggleButton(
                    checked = delivery == Delivery.UNIFIED_PUSH,
                    onCheckedChange = { change { NotifySettings.setDelivery(app, a.id, Delivery.UNIFIED_PUSH) } },
                    modifier = Modifier.semantics { contentDescription = "UnifiedPush, through ntfy, no Google" },
                ) { Text("UnifiedPush (no Google)") }
            }
        }
    }
}

@Composable
private fun ActionsDialog(current: List<QuickAction>, onDone: (List<QuickAction>) -> Unit) {
    var chosen by remember { mutableStateOf(current) }
    AlertDialog(
        onDismissRequest = { onDone(current) },
        title = { Text("Quick actions") },
        text = {
            Column {
                Text("Choose up to three, in the order they should appear.", style = MaterialTheme.typography.bodyMedium)
                QuickAction.entries.forEach { a ->
                    val i = chosen.indexOf(a)
                    ListItem(
                        headlineContent = { Text(a.label + if (a == QuickAction.REPLY) " (type right in the notification)" else "") },
                        leadingContent = { Checkbox(checked = i >= 0, onCheckedChange = null) },
                        trailingContent = { if (i >= 0) Text("${i + 1}") },
                        modifier = Modifier.clickable(role = Role.Checkbox) {
                            chosen = if (i >= 0) chosen - a else if (chosen.size < 3) chosen + a else chosen
                        },
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = { onDone(chosen) }) { Text("Done") } },
    )
}

@Composable
private fun Header(text: String) {
    Text(text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp))
}

private fun hhmm(minutes: Int): String = java.time.LocalTime.of(minutes / 60, minutes % 60)
    .format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))

