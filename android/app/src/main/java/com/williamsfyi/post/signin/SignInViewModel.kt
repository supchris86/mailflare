package com.williamsfyi.post.signin

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.williamsfyi.post.data.AppPrefs
import com.williamsfyi.post.data.await
import kotlinx.coroutines.launch
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.LttrsApplication
import rs.ltt.android.repository.MainRepository
import rs.ltt.android.util.SameServerAuthentication
import rs.ltt.jmap.client.JmapClient
import rs.ltt.jmap.client.api.EndpointNotFoundException
import rs.ltt.jmap.client.api.UnauthorizedException
import rs.ltt.jmap.client.http.BasicAuthHttpAuthentication
import rs.ltt.jmap.client.http.BearerAuthHttpAuthentication
import rs.ltt.jmap.client.http.HttpAuthentication
import rs.ltt.jmap.client.session.Session
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import java.net.UnknownHostException

enum class SignInStep { ACCOUNT, CODE, TOKEN }

/**
 * Signs in to Mailflare (device sign-in with 2-factor) or any other JMAP server (Basic, or a Bearer
 * API token for servers like Fastmail). The account is then stored through Ltt.rs's MainRepository.
 */
class SignInViewModel(application: Application) : AndroidViewModel(application) {

    var step by mutableStateOf(SignInStep.ACCOUNT); private set
    var email by mutableStateOf("")
    var password by mutableStateOf("")
    var server by mutableStateOf("")
    var code by mutableStateOf("")
    var token by mutableStateOf("")
    var showServer by mutableStateOf(false)
    var busy by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var status by mutableStateOf<String?>(null); private set
    var signedInAccountId by mutableStateOf<Long?>(null); private set

    private var mailflareOrigin: HttpUrl? = null
    private var challenge: String? = null
    private var tokenOrigin: HttpUrl? = null

    private val mainRepository = MainRepository(application)

    init {
        // "Sign in with Mailflare": the browser's answer arrives through MainActivity.
        viewModelScope.launch {
            MailflareSso.incoming.collect { uri ->
                if (uri == null) return@collect
                MailflareSso.incoming.value = null
                busy = true; error = null; status = "Finishing sign-in…"
                try { handle(MailflareSso.finish(getApplication(), uri)) } finally { busy = false; status = null }
            }
        }
    }

    /** Opens Mailflare's approval page in the browser (one Continue when already signed in there). */
    fun signInWithMailflare() {
        if (busy) return
        error = null
        val address = email.trim()
        val typed = server.trim()
        val explicit = if (typed.isNotEmpty()) MailflareAuth.origin(typed) ?: run {
            error = "Enter the server as an https address, like mail.example.com."; return
        } else null
        if (explicit == null && !address.matches(Regex("[^@\\s]+@[^@\\s]+\\.[^@\\s]+"))) {
            error = "Enter your email address (or the server) first."; return
        }
        busy = true
        viewModelScope.launch {
            try {
                status = "Finding your Mailflare…"
                val origin = (explicit?.let { listOf(it) } ?: MailflareAuth.guesses(address)).firstOrNull { MailflareAuth.isMailflare(it) }
                if (origin == null) { error = "Couldn't find a Mailflare server for that address. Enter the server."; showServer = true; return@launch }
                MailflareSso.begin(getApplication(), origin)
            } finally {
                busy = false; status = null
            }
        }
    }

    fun back(): Boolean {
        if (step == SignInStep.ACCOUNT) return false
        step = SignInStep.ACCOUNT; code = ""; token = ""; error = null
        return true
    }

    fun submit() {
        if (busy) return
        error = null
        when (step) {
            SignInStep.ACCOUNT -> signIn()
            SignInStep.CODE -> verifyCode()
            SignInStep.TOKEN -> useToken()
        }
    }

    private fun signIn() {
        val address = email.trim()
        if (!address.matches(Regex("[^@\\s]+@[^@\\s]+\\.[^@\\s]+"))) { error = "Enter your full email address."; return }
        if (password.isEmpty()) { error = "Enter your password."; return }
        val typed = server.trim()
        val explicit = if (typed.isNotEmpty()) MailflareAuth.origin(typed) ?: run {
            error = "Enter the server as an https address, like mail.example.com."; return
        } else null
        busy = true
        viewModelScope.launch {
            try {
                status = "Finding your server…"
                val candidates = explicit?.let { listOf(it) } ?: MailflareAuth.guesses(address)
                val mailflare = candidates.firstOrNull { MailflareAuth.isMailflare(it) }
                if (mailflare != null) {
                    mailflareOrigin = mailflare
                    status = "Signing in to ${mailflare.host}…"
                    handle(MailflareAuth.signIn(mailflare, address, password))
                } else {
                    status = "Connecting…"
                    genericSignIn(address, explicit)
                }
            } finally {
                busy = false; status = null
            }
        }
    }

    private suspend fun handle(result: MailflareAuth.Result) {
        when (result) {
            is MailflareAuth.Result.NeedsCode -> { challenge = result.challengeToken; code = ""; step = SignInStep.CODE }
            is MailflareAuth.Result.Failed -> error = result.message
            is MailflareAuth.Result.SignedIn -> {
                password = ""
                val sessionUrl = result.origin.resolve("/jmap/session")!!
                val who = result.email.ifBlank { email.trim().lowercase() }
                store(HttpAuthentication.Scheme.BEARER, who, result.key, sessionUrl) { id ->
                    AppPrefs.get(getApplication()).setMailflare(id, result.origin.toString(), result.keyId)
                }
            }
        }
    }

