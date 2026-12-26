package com.williamsfyi.post.later

import android.app.Application
import android.content.Intent
import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.TableChart
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.williamsfyi.post.data.JmapExtras
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class Kind(val label: String, val icon: ImageVector) {
    ALL("All", Icons.Outlined.InsertDriveFile), IMAGES("Photos", Icons.Outlined.Image), PDF("PDFs", Icons.Outlined.PictureAsPdf),
    DOCS("Documents", Icons.Outlined.Description), SHEETS("Spreadsheets", Icons.Outlined.TableChart), OTHER("Other", Icons.Outlined.InsertDriveFile);

    companion object {
        fun of(type: String?, name: String?): Kind {
            val t = type.orEmpty().lowercase(); val ext = name.orEmpty().substringAfterLast('.', "").lowercase()
            return when {
                t.startsWith("image/") -> IMAGES
                t == "application/pdf" || ext == "pdf" -> PDF
                ext in setOf("xls", "xlsx", "csv", "ods", "numbers") || "spreadsheet" in t || "excel" in t || t == "text/csv" -> SHEETS
                ext in setOf("doc", "docx", "odt", "rtf", "txt", "md", "pages", "ppt", "pptx", "odp", "key") || "word" in t || "presentation" in t || t.startsWith("text/") -> DOCS
                else -> OTHER
            }
        }
    }
}

/** Every attachment in the account, newest first, by kind or by search; tap to open, or go to its conversation. */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun AttachmentsScreen(accountId: Long, onBack: () -> Unit, onOpenThread: (String) -> Unit) {
    val ctx = LocalContext.current
    val app = ctx.applicationContext as Application
    val extras = remember(accountId) { JmapExtras(app, accountId) }
    var query by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf(Kind.ALL) }
    var hits by remember { mutableStateOf<List<JmapExtras.AttachmentHit>?>(null) }
    var failed by remember { mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(accountId, query) {
        if (query.isNotEmpty()) delay(400)
        failed = false
        val r = runCatching { extras.attachments(query.ifBlank { null }) }
        hits = r.getOrNull() ?: hits.orEmpty()
        failed = r.isFailure
    }
    fun open(h: JmapExtras.AttachmentHit) = scope.launch {
        val r = runCatching {
            withContext(Dispatchers.IO) {
                val dir = java.io.File(ctx.cacheDir, "local-attachment/view").apply { mkdirs() }
                val safe = (h.part.name ?: "attachment").replace(Regex("""[\\/:*?"<>|]"""), "_")
                val f = java.io.File(dir, safe)
                if (!f.exists() || f.length() != (h.part.size ?: -1L)) f.writeBytes(extras.download(h.part))
                FileProvider.getUriForFile(ctx, ctx.packageName + ".provider.FileProvider", f)
            }
        }
        val uri = r.getOrNull()
        if (uri == null) { snackbar.showSnackbar("Couldn't download ${h.part.name ?: "the attachment"}"); return@launch }
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, h.part.type ?: "application/octet-stream").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { ctx.startActivity(Intent.createChooser(view, h.part.name)) }.onFailure { snackbar.showSnackbar("No app can open this file") }
    }
    Scaffold(
        topBar = { TopAppBar(title = { Text("Attachments") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(pad)) {
            OutlinedTextField(
                query, { query = it }, singleLine = true, placeholder = { Text("Search attachments and messages") },
                leadingIcon = { Icon(Icons.Outlined.Search, null) }, shape = RoundedCornerShape(28.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            )
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Kind.entries.forEach { k -> FilterChip(selected = kind == k, onClick = { kind = k }, label = { Text(k.label) }) }
            }
            val shown = hits?.filter { kind == Kind.ALL || Kind.of(it.part.type, it.part.name) == kind }
            when {
                shown == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                shown.isEmpty() -> Text(
                    if (failed) "Couldn't reach your mail. Check your connection." else "No attachments" + if (query.isNotBlank()) " match" else "",
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp),
                )
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(shown, key = { it.emailId + "/" + it.part.blobId + "/" + it.part.partId }) { h ->
                        val k = Kind.of(h.part.type, h.part.name)
                        ListItem(
                            modifier = Modifier.clickable { open(h) },
                            leadingContent = {
                                Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.secondaryContainer) {
                                    Icon(if (k == Kind.ALL) Kind.OTHER.icon else k.icon, null, Modifier.padding(10.dp).size(22.dp))
                                }
                            },
                            headlineContent = { Text(h.part.name ?: "Attachment", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            supportingContent = {
                                val date = h.receivedAt?.toEpochMilli()?.let { DateUtils.getRelativeTimeSpanString(it).toString() }
                                Text(listOfNotNull(h.part.size?.let(::humanSize), h.fromName?.ifBlank { null } ?: h.from, date).joinToString(" · ") +
                                    (h.subject?.let { "\n$it" } ?: ""), maxLines = 2, overflow = TextOverflow.Ellipsis)
                            },
                            trailingContent = { IconButton(onClick = { onOpenThread(h.threadId) }) { Icon(Icons.Outlined.Forum, "Show conversation") } },
                        )
                    }
                }
            }
        }
    }
}

private fun humanSize(bytes: Long): String = when {
    bytes >= 1_000_000 -> "%.1f MB".format(bytes / 1_000_000.0)
    bytes >= 1_000 -> "${bytes / 1_000} KB"
    else -> "$bytes B"
}
