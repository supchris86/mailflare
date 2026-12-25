package com.williamsfyi.post.packages

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.google.gson.JsonObject
import com.williamsfyi.post.ui.EmptyState
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.launch

private enum class Section(val title: String) { TODAY("Arriving today"), ON_THE_WAY("On the way"), DELIVERED("Delivered"), ARCHIVED("Archived") }

private fun sectionOf(p: Pkg) = when {
    p.archived -> Section.ARCHIVED
    p.arrivingToday -> Section.TODAY
    p.delivered -> Section.DELIVERED
    else -> Section.ON_THE_WAY
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PackagesScreen(accountId: Long, onBack: () -> Unit) {
    val ctx = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var list by remember(accountId) { mutableStateOf<List<Pkg>?>(null) }
    var failure by remember(accountId) { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<Pkg?>(null) }
    var deleting by remember { mutableStateOf<Pkg?>(null) }
    var showArchived by rememberSaveable { mutableStateOf(false) }

    fun run(op: String, body: JsonObject? = null, done: String? = null) {
        scope.launch {
            runCatching { Packages.call(ctx, accountId, op, body) }
                .onSuccess { list = it; failure = null; done?.let { m -> snackbar.showSnackbar(m) } }
                .onFailure { e -> if (list == null) failure = e.message else snackbar.showSnackbar(e.message ?: "Something went wrong") }
            refreshing = false
        }
    }
    LaunchedEffect(accountId) { run("list") }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Packages") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            )
        },
        floatingActionButton = {
            if (list != null) ExtendedFloatingActionButton(onClick = { adding = true }, icon = { Icon(Icons.Outlined.Add, null) }, text = { Text("Add") })
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                failure != null && list == null -> EmptyState(Icons.Outlined.LocalShipping, "Couldn't load your packages", failure)
                list == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                else -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { refreshing = true; run("list") }, modifier = Modifier.fillMaxSize()) {
                    val groups = list!!.groupBy(::sectionOf)
                    val visible = Section.entries.filter { it != Section.ARCHIVED || showArchived }.filter { !groups[it].isNullOrEmpty() }
                    if (visible.isEmpty() && groups[Section.ARCHIVED].isNullOrEmpty()) {
                        LazyColumn(Modifier.fillMaxSize()) {
                            item {
                                EmptyState(
                                    Icons.Outlined.LocalShipping, "No packages yet",
                                    "Shipping emails from UPS, USPS, FedEx, DHL and Amazon show up here by themselves. You can also add a tracking number.",
                                    Modifier.padding(top = 80.dp),
                                )
                            }
                        }
                    } else {
                        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 96.dp)) {
                            for (s in visible) {
                                item(key = "h-${s.name}") {
                                    Text(
                                        s.title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.padding(start = 4.dp, top = 20.dp, bottom = 8.dp),
                                    )
                                }
                                val items = groups[s].orEmpty().sortedWith(
                                    if (s == Section.DELIVERED) compareByDescending { it.deliveredAt ?: it.updated }
                                    else compareBy<Pkg> { it.eta ?: Long.MAX_VALUE }.thenByDescending { it.updated },
                                )
                                items(items, key = { it.id }) { p ->
                                    PackageCard(
                                        p,
                                        onTrack = { if (p.url.isNotEmpty()) runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(p.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } },
                                        onRename = { renaming = p },
                                        onArchive = { run("update", Packages.body("id" to p.id, "archived" to !p.archived), if (p.archived) "Moved back" else "Archived") },
                                        onDelete = { deleting = p },
                                    )
                                    Spacer(Modifier.height(10.dp))
                                }
                            }
                            val archived = groups[Section.ARCHIVED].orEmpty().size
                            if (archived > 0) item(key = "archived-toggle") {
                                TextButton(onClick = { showArchived = !showArchived }, modifier = Modifier.padding(top = 8.dp)) {
                                    Text(if (showArchived) "Hide archived" else "Show archived ($archived)")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (adding) AddDialog(onDismiss = { adding = false }) { number, title ->
        adding = false
        run("add", Packages.body("number" to number, "title" to title.ifBlank { null }), "Package added")
    }
    renaming?.let { p ->
        RenameDialog(p.title, onDismiss = { renaming = null }) { name -> renaming = null; run("update", Packages.body("id" to p.id, "title" to name), "Renamed") }
    }
    deleting?.let { p ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this package?") },
            text = { Text("“${p.title}” goes away here, in the web app and in Post for Windows. Another shipping email for it would bring it back.") },
            confirmButton = { TextButton(onClick = { deleting = null; run("delete", Packages.body("id" to p.id), "Deleted") }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun PackageCard(p: Pkg, onTrack: () -> Unit, onRename: () -> Unit, onArchive: () -> Unit, onDelete: () -> Unit) {
    var open by rememberSaveable(p.id) { mutableStateOf(false) }
    val delayed = p.status == "exception"
    Card(
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
        modifier = Modifier.fillMaxWidth().clickable { open = !open },
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier.size(44.dp).background(
                        if (p.delivered) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.primaryContainer,
                        RoundedCornerShape(14.dp),
                    ),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.LocalShipping, null,
                        tint = if (p.delivered) MaterialTheme.colorScheme.onTertiaryContainer else MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                }
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(p.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    val line = listOf(p.carrierName, p.statusText).filter { it.isNotBlank() }.joinToString(" · ")
                    Text(
                        line, style = MaterialTheme.typography.bodyMedium,
                        color = if (delayed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            val day = dayText(p)
            if (day.isNotEmpty()) {
                Text(day, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp))
            }
            LinearProgressIndicator(
                progress = { p.progress },
                color = if (delayed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
            )
            AnimatedVisibility(open) {
                Column(Modifier.padding(top = 14.dp)) {
                    if (p.number.isNotEmpty()) Text("Tracking number ${p.number}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (p.store.isNotEmpty()) Text("From ${p.store}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    val fmt = remember { DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.getDefault()) }
                    p.events.asReversed().take(6).forEach { e ->
                        Row(Modifier.padding(top = 8.dp)) {
                            Text(
                                Instant.ofEpochMilli(e.at).atZone(ZoneId.systemDefault()).format(fmt),
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.width(104.dp),
                            )
                            Text(e.text, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (p.url.isNotEmpty()) FilledTonalButton(onClick = onTrack) {
                            Icon(Icons.Outlined.OpenInNew, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Track")
                        }
                        Spacer(Modifier.weight(1f))
                        IconButton(onClick = onRename) { Icon(Icons.Outlined.Edit, "Rename") }
                        IconButton(onClick = onArchive) { Icon(if (p.archived) Icons.Outlined.Unarchive else Icons.Outlined.Archive, if (p.archived) "Move back" else "Archive") }
                        IconButton(onClick = onDelete) { Icon(Icons.Outlined.Delete, "Delete") }
                    }
                }
            }
        }
    }
}

@Composable
private fun AddDialog(onDismiss: () -> Unit, onAdd: (number: String, title: String) -> Unit) {
    var number by remember { mutableStateOf("") }
    var title by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add a package") },
        text = {
            Column {
                OutlinedTextField(number, { number = it }, label = { Text("Tracking number") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(title, { title = it }, label = { Text("Name (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
        },
        confirmButton = { TextButton(enabled = number.isNotBlank(), onClick = { onAdd(number.trim(), title.trim()) }) { Text("Add") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun RenameDialog(current: String, onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var name by remember { mutableStateOf(current) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Rename") },
        text = { OutlinedTextField(name, { name = it }, singleLine = true, modifier = Modifier.fillMaxWidth()) },
        confirmButton = { TextButton(enabled = name.isNotBlank(), onClick = { onSave(name.trim()) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