    private fun verifyCode() {
        val origin = mailflareOrigin ?: return
        val c = challenge ?: return
        if (code.filterNot { it.isWhitespace() }.length < 6) { error = "Enter the 6-digit code from your authenticator app."; return }
        busy = true
        viewModelScope.launch {
            try {
                status = "Checking the code…"
                val result = MailflareAuth.verifyCode(origin, c, code)
                if (result is MailflareAuth.Result.Failed && result.message.contains("expired", true) && password.isNotEmpty()) {
                    // The challenge was lost: ask for a fresh one and try the same code once more.
                    val again = MailflareAuth.signIn(origin, email.trim(), password)
                    if (again is MailflareAuth.Result.NeedsCode) {
                        challenge = again.challengeToken
                        handle(MailflareAuth.verifyCode(origin, again.challengeToken, code))
                        return@launch
                    }
                    handle(again); return@launch
                }
                handle(result)
            } finally {
                busy = false; status = null
            }
        }
    }

    private suspend fun genericSignIn(address: String, explicit: HttpUrl?) {
        val sessionResource = explicit?.resolve("/.well-known/jmap")
        val auth = BasicAuthHttpAuthentication(address, password)
        try {
            val session = fetchSession(auth, sessionResource)
            storeSession(HttpAuthentication.Scheme.BASIC, address, password, sessionResource, session)
        } catch (e: UnauthorizedException) {
            val schemes = e.authenticationSchemes
            if (schemes.contains(HttpAuthentication.Scheme.BEARER) && !schemes.contains(HttpAuthentication.Scheme.BASIC)) {
                tokenOrigin = explicit; step = SignInStep.TOKEN
            } else error = "Wrong email or password."
        } catch (e: UnknownHostException) {
            showServer = true
            error = "Couldn't find a mail server for ${address.substringAfter('@')}. Enter your server's address."
        } catch (e: EndpointNotFoundException) {
            showServer = true
            error = "That server doesn't offer JMAP at the usual address. Enter its address (ask your provider)."
        } catch (e: Exception) {
            showServer = true
            error = "Couldn't connect: ${e.message ?: e.javaClass.simpleName}"
        }
    }

    private fun useToken() {
        val t = token.trim()
        if (t.isEmpty()) { error = "Paste the API token from your provider's settings."; return }
        busy = true
        viewModelScope.launch {
            try {
                val resource = tokenOrigin?.resolve("/.well-known/jmap")
                val session = fetchSession(BearerAuthHttpAuthentication(email.trim(), t), resource)
                storeSession(HttpAuthentication.Scheme.BEARER, email.trim(), t, resource, session)
            } catch (e: UnauthorizedException) {
                error = "That token wasn't accepted."
            } catch (e: Exception) {
                error = "Couldn't connect: ${e.message ?: e.javaClass.simpleName}"
            } finally { busy = false }
        }
    }

    private suspend fun fetchSession(auth: HttpAuthentication, resource: HttpUrl?): Session {
        val wrapped = if (resource != null) SameServerAuthentication(auth, resource) else auth
        val client = if (resource != null) JmapClient(wrapped, resource) else JmapClient(wrapped)
        return client.session.await()
    }

    private suspend fun store(
        scheme: HttpAuthentication.Scheme, user: String, secret: String, resource: HttpUrl,
        after: suspend (Long) -> Unit = {},
    ) {
        try {
            status = "Loading your mailbox…"
            val auth = if (scheme == HttpAuthentication.Scheme.BEARER) BearerAuthHttpAuthentication(user, secret)
            else BasicAuthHttpAuthentication(user, secret)
            val session = fetchSession(auth, resource)
            storeSession(scheme, user, secret, resource, session, after)
        } catch (e: Exception) {
            error = "Signed in, but couldn't open the mailbox: ${e.message ?: e.javaClass.simpleName}"
        }
    }

    private suspend fun storeSession(
        scheme: HttpAuthentication.Scheme, user: String, secret: String, resource: HttpUrl?, session: Session,
        after: suspend (Long) -> Unit = {},
    ) {
        val accounts = session.getAccounts(MailAccountCapability::class.java)
        if (accounts.isEmpty()) { error = "This server has no mailbox for $user."; return }
        val primary = session.getPrimaryAccount(MailAccountCapability::class.java) ?: accounts.keys.first()
        // Signing in again to an account that's already here replaces it (a new password or device key).
        val existing = AppDatabase.getInstance(getApplication()).accountDao().accounts.await()
            .filter { it.credentials.username.equals(user, ignoreCase = true) && it.accountId in accounts.keys }
        for (old in existing) {
            AppPrefs.get(getApplication()).mailflareOrigin(old.id)?.toHttpUrlOrNull()?.let { o -> MailflareAuth.revoke(o, old.credentials.password) }
            runCatching { mainRepository.removeAccountAsync(old.id).await() }
            AppPrefs.get(getApplication()).forgetAccount(old.id)
        }
        val op = mainRepository.insertAccountDiscoverSetupMessage(scheme, user, secret, resource, primary, accounts).await()
        after(op.id)
        LttrsApplication.get(getApplication()).invalidateMostRecentlySelectedAccountId()
        mainRepository.setSelectedAccount(op.id)
        password = ""; token = ""; code = ""
        signedInAccountId = op.id
    }
}
