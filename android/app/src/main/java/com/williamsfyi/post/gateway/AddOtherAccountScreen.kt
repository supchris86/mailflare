package com.williamsfyi.post.gateway

import android.app.Application
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** "Gmail, Outlook or other email": email and password; servers filled in where Post knows them; Test, then Add. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddOtherAccountScreen(onAdded: (Long) -> Unit, onCancel: () -> Unit) {
    val app = LocalContext.current.applicationContext as Application
    val scope = rememberCoroutineScope()
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var user by rememberSaveable { mutableStateOf("") }
    var imapHost by rememberSaveable { mutableStateOf("") }
    var imapPort by rememberSaveable { mutableStateOf("993") }
    var imapTls by rememberSaveable { mutableStateOf("tls") }
    var smtpHost by rememberSaveable { mutableStateOf("") }
    var smtpPort by rememberSaveable { mutableStateOf("465") }
    var smtpTls by rememberSaveable { mutableStateOf("tls") }
    var note by rememberSaveable { mutableStateOf<String?>(null) }
    var detectedFor by rememberSaveable { mutableStateOf("") }
    var servers by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var ok by remember { mutableStateOf(false) }
    var provider by remember { mutableStateOf<String?>(null) }
    // POP3 (some work and ISP mailboxes): incoming mail over POP3 instead of IMAP.
    var pop3 by rememberSaveable { mutableStateOf(false) }
    fun usePop3(on: Boolean) {
        pop3 = on
        if (on) {
            servers = true
            if (!OtherAccounts.isPop3Port(imapPort.toIntOrNull() ?: 0)) { imapPort = "995"; imapTls = "tls" }
            val domain = email.substringAfterLast('@', "").trim()
            imapHost = when {
                imapHost.startsWith("imap.") -> "pop." + imapHost.removePrefix("imap.")
                imapHost.isBlank() && domain.isNotEmpty() -> "pop.$domain"
                else -> imapHost
            }
        } else if (OtherAccounts.isPop3Port(imapPort.toIntOrNull() ?: 0)) {
            imapPort = "993"; imapTls = "tls"
            if (imapHost.startsWith("pop.")) imapHost = "imap." + imapHost.removePrefix("pop.")
        }
    }
    var msPop3 by remember { mutableStateOf(false) }
    if (msPop3) MicrosoftPop3Sheet(email, name, onAdded = { id -> msPop3 = false; onAdded(id) }, onDismiss = { msPop3 = false })
    provider?.let { p -> ProviderSignInSheet(p, email, onAdded = { id -> provider = null; onAdded(id) }, onDismiss = { provider = null }) }

    fun body() = if (pop3) OtherAccounts.pop3Body(name, email, user, password,
        OtherAccounts.Endpoint(imapHost, imapPort.toIntOrNull() ?: 995, imapTls), OtherAccounts.Endpoint(smtpHost, smtpPort.toIntOrNull() ?: 465, smtpTls))
    else OtherAccounts.body(name, email, user, password,
        OtherAccounts.Endpoint(imapHost, imapPort.toIntOrNull() ?: 993, imapTls), OtherAccounts.Endpoint(smtpHost, smtpPort.toIntOrNull() ?: 465, smtpTls))

    suspend fun detectIfNeeded() {
        val e = email.trim()
        if (!e.contains('@') || e == detectedFor) return
        busy = "Finding your mail servers…"
        val d = OtherAccounts.detect(e)
        if (!pop3) { imapHost = d.imap.host; imapPort = d.imap.port.toString(); imapTls = d.imap.tls }
        else if (imapHost.isBlank()) imapHost = "pop." + e.substringAfterLast('@')
        smtpHost = d.smtp.host; smtpPort = d.smtp.port.toString(); smtpTls = d.smtp.tls
        note = d.note.ifBlank { null }
        if (d.source == "guess") servers = true
        detectedFor = e
        busy = null
    }

    fun run(label: String, block: suspend () -> Unit) {
        if (busy != null) return
        message = null; ok = false
        scope.launch {
            try { detectIfNeeded(); busy = label; block() }
            catch (e: Exception) {
                val m = e.message ?: e.javaClass.simpleName
                // Microsoft 365 (work and school) and Outlook.com take no passwords for POP3, IMAP or SMTP.
                message = if (Regex("basic authentication is disabled|5\\.7\\.139|SmtpClientAuthentication is disabled", RegexOption.IGNORE_CASE).containsMatchIn(m))
                    if (pop3) "Microsoft turned off password sign-in for this mailbox. Use Sign in with Microsoft (POP3) below: you sign in on Microsoft's page and Post never sees the password."
                    else "Microsoft turned off password sign-in for this mailbox. Use Sign in with Microsoft at the top: you sign in on Microsoft's page and Post never sees the password."
                else m
                ok = false
            }
            finally { busy = null }
        }
    }

    Scaffold(topBar = {
        TopAppBar(title = { Text("Other email") }, navigationIcon = { IconButton(onClick = onCancel) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } })
    }) { pad ->
        Column(Modifier.fillMaxSize().padding(pad).imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Gmail, Outlook.com, iCloud, Yahoo, Fastmail, your work's or any other IMAP or POP3 mailbox. Post connects to it from this phone; your password stays here, encrypted.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                androidx.compose.material3.OutlinedButton(onClick = { provider = "google" }, modifier = Modifier.weight(1f)) { Text("Sign in with Google") }
                androidx.compose.material3.OutlinedButton(onClick = { provider = "microsoft" }, modifier = Modifier.weight(1f)) { Text("Sign in with Microsoft") }
            }
            Text("Or with a password:", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(email, { email = it }, label = { Text("Email address") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
            OutlinedTextField(password, { password = it }, label = { Text("Password or app password") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), modifier = Modifier.fillMaxWidth())
            OutlinedTextField(name, { name = it }, label = { Text("Your name (shown when you send)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary) }
            providerFor(email)?.let { p ->
                Text(if (p == "microsoft") "Outlook.com doesn't accept passwords from mail apps: use Sign in with Microsoft above."
                    else "For Gmail, Sign in with Google above is easiest (or use an app password here).",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
            }
            TextButton(onClick = { servers = !servers; if (servers) scope.launch { runCatching { detectIfNeeded() }; busy = null } }) {
                Text(if (servers) "Hide server settings" else "Server settings")
            }
            AnimatedVisibility(servers) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(user, { user = it }, label = { Text("Username (if not your email)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Incoming", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        androidx.compose.material3.FilterChip(selected = !pop3, onClick = { usePop3(false) }, label = { Text("IMAP") })
                        androidx.compose.material3.FilterChip(selected = pop3, onClick = { usePop3(true) }, label = { Text("POP3") })
                    }
                    ServerRow(imapHost, { imapHost = it }, imapPort, { p -> imapPort = p; if (!pop3 && OtherAccounts.isPop3Port(p.toIntOrNull() ?: 0)) usePop3(true) }, imapTls) { imapTls = it }
                    if (pop3) Text("POP3 downloads your mail to this phone and leaves it on the server, so your other devices get it too. Folders and read status are kept on this phone.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("Outgoing (SMTP)", style = MaterialTheme.typography.titleSmall)
                    ServerRow(smtpHost, { smtpHost = it }, smtpPort, { smtpPort = it }, smtpTls) { smtpTls = it }
                }
            }
            message?.let { Text(it, color = if (ok) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            // Microsoft 365 with POP3 only: Microsoft's sign-in instead of a password.
            if (pop3 && (OtherAccounts.isMicrosoftHost(imapHost) || message?.contains("Microsoft turned off") == true)) {
                androidx.compose.material3.FilledTonalButton(onClick = { msPop3 = true }, enabled = busy == null && email.contains('@'), modifier = Modifier.fillMaxWidth()) {
                    Text("Sign in with Microsoft (POP3)")
                }
            }
            busy?.let {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Spacer(Modifier.width(10.dp)); Text(it)
                }
            }
            Spacer(Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(enabled = busy == null && email.contains('@') && password.isNotEmpty(), onClick = {
                    run("Testing the connection…") { if (pop3) Gateway.allowLocal(app); Gateway.test(app, body()); ok = true; message = "Connected: Post can read and send from this mailbox." }
                }) { Text("Test connection") }
                Button(enabled = busy == null && email.contains('@') && password.isNotEmpty(), onClick = {
                    run("Adding your mailbox…") { if (pop3) Gateway.allowLocal(app); val id = OtherAccounts.add(app, body()); onAdded(id) }
                }) { Text("Add account") }
            }
            Text("Work mail with POP3 only? Open Server settings and choose POP3.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        }
    }
}

@Composable
private fun ServerRow(host: String, onHost: (String) -> Unit, port: String, onPort: (String) -> Unit, tls: String, onTls: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val tlsLabel = mapOf("tls" to "SSL/TLS", "starttls" to "STARTTLS", "none" to "None")
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        OutlinedTextField(host, onHost, label = { Text("Server") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(port, { onPort(it.filter(Char::isDigit).take(5)) }, label = { Text("Port") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.width(110.dp))
            androidx.compose.foundation.layout.Box {
                OutlinedButton(onClick = { open = true }) { Text(tlsLabel[tls] ?: tls) }
                DropdownMenu(open, { open = false }) {
                    tlsLabel.forEach { (k, v) -> DropdownMenuItem(text = { Text(v) }, onClick = { onTls(k); open = false }) }
                }
            }
        }
    }
}
