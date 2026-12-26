package com.williamsfyi.post.smime

import android.content.Context
import android.security.KeyChain
import java.io.File
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bouncycastle.cert.X509CertificateHolder
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cms.CMSEnvelopedData
import org.bouncycastle.cms.CMSProcessableByteArray
import org.bouncycastle.cms.CMSSignedData
import org.bouncycastle.cms.jcajce.JcaSimpleSignerInfoVerifierBuilder
import org.bouncycastle.cms.jcajce.JceKeyTransEnvelopedRecipient
import org.bouncycastle.cms.jcajce.JceKeyTransRecipientId

/**
 * S/MIME, like Sterna: checks the signature of signed mail, decrypts mail encrypted to your certificate (installed in
 * Android's settings and chosen per account in Post), and remembers the certificates of people who sign, so you can
 * encrypt to them. Decrypted text stays in memory; nothing decrypted is written to disk.
 */
object SMime {
    enum class Trust { VERIFIED, UNTRUSTED, BAD, UNKNOWN }

    /** What a message's S/MIME says: who signed and whether it holds up, and the decrypted content if it was encrypted. */
    data class Result(
        val signed: Boolean,
        val trust: Trust,
        val signer: String?,
        val encrypted: Boolean,
        val decrypted: MimePart?,
        val problem: String?,
    )

    fun isSigned(type: String?) = type?.lowercase()?.let { it.startsWith("application/pkcs7-signature") || it.startsWith("application/x-pkcs7-signature") } == true
    fun isEnveloped(type: String?) = type?.lowercase()?.let { it.startsWith("application/pkcs7-mime") || it.startsWith("application/x-pkcs7-mime") } == true

    // ----- your certificate (per account) -----

    private fun prefs(c: Context) = c.getSharedPreferences("post_smime", Context.MODE_PRIVATE)
    fun alias(c: Context, accountId: Long): String? = prefs(c).getString("alias_$accountId", null)
    fun setAlias(c: Context, accountId: Long, alias: String?) { prefs(c).edit().apply { if (alias == null) remove("alias_$accountId") else putString("alias_$accountId", alias) }.apply() }

    suspend fun myKey(c: Context, accountId: Long): Pair<PrivateKey, Array<X509Certificate>>? = withContext(Dispatchers.IO) {
        val a = alias(c, accountId) ?: return@withContext null
        val key = runCatching { KeyChain.getPrivateKey(c, a) }.getOrNull() ?: return@withContext null
        val chain = runCatching { KeyChain.getCertificateChain(c, a) }.getOrNull() ?: return@withContext null
        key to chain
    }

    // ----- other people's certificates, learned from their signed mail -----

    private fun certDir(c: Context) = File(c.filesDir, "smime-certs").apply { mkdirs() }
    private fun certFile(c: Context, address: String) = File(certDir(c), address.lowercase().replace(Regex("[^a-z0-9@._-]"), "_") + ".cer")

    fun certificateFor(c: Context, address: String): X509Certificate? = runCatching {
        certFile(c, address).inputStream().use { CertificateFactory.getInstance("X.509").generateCertificate(it) as X509Certificate }
    }.getOrNull()?.takeIf { runCatching { it.checkValidity(); true }.getOrDefault(false) }

    private fun remember(c: Context, cert: X509Certificate) {
        for (a in addressesOf(cert)) runCatching { certFile(c, a).writeBytes(cert.encoded) }
    }

    fun addressesOf(cert: X509Certificate): List<String> {
        val out = mutableListOf<String>()
        runCatching { cert.subjectAlternativeNames?.forEach { if (it[0] == 1) out += (it[1] as String).lowercase() } }
        Regex("(?i)E(?:MAILADDRESS)?=([^,]+)").find(cert.subjectX500Principal.name)?.let { out += it.groupValues[1].trim().lowercase() }
        return out.distinct()
    }

    private fun nameOf(cert: X509Certificate): String =
        Regex("CN=([^,]+)").find(cert.subjectX500Principal.name)?.groupValues?.get(1) ?: addressesOf(cert).firstOrNull() ?: "unknown"

    private val systemTrust: X509TrustManager? by lazy {
        runCatching {
            val f = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            f.init(null as KeyStore?)
            f.trustManagers.filterIsInstance<X509TrustManager>().first()
        }.getOrNull()
    }

    // ----- reading -----

