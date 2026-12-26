package com.williamsfyi.post.signin

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import rs.ltt.android.R

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SignInScreen(onSignedIn: (Long) -> Unit, onCancel: (() -> Unit)? = null, onOtherEmail: (() -> Unit)? = null, vm: SignInViewModel = viewModel()) {
    LaunchedEffect(vm.signedInAccountId) { vm.signedInAccountId?.let(onSignedIn) }
    BackHandler(enabled = vm.step != SignInStep.ACCOUNT || onCancel != null) {
        if (!vm.back()) onCancel?.invoke()
    }
    Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier.widthIn(max = 480.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(Modifier.height(32.dp))
                Surface(
                    shape = MaterialShapes.Cookie9Sided.toShape(),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.size(96.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(painterResource(R.drawable.ic_mf_logo), null, Modifier.size(52.dp), tint = MaterialTheme.colorScheme.onPrimaryContainer)
                    }
                }
                Spacer(Modifier.height(24.dp))
                AnimatedContent(vm.step, label = "step") { step ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        when (step) {
                            SignInStep.ACCOUNT -> AccountStep(vm, onOtherEmail)
                            SignInStep.CODE -> CodeStep(vm)
                            SignInStep.TOKEN -> TokenStep(vm)
                        }
                    }
                }
                AnimatedVisibility(vm.error != null) {
                    Text(
                        vm.error.orEmpty(), color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = 16.dp).semantics { contentDescription = "Error: ${vm.error}" },
                    )
                }
                Spacer(Modifier.height(24.dp))
                if (vm.busy) {
                    LoadingIndicator(Modifier.size(56.dp))
                    vm.status?.let { Text(it, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 8.dp)) }
                } else {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)) {
                        if (vm.step != SignInStep.ACCOUNT) TextButton(onClick = { vm.back() }) { Text("Back") }
                        else if (onCancel != null) TextButton(onClick = onCancel) { Text("Cancel") }
                        Button(
                            onClick = vm::submit,
                            contentPadding = ButtonDefaults.MediumContentPadding,
                            modifier = Modifier.height(ButtonDefaults.MediumContainerHeight),
                        ) { Text(if (vm.step == SignInStep.CODE) "Verify" else "Sign in", style = ButtonDefaults.textStyleFor(ButtonDefaults.MediumContainerHeight)) }
                    }
                }
                Spacer(Modifier.height(32.dp))
                Text(
                    "Works with Mailflare and any JMAP mail server, like Fastmail or Stalwart. Your password goes only to your mail server.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                val uri = androidx.compose.ui.platform.LocalUriHandler.current
                TextButton(onClick = { uri.openUri(com.williamsfyi.post.settings.PRIVACY_POLICY_URL) }) { Text("Privacy policy") }
            }
        }
    }
}

@Composable
private fun Heading(title: String, body: String) {
    Text(title, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
    Spacer(Modifier.height(8.dp))
    Text(body, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    Spacer(Modifier.height(24.dp))
}

@Composable
private fun AccountStep(vm: SignInViewModel, onOtherEmail: (() -> Unit)? = null) {
    var reveal by remember { mutableStateOf(false) }
    Heading("Sign in", "Use your email address and password.")
    OutlinedTextField(
        vm.email, { vm.email = it }, label = { Text("Email") }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(16.dp))
    // Sign in with Mailflare: approve in the browser; if the Post web app is signed in there, it's one tap.
    androidx.compose.material3.FilledTonalButton(
        onClick = { vm.signInWithMailflare() }, enabled = !vm.busy, modifier = Modifier.fillMaxWidth().height(52.dp),
    ) { Text("Sign in with Mailflare") }
    Text(
        "Opens Mailflare in your browser. Already signed in there? Just tap Continue.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 10.dp),
    )
    Text(
        "or use your password", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(8.dp))
    OutlinedTextField(
        vm.password, { vm.password = it }, label = { Text("Password") }, singleLine = true,
        visualTransformation = if (reveal) VisualTransformation.None else PasswordVisualTransformation(),
        trailingIcon = {
            IconButton(onClick = { reveal = !reveal }) {
                Icon(if (reveal) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility, if (reveal) "Hide password" else "Show password")
            }
        },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = if (vm.showServer) ImeAction.Next else ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { vm.submit() }),
        modifier = Modifier.fillMaxWidth(),
    )
    AnimatedVisibility(vm.showServer) {
        OutlinedTextField(
            vm.server, { vm.server = it }, label = { Text("Server (optional)") }, singleLine = true,
            placeholder = { Text("mail.example.com") },
            leadingIcon = { Icon(Icons.Outlined.Dns, null) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { vm.submit() }),
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
        )
    }
    if (!vm.showServer) {
        Box(Modifier.fillMaxWidth().padding(top = 4.dp)) {
            TextButton(onClick = { vm.showServer = true }) { Text("Use a different server") }
            if (com.williamsfyi.post.gateway.Gateway.available && onOtherEmail != null) TextButton(onClick = onOtherEmail) { Text("Gmail, Outlook or other email") }
        }
    }
}

@Composable
private fun CodeStep(vm: SignInViewModel) {
    Heading("2-step verification", "Enter the 6-digit code from your authenticator app, or a recovery code.")
    OutlinedTextField(
        vm.code, { vm.code = it.take(32) }, label = { Text("Code") }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { vm.submit() }),
        textStyle = MaterialTheme.typography.headlineSmall,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun TokenStep(vm: SignInViewModel) {
    Heading("API token needed", "This server signs apps in with a token. Create one for JMAP in your provider's settings and paste it here.")
    OutlinedTextField(
        vm.token, { vm.token = it }, label = { Text("API token") }, singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { vm.submit() }),
        modifier = Modifier.fillMaxWidth(),
    )
}

