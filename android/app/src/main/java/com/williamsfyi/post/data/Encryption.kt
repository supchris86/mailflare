package com.williamsfyi.post.data

import android.app.Application
import androidx.annotation.VisibleForTesting
import rs.ltt.android.repository.MuaAccess
import rs.ltt.autocrypt.client.SetupCode
import rs.ltt.autocrypt.jmap.AutocryptPlugin
import rs.ltt.autocrypt.jmap.SetupMessage
import rs.ltt.jmap.common.entity.capability.MailAccountCapability
import rs.ltt.jmap.mua.Mua

/**
 * End-to-end encryption (Autocrypt, OpenPGP) for one account: whether its server can carry it,
 * and the key backup that moves the secret key between devices.
 */
class Encryption(private val app: Application, private val accountId: Long) {

    companion object {
        private val support = java.util.concurrent.ConcurrentHashMap<Long, Support>()

        /** Tests: act as if the account's server could, or could not, carry encrypted mail. */
        @VisibleForTesting
        fun setSupportForTest(accountId: Long, value: Support?) {
            if (value == null) support.remove(accountId) else support[accountId] = value
        }

        /** "123456789012…" as "1234-5678-9012-…", the way Autocrypt clients show the setup code. */
        fun formatSetupCode(code: String): String = code.chunked(4).joinToString("-")

        /** What a person typed (with dashes, spaces or line breaks) as the 36 digits, or null. */
        fun parseSetupCode(typed: String): String? = typed.filter(Char::isDigit).takeIf(SetupCode::isValid)
    }

    enum class Support {
        /** The server keeps headers and message structure, so Autocrypt works end to end. */
        SUPPORTED,

        /**
         * Mailflare (up to 0.6.0) rebuilds outgoing mail from its parts and does not hand incoming
         * Autocrypt headers or encrypted structure to apps, so encryption can't work there yet.
         */
        MAILFLARE,
    }

    private suspend fun mua(): Mua = MuaAccess(app, accountId).mua.await()

    private fun plugin(m: Mua): AutocryptPlugin = m.getPlugin(AutocryptPlugin::class.java)

    suspend fun support(): Support {
        support[accountId]?.let { return it }
        val mailflare = AppPrefs.get(app).mailflareOrigin(accountId) != null || runCatching {
            val m = mua()
            val mail = m.jmapClient.session.await().getAccountCapability(m.accountId, MailAccountCapability::class.java)
            // Mailflare's session: one mailbox per email and no top-level folders of your own.
            mail != null && mail.maxMailboxesPerEmail == 1L && !mail.mayCreateTopLevelMailbox()
        }.getOrDefault(false)
        return (if (mailflare) Support.MAILFLARE else Support.SUPPORTED).also { support[accountId] = it }
    }

    /**
     * Saves an Autocrypt Setup Message (the secret key, encrypted with a new setup code) to the
     * mailbox and returns the code. Another device finds the message and asks for the code.
     */
    suspend fun backUp(): String {
        val code = SetupMessage.generateSetupCode()
        val m = mua()
        plugin(m).storeSetupMessage(code).await()
        runCatching { m.refresh().await() }
        return code
    }

    /** The newest Autocrypt Setup Message in the mailbox, if there is one. */
    suspend fun findBackup(): String? {
        val m = mua()
        val found = plugin(m).discoverSetupMessage().await()
        return if (found.isPresent) found.get() else null
    }

    /** Replaces this device's key with the one in [setupMessage]; fails if the code is wrong. */
    suspend fun restore(setupMessage: String, code: String) {
        val m = mua()
        plugin(m).autocryptClient.importSecretKey(setupMessage, code).await()
    }
}
