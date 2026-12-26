package com.williamsfyi.post.compose

import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Save
import androidx.compose.material.icons.outlined.ShortText
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject

/** A saved reply (Sterna's quick replies / templates), kept on this phone for every account. */
data class Template(val title: String, val text: String)

object Templates {
    private fun sp(c: Context) = c.getSharedPreferences("post_templates", Context.MODE_PRIVATE)

    fun all(c: Context): List<Template> {
        val raw = sp(c).getString("list", null) ?: return DEFAULTS
        return runCatching {
            val a = JSONArray(raw)
            (0 until a.length()).map { a.getJSONObject(it).let { o -> Template(o.getString("title"), o.getString("text")) } }
        }.getOrDefault(emptyList())
    }

    fun save(c: Context, list: List<Template>) {
        val a = JSONArray(); list.forEach { a.put(JSONObject().put("title", it.title).put("text", it.text)) }
        sp(c).edit().putString("list", a.toString()).apply()
    }

    /** The template goes above what's written (the signature and any quote stay below it). */
    fun insert(body: String, t: Template): String = if (body.isBlank()) t.text else t.text.trimEnd() + "\n\n" + body.trimStart('\n')

    private val DEFAULTS = listOf(
        Template("Thanks", "Thanks so much! I really appreciate it."),
        Template("Got it", "Got it, thanks. I'll take a look and get back to you soon."),
        Template("Running late", "Sorry, I'm running a few minutes late. I'll be there shortly."),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TemplatesSheet(currentBody: String, currentSubject: String, onDismiss: () -> Unit, onPick: (Template) -> Unit) {
    val ctx = LocalContext.current
    var list by remember { mutableStateOf(Templates.all(ctx)) }
    var editing by remember { mutableStateOf<Template?>(null) }
    var deleting by remember { mutableStateOf<Template?>(null) }
    fun store(l: List<Template>) { list = l; Templates.save(ctx, l) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 16.dp)) {
            Text("Templates", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            if (list.isEmpty()) Text("No templates yet. Save replies you send often, then add them with one tap.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                items(list, key = { it.title + it.text.hashCode() }) { t ->
                    ListItem(
                        leadingContent = { Icon(Icons.Outlined.ShortText, null) },
                        headlineContent = { Text(t.title) },
                        supportingContent = { Text(t.text, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                        trailingContent = { IconButton(onClick = { deleting = t }) { Icon(Icons.Outlined.DeleteOutline, "Delete ${t.title}") } },
                        modifier = Modifier.clickable { onPick(t) },
                    )
                }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilledTonalButton(onClick = { editing = Template("", "") }) { Icon(Icons.Outlined.Add, null); Text("  New") }
                if (currentBody.isNotBlank()) OutlinedButton(onClick = { editing = Template(currentSubject.take(40), currentBody.trim()) }) {
                    Icon(Icons.Outlined.Save, null); Text("  Save this message")
                }
            }
        }
    }
    editing?.let { t ->
        var title by remember(t) { mutableStateOf(t.title) }
        var text by remember(t) { mutableStateOf(t.text) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text("New template") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(title, { title = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(text, { text = it }, label = { Text("Text") }, minLines = 4, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                TextButton(enabled = text.isNotBlank(), onClick = {
                    store(list + Template(title.ifBlank { text.lineSequence().first().take(30) }, text.trim())); editing = null
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } },
        )
    }
    deleting?.let { t ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete “${t.title}”?") },
            confirmButton = { TextButton(onClick = { store(list - t); deleting = null }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}
