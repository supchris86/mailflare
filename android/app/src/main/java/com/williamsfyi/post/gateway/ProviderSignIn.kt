package com.williamsfyi.post.gateway

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Which provider sign-in fits an address: Microsoft for Outlook.com and friends (no passwords there), Google for Gmail. */
fun providerFor(email: String): String? {
    val d = email.substringAfterLast('@', "").lowercase().trim()
    return when (d) {
        "outlook.com", "hotmail.com", "live.com", "msn.com" -> "microsoft"
        "gmail.com", "googlemail.com" -> "google"
        else -> null
    }
}

private val NAME = mapOf("google" to "Google", "microsoft" to "Microsoft")

/**
 * Sign in with Google or Microsoft. The first time, Post needs a sign-in app registered with that provider (its
 * client ID and secret, entered once); then Post opens the provider's page in the browser, and the account appears
 * when it sends you back.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProviderSignInSheet(provider: String, email: String, onAdded: (Long) -> Unit, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val app = ctx.applicationContext as Application
    val scope = rememberCoroutineScope()
    val name = NAME[provider] ?: provider
    var appInfo by remember { mutableStateOf<JSONObject?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var clientId by remember { mutableStateOf("") }
    var secret by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var waiting by remember { mutableStateOf(false) }
    var before by remember { mutableIntStateOf(-1) }
    var check by remember { mutableIntStateOf(0) }

    LaunchedEffect(provider) {
        runCatching { Gateway.oauthApp(app, provider) }.onSuccess { appInfo = it; loaded = true }.onFailure { problem = it.message; loaded = true }
    }
    // Back from the browser: look for the new mailbox (and keep looking for a little while, as it can take a moment).
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (waiting) check++ }
    LaunchedEffect(waiting, check) {
        if (!waiting) return@LaunchedEffect
        repeat(20) {
            val list = runCatching { Gateway.mailboxes(app) }.getOrNull()
            if (list != null && before >= 0 && list.size > before) {
                val newest = list.maxByOrNull { it.optString("createdAt") }?.optString("id")
                runCatching { OtherAccounts.linkAccounts(app, newest) }.onSuccess { onAdded(it); return@LaunchedEffect }.onFailure { problem = it.message }
                return@LaunchedEffect
            }
            delay(3000)
        }
    }
    val configured = appInfo?.optBoolean("configured") == true
    val redirect = appInfo?.optString("redirectUri")?.ifBlank { null } ?: "${Gateway.BASE}/oauth/$provider/callback"

    ModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() }) {
        Column(Modifier.navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Sign in with $name", style = MaterialTheme.typography.titleLarge)
            when {
                !loaded -> CircularProgressIndicator(Modifier.size(28.dp))
                waiting -> {
                    Text("Finish signing in in your browser, then tap Back to Post. The account appears here when $name sends you back.", style = MaterialTheme.typography.bodyMedium)
                    Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Spacer(Modifier.width(10.dp)); Text("Waiting for $name…") }
                }
                !configured -> {
                    Text("One-time setup: Post needs its own sign-in app registered with $name. This keeps your mail between your phone and $name, with no server of ours in between.",
                        style = MaterialTheme.typography.bodyMedium)
                    Text(if (provider == "google")
                        "In Google Cloud Console: create a project, enable the Gmail API, set up the OAuth consent screen (External, scope https://mail.google.com/, then Publish), and create an OAuth client of type Web application with this redirect URI:"
                    else "In Microsoft Entra (entra.microsoft.com → App registrations → New registration): accounts in any organization and personal Microsoft accounts, platform Web, this redirect URI; then add a client secret and the delegated permissions openid, email, profile, offline_access, IMAP.AccessAsUser.All and SMTP.Send:",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = MaterialTheme.shapes.medium) {
                        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            SelectionContainer(Modifier.weight(1f)) { Text(redirect, style = MaterialTheme.typography.bodySmall) }
                            IconButton(onClick = {
                                val cm = ctx.getSystemService(android.content.ClipboardManager::class.java)
                                cm?.setPrimaryClip(android.content.ClipData.newPlainText("Redirect URI", redirect))
                            }) { Icon(Icons.Outlined.ContentCopy, "Copy") }
                        }
                    }
                    OutlinedTextField(clientId, { clientId = it }, label = { Text(if (provider == "google") "Client ID" else "Application (client) ID") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(secret, { secret = it }, label = { Text(if (provider == "google") "Client secret" else "Client secret value") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                }
                else -> Text("Post opens $name's sign-in page in your browser. Afterwards, tap Back to Post.", style = MaterialTheme.typography.bodyMedium)
            }
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(enabled = !busy, onClick = onDismiss) { Text(if (waiting) "Close" else "Cancel") }
                Spacer(Modifier.width(8.dp))
                if (loaded && !waiting) {
                    if (!configured) Button(enabled = !busy && clientId.isNotBlank() && secret.isNotBlank(), onClick = {
                        busy = true; problem = null
                        scope.launch {
                            runCatching { Gateway.setOAuthApp(app, provider, clientId.trim(), secret.trim()); Gateway.oauthApp(app, provider) }
                                .onSuccess { appInfo = it ?: JSONObject().put("configured", true); secret = "" }.onFailure { problem = it.message }
                            busy = false
                        }
                    }) { Text("Save") }
                    else Button(enabled = !busy, onClick = {
                        busy = true; problem = null
                        scope.launch {
                            runCatching {
                                before = Gateway.mailboxes(app).size
                                val url = Gateway.oauthStart(app, provider, email)
                                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                            }.onSuccess { waiting = true }.onFailure { problem = it.message }
                            busy = false
                        }
                    }) { Text("Continue to $name") }
                }
            }
        }
    }
}

/** "Back to Post" on the gateway's finish page (postgateway://): brings Post's own window back, then goes away. */
class GatewayReturnActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
        }
        finish()
    }
}
