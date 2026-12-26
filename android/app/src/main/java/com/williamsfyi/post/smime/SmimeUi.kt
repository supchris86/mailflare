package com.williamsfyi.post.smime

import android.app.Activity
import android.security.KeyChain
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.GppGood
import androidx.compose.material.icons.outlined.GppMaybe
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import com.williamsfyi.post.thread.HtmlView
import com.williamsfyi.post.thread.Links

/**
 * A message's S/MIME, above its text: who signed it and whether that holds up; for an encrypted message, the
 * decrypted text itself ([onShown] true: the card hides the server's copy, which is only the encrypted blob).
 */
@Composable
fun SmimeBox(emailId: String, from: String?, extras: JmapExtras, settings: Settings, onShown: (Boolean) -> Unit) {
    val context = LocalContext.current
    var retry by remember { mutableIntStateOf(0) }
    var result by remember(emailId) { mutableStateOf<SMime.Result?>(null) }
    LaunchedEffect(emailId, retry) {
        result = runCatching {
            val raw = extras.rawMessage(emailId) ?: error("Couldn't download the message")
            SMime.read(context, extras.accountId, raw, from)
        }.getOrElse { SMime.Result(false, SMime.Trust.UNKNOWN, null, false, null, it.message) }
        onShown(result?.decrypted != null)
    }
    val r = result ?: return
    val (icon, tint, line) = when {
        r.signed && r.trust == SMime.Trust.VERIFIED -> Triple(Icons.Outlined.GppGood, Color(0xFF2E7D32), "Signed by ${r.signer}")
        r.signed && r.trust == SMime.Trust.UNTRUSTED -> Triple(Icons.Outlined.GppMaybe, Color(0xFFB26A00), "Signed by ${r.signer}, but ${r.problem?.replaceFirstChar { it.lowercase() }}")
        r.signed -> Triple(Icons.Outlined.ErrorOutline, MaterialTheme.colorScheme.error, r.problem ?: "The signature doesn't match")
        r.encrypted && r.decrypted != null -> Triple(Icons.Outlined.Lock, MaterialTheme.colorScheme.primary, "Encrypted with S/MIME")
        r.encrypted -> Triple(Icons.Outlined.Lock, MaterialTheme.colorScheme.error, r.problem ?: "Couldn't decrypt this message")
        else -> return
    }
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text((if (r.encrypted && r.signed && r.decrypted != null) "Encrypted with S/MIME · " else "") + line, style = MaterialTheme.typography.bodyMedium)
            }
            if (r.encrypted && r.decrypted == null && SMime.alias(context, extras.accountId) == null) {
                TextButton(onClick = {
                    (context as? Activity)?.let { a ->
                        KeyChain.choosePrivateKeyAlias(a, { alias -> if (alias != null) { SMime.setAlias(context, extras.accountId, alias); retry++ } }, null, null, null, -1, null)
                    }
                }) { Text("Choose your certificate") }
            }
        }
    }
    r.decrypted?.let { part ->
        val html = remember(part) { part.displayHtml() }
        val names = remember(part) { part.attachmentNames() }
        if (html != null) HtmlView(HtmlBody(html, emptyMap(), false), allowRemote = false, loadInline = { null }, modifier = Modifier.fillMaxWidth(),
            textZoom = settings.textSize, onLink = { Links.request(context, it, settings.confirmLinks, settings.cleanLinks) })
        if (names.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text("Inside: " + names.joinToString(", "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
