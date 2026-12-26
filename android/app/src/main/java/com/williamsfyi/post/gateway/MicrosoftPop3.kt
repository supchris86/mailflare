package com.williamsfyi.post.gateway

import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/**
 * Microsoft 365 over POP3 (work mail with IMAP turned off): Microsoft takes no passwords there, so the person signs in
 * on Microsoft's page with a short code, and Post adds the mailbox with that sign-in for reading (POP3) and sending.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MicrosoftPop3Sheet(email: String, name: String, onAdded: (Long) -> Unit, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val app = ctx.applicationContext as Application
    var attempt by remember { mutableIntStateOf(0) }
    var clientId by remember { mutableStateOf("") }
    var askId by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf<Gateway.MicrosoftCode?>(null) }
    var status by remember { mutableStateOf<String?>("Asking Microsoft for a sign-in code…") }
    var problem by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(attempt) {
        problem = null; code = null; status = "Asking Microsoft for a sign-in code…"
        val c = runCatching { Gateway.microsoftStart(app, clientId) }.getOrElse { e ->
            val m = e.message ?: "Microsoft's sign-in failed"
            if (m.contains("Set up Sign in with Microsoft")) askId = true
            problem = m; status = null; return@LaunchedEffect
        }
        code = c; status = "Waiting for you to sign in…"
        val until = System.currentTimeMillis() + c.expiresIn * 1000
        while (System.currentTimeMillis() < until) {
            delay(c.interval * 1000)
            val r = runCatching { Gateway.microsoftPoll(c.flow) }.getOrElse { e -> problem = e.message; status = null; return@LaunchedEffect } ?: continue
            val (key, signedIn) = r
            val address = email.trim().ifEmpty { signedIn.orEmpty() }
            status = "Adding ${address}…"
            runCatching {
                Gateway.allowLocal(app)
                val body = OtherAccounts.microsoftPop3Body(name, address, key)
                Gateway.test(app, body)
                OtherAccounts.add(app, body)
            }.onSuccess { onAdded(it) }.onFailure { e -> problem = e.message ?: "The mailbox couldn't be added"; status = null }
            return@LaunchedEffect
        }
        problem = "The code expired before the sign-in finished. Start again."; status = null
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Sign in with Microsoft", style = MaterialTheme.typography.titleLarge)
            Text("Microsoft 365 takes no passwords for POP3 or sending. Sign in on Microsoft's page with the code below; Post never sees your password.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            code?.let { c ->
                SelectionContainer {
                    Text(c.userCode, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 34.sp, letterSpacing = 4.sp,
                        modifier = Modifier.align(Alignment.CenterHorizontally))
                }
                Button(onClick = { copyAndOpen(ctx, c) }, modifier = Modifier.fillMaxWidth()) { Text("Copy code and open Microsoft") }
            }
            if (askId) {
                Text("Post needs the sign-in app's Application (client) ID from Microsoft Entra. In the app: API permissions → add POP.AccessAsUser.All and SMTP.Send (Office 365 Exchange Online); Authentication → Allow public client flows: Yes.",
                    style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(clientId, { clientId = it.trim() }, label = { Text("Application (client) ID") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
            status?.let {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Text(it)
                }
            }
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            if (problem != null) TextButton(onClick = { attempt++ }, enabled = !askId || clientId.isNotBlank()) { Text("Try again") }
        }
    }
}

private fun copyAndOpen(ctx: Context, c: Gateway.MicrosoftCode) {
    (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager)?.setPrimaryClip(ClipData.newPlainText("Microsoft sign-in code", c.userCode))
    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(c.uri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
