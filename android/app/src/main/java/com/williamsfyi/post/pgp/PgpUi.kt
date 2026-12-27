package com.williamsfyi.post.pgp

import android.app.Activity
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.GppGood
import androidx.compose.material.icons.outlined.GppMaybe
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import com.williamsfyi.post.i18n.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.data.HtmlBody
import com.williamsfyi.post.data.JmapExtras
import com.williamsfyi.post.data.Settings
import com.williamsfyi.post.smime.MimePart
import com.williamsfyi.post.thread.HtmlView
import com.williamsfyi.post.thread.Links

/** Where a message's OpenPGP data is: inline in its text, or a PGP/MIME part of the message as received. */
private suspend fun pgpInput(emailId: String, text: String?, extras: JmapExtras): Pair<ByteArray, Boolean>? {
    text?.let { OpenPgp.inlineBlock(it) }?.let { return it.toByteArray() to false }
    val raw = extras.rawMessage(emailId) ?: return null
    val top = MimePart(raw)
    fun find(p: MimePart): ByteArray? {
        if (p.contentType.startsWith("multipart/encrypted")) {
            return p.parts().firstOrNull { it.contentType.startsWith("application/octet-stream") }?.decoded()
        }
        if (p.contentType.startsWith("multipart/")) return p.parts().firstNotNullOfOrNull(::find)
        return null
    }
    return find(top)?.let { it to true } ?: OpenPgp.inlineBlock(top.text())?.let { it.toByteArray() to false }
}

/**
 * OpenKeychain's view of a message: decrypts it (or checks its signature) and shows the result. [onShown] true when
 * the decrypted text replaces the server's copy.
 */
@Composable
fun PgpBox(emailId: String, text: String?, extras: JmapExtras, settings: Settings, onShown: (Boolean) -> Unit) {
    val context = LocalContext.current
    var attempt by remember(emailId) { mutableIntStateOf(0) }
    var answer by remember(emailId) { mutableStateOf<Intent?>(null) }
    var state by remember(emailId) { mutableStateOf<OpenPgp.Result?>(null) }
    var mime by remember(emailId) { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) { answer = r.data; attempt++ }
    }
    LaunchedEffect(emailId, attempt) {
        val input = runCatching { pgpInput(emailId, text, extras) }.getOrNull()
        if (input == null) { state = null; onShown(false); return@LaunchedEffect }
        mime = input.second
        val data = (answer ?: Intent()).setAction(OpenPgp.ACTION_DECRYPT_VERIFY)
        state = OpenPgp.run(context, data, input.first)
        onShown(state is OpenPgp.Result.Success && (state as OpenPgp.Result.Success).output.isNotEmpty())
    }
    when (val s = state) {
        null -> {}
        is OpenPgp.Result.NeedsUser -> Banner(Icons.Outlined.Key, MaterialTheme.colorScheme.primary, "OpenKeychain needs you to unlock this message") {
            TextButton(onClick = { launcher.launch(IntentSenderRequest.Builder(s.intent.intentSender).build()) }) { Text("Open OpenKeychain") }
        }
        is OpenPgp.Result.Failure -> Banner(Icons.Outlined.ErrorOutline, MaterialTheme.colorScheme.error, "OpenKeychain: ${s.message}") {
            TextButton(onClick = { answer = null; attempt++ }) { Text("Try again") }
        }
        is OpenPgp.Result.Success -> {
            val sig = OpenPgp.signatureText(s.signature)
            val encrypted = s.output.isNotEmpty()
            val line = listOfNotNull(if (encrypted) "Decrypted with OpenKeychain" else null, sig?.second).joinToString(" · ")
            if (line.isNotEmpty()) Banner(
                when { sig?.first == false -> Icons.Outlined.GppMaybe; sig != null -> Icons.Outlined.GppGood; else -> Icons.Outlined.Lock },
                when { sig?.first == false -> Color(0xFFB26A00); sig != null -> Color(0xFF2E7D32); else -> MaterialTheme.colorScheme.primary },
                line,
            ) {}
            if (encrypted) {
                if (mime) {
                    val part = remember(s) { MimePart(s.output) }
                    val html = remember(part) { part.displayHtml() }
                    if (html != null) HtmlView(HtmlBody(html, emptyMap(), false), allowRemote = false, loadInline = { null }, modifier = Modifier.fillMaxWidth(),
                        textZoom = settings.textSize, onLink = { Links.request(context, it, settings.confirmLinks, settings.cleanLinks) })
                    val names = remember(part) { part.attachmentNames() }
                    if (names.isNotEmpty()) Text("Inside: " + names.joinToString(", "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    SelectionContainer { Text(String(s.output, Charsets.UTF_8), style = MaterialTheme.typography.bodyLarge) }
                }
            }
        }
    }
}

@Composable
private fun Banner(icon: androidx.compose.ui.graphics.vector.ImageVector, tint: Color, text: String, action: @Composable () -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            }
            action()
        }
    }
}