    /** Reads a message's S/MIME from its raw bytes (the whole RFC 822 message). */
    suspend fun read(c: Context, accountId: Long, raw: ByteArray, from: String?): Result = withContext(Dispatchers.Default) {
        var part = MimePart(raw)
        var encrypted = false
        var decrypted: MimePart? = null
        if (part.contentType.contains("pkcs7-mime") && part.param("Content-Type", "smime-type")?.lowercase() != "signed-data") {
            encrypted = true
            val inner = runCatching { decrypt(c, accountId, part.decoded()) }
            val bytes = inner.getOrElse {
                return@withContext Result(false, Trust.UNKNOWN, null, true, null, it.message ?: "Couldn't decrypt this message")
            }
            part = MimePart(bytes)
            decrypted = part
        }
        if (part.contentType == "multipart/signed") {
            val parts = part.parts()
            val content = parts.getOrNull(0)?.raw
            val sig = parts.getOrNull(1)
            if (content == null || sig == null) return@withContext Result(true, Trust.BAD, null, encrypted, decrypted ?: parts.getOrNull(0), "The signature is missing")
            val (trust, signer, problem) = verify(c, content, sig.decoded(), from)
            return@withContext Result(true, trust, signer, encrypted, if (encrypted) MimePart(content) else null, problem)
        }
        if (part.contentType.contains("pkcs7-mime") && part.param("Content-Type", "smime-type")?.lowercase() == "signed-data") {
            // Opaque signing: the content is inside the signature.
            val signed = runCatching { CMSSignedData(part.decoded()) }.getOrNull()
                ?: return@withContext Result(true, Trust.BAD, null, encrypted, decrypted, "Couldn't read the signature")
            val content = (signed.signedContent?.content as? ByteArray)
            val (trust, signer, problem) = verifySigned(c, signed, from)
            return@withContext Result(true, trust, signer, encrypted, content?.let { MimePart(it) } ?: decrypted, problem)
        }
        Result(false, Trust.UNKNOWN, null, encrypted, decrypted, null)
    }

    private fun verify(c: Context, content: ByteArray, signature: ByteArray, from: String?): Triple<Trust, String?, String?> {
        val signed = runCatching { CMSSignedData(CMSProcessableByteArray(content), signature) }.getOrNull()
            ?: return Triple(Trust.BAD, null, "Couldn't read the signature")
        return verifySigned(c, signed, from)
    }

    private fun verifySigned(c: Context, signed: CMSSignedData, from: String?): Triple<Trust, String?, String?> {
        val certs = signed.certificates
        val converter = JcaX509CertificateConverter()
        for (signer in signed.signerInfos.signers) {
            @Suppress("UNCHECKED_CAST")
            val holder = certs.getMatches(signer.sid as org.bouncycastle.util.Selector<X509CertificateHolder>).firstOrNull() ?: continue
            val cert = converter.getCertificate(holder)
            val ok = runCatching { signer.verify(JcaSimpleSignerInfoVerifierBuilder().build(cert)) }.getOrDefault(false)
            if (!ok) return Triple(Trust.BAD, nameOf(cert), "The message was changed after it was signed")
            val chain = (listOf(cert) + certs.getMatches(null).filterIsInstance<X509CertificateHolder>().map { converter.getCertificate(it) }.filter { it != cert }).toTypedArray()
            val trusted = runCatching { systemTrust!!.checkClientTrusted(chain, cert.publicKey.algorithm); cert.checkValidity(); true }.getOrDefault(false)
            val matches = from == null || addressesOf(cert).contains(from.lowercase())
            if (trusted && matches) remember(c, cert)
            return when {
                !matches -> Triple(Trust.UNTRUSTED, nameOf(cert), "Signed with a certificate for another address")
                trusted -> Triple(Trust.VERIFIED, nameOf(cert), null)
                else -> { remember(c, cert); Triple(Trust.UNTRUSTED, nameOf(cert), "The certificate isn't from an authority this phone trusts") }
            }
        }
        return Triple(Trust.BAD, null, "No signer could be checked")
    }

    private suspend fun decrypt(c: Context, accountId: Long, der: ByteArray): ByteArray {
        val (key, chain) = myKey(c, accountId) ?: throw IllegalStateException("Encrypted with S/MIME. Choose your certificate in Settings → S/MIME to read it.")
        val env = CMSEnvelopedData(der)
        val rid = JceKeyTransRecipientId(chain[0])
        val recipient = env.recipientInfos.get(rid) ?: env.recipientInfos.recipients.firstOrNull()
            ?: throw IllegalStateException("This message wasn't encrypted to your certificate")
        return recipient.getContent(JceKeyTransEnvelopedRecipient(key))
    }

    /** For tests and debugging: a certificate from PEM. */
    fun pem(text: String): X509Certificate = CertificateFactory.getInstance("X.509").generateCertificate(
        Base64.getMimeDecoder().decode(text.substringAfter("-----BEGIN CERTIFICATE-----").substringBefore("-----END CERTIFICATE-----")).inputStream(),
    ) as X509Certificate
}
