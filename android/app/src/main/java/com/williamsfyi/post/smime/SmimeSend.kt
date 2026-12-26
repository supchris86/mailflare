package com.williamsfyi.post.smime

import android.app.Application
import com.google.common.net.MediaType
import com.williamsfyi.post.data.await
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bouncycastle.asn1.ASN1EncodableVector
import org.bouncycastle.asn1.cms.AttributeTable
import org.bouncycastle.asn1.smime.SMIMECapabilitiesAttribute
import org.bouncycastle.asn1.smime.SMIMECapability
import org.bouncycastle.asn1.smime.SMIMECapabilityVector
import org.bouncycastle.cert.jcajce.JcaCertStore
import org.bouncycastle.cms.CMSAlgorithm
import org.bouncycastle.cms.CMSEnvelopedDataGenerator
import org.bouncycastle.cms.CMSProcessableByteArray
import org.bouncycastle.cms.CMSSignedDataGenerator
import org.bouncycastle.cms.DefaultSignedAttributeTableGenerator
import org.bouncycastle.cms.jcajce.JcaSignerInfoGeneratorBuilder
import org.bouncycastle.cms.jcajce.JceCMSContentEncryptorBuilder
import org.bouncycastle.cms.jcajce.JceKeyTransRecipientInfoGenerator
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import org.bouncycastle.operator.jcajce.JcaDigestCalculatorProviderBuilder
import rs.ltt.android.database.LttrsDatabase
import rs.ltt.android.repository.MuaAccess
import rs.ltt.jmap.client.blob.Uploadable
import rs.ltt.jmap.common.entity.EmailImport
import rs.ltt.jmap.common.entity.IdentifiableIdentity
import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.common.method.call.email.ImportEmailMethodCall
import rs.ltt.jmap.common.method.response.email.ImportEmailMethodResponse

/**
 * Sending S/MIME mail, like Sterna: the message is put together on the phone, signed with your certificate (and
 * encrypted to each recipient's certificate, learned from mail they signed), then uploaded whole and sent as it is.
 * It needs a server that sends messages unchanged; Mailflare rebuilds outgoing mail, so it can't carry S/MIME.
 */
object SmimeSend {
    enum class Mode { SIGN, SIGN_AND_ENCRYPT }

    data class Part(val name: String, val type: String, val bytes: ByteArray)

    class MissingCertificates(val addresses: List<String>) : Exception("No certificate yet for " + addresses.joinToString(", ") + ". They need to send you a signed message first.")

    /** The finished message (RFC 822): headers, then the signed (and encrypted) body. */
    fun build(
        from: String, fromName: String?, to: List<String>, cc: List<String>, subject: String, text: String, attachments: List<Part>,
        key: PrivateKey, chain: Array<X509Certificate>, mode: Mode, recipientCerts: List<X509Certificate>,
    ): ByteArray {
        // 1. The content: text, and any attachments.
        val content = if (attachments.isEmpty()) textPart(text) else {
            val b = "post-" + UUID.randomUUID()
            val out = StringBuilder("Content-Type: multipart/mixed; boundary=\"$b\"\r\n\r\n")
            out.append("--$b\r\n").append(String(textPart(text), Charsets.ISO_8859_1)).append("\r\n")
            for (a in attachments) {
                out.append("--$b\r\nContent-Type: ${a.type}; name=\"${a.name.replace("\"", "")}\"\r\nContent-Disposition: attachment; filename=\"${a.name.replace("\"", "")}\"\r\nContent-Transfer-Encoding: base64\r\n\r\n")
                out.append(base64Lines(a.bytes)).append("\r\n")
            }
            out.append("--$b--\r\n")
            out.toString().toByteArray(Charsets.ISO_8859_1)
        }
        // 2. Signed (detached, multipart/signed), with our certificates and what we can decrypt.
        val signedBoundary = "post-signed-" + UUID.randomUUID()
        val caps = SMIMECapabilityVector().apply {
            addCapability(CMSAlgorithm.AES256_CBC); addCapability(CMSAlgorithm.AES128_CBC)
        }
        val attrs = ASN1EncodableVector().apply { add(SMIMECapabilitiesAttribute(caps)) }
        val gen = CMSSignedDataGenerator()
        val algorithm = if (key.algorithm.equals("EC", true)) "SHA256withECDSA" else "SHA256withRSA"
        gen.addSignerInfoGenerator(
            JcaSignerInfoGeneratorBuilder(JcaDigestCalculatorProviderBuilder().build())
                .setSignedAttributeGenerator(DefaultSignedAttributeTableGenerator(AttributeTable(attrs)))
                .build(JcaContentSignerBuilder(algorithm).build(key), chain[0]),
        )
        gen.addCertificates(JcaCertStore(chain.toList()))
        val signature = gen.generate(CMSProcessableByteArray(content), false).encoded
        val signed = ("Content-Type: multipart/signed; protocol=\"application/pkcs7-signature\"; micalg=sha-256; boundary=\"$signedBoundary\"\r\n\r\n" +
            "This is an S/MIME signed message.\r\n--$signedBoundary\r\n").toByteArray(Charsets.ISO_8859_1) + content +
            ("\r\n--$signedBoundary\r\nContent-Type: application/pkcs7-signature; name=\"smime.p7s\"\r\nContent-Transfer-Encoding: base64\r\n" +
                "Content-Disposition: attachment; filename=\"smime.p7s\"\r\n\r\n" + base64Lines(signature) + "\r\n--$signedBoundary--\r\n").toByteArray(Charsets.ISO_8859_1)
        // 3. Encrypted to every recipient and to you (so you can read it in Sent).
        val body = if (mode == Mode.SIGN) signed else {
            val env = CMSEnvelopedDataGenerator()
            (recipientCerts + chain[0]).distinct().forEach { env.addRecipientInfoGenerator(JceKeyTransRecipientInfoGenerator(it)) }
            val der = env.generate(CMSProcessableByteArray(signed), JceCMSContentEncryptorBuilder(CMSAlgorithm.AES256_CBC).build()).encoded
            ("Content-Type: application/pkcs7-mime; smime-type=enveloped-data; name=\"smime.p7m\"\r\nContent-Transfer-Encoding: base64\r\n" +
                "Content-Disposition: attachment; filename=\"smime.p7m\"\r\n\r\n" + base64Lines(der) + "\r\n").toByteArray(Charsets.ISO_8859_1)
        }
        val domain = from.substringAfter('@', "post.local")
        val headers = StringBuilder()
        headers.append("From: ").append(address(fromName, from)).append("\r\n")
        headers.append("To: ").append(to.joinToString(", ")).append("\r\n")
        if (cc.isNotEmpty()) headers.append("Cc: ").append(cc.joinToString(", ")).append("\r\n")
        headers.append("Subject: ").append(encodeWord(subject)).append("\r\n")
        headers.append("Date: ").append(ZonedDateTime.now().format(DateTimeFormatter.RFC_1123_DATE_TIME)).append("\r\n")
        headers.append("Message-ID: <").append(UUID.randomUUID()).append("@").append(domain).append(">\r\n")
        headers.append("MIME-Version: 1.0\r\n")
        return headers.toString().toByteArray(Charsets.UTF_8) + body
    }

    /** Uploads the finished message, puts it in Drafts and sends it as it is. */
    suspend fun send(app: Application, accountId: Long, identity: IdentifiableIdentity, raw: ByteArray) = withContext(Dispatchers.IO) {
        val mua = MuaAccess(app, accountId).mua.await()
        val upload = mua.upload(object : Uploadable {
            override fun getInputStream() = ByteArrayInputStream(raw)
            override fun getMediaType(): MediaType = MediaType.create("message", "rfc822")
            override fun getContentLength() = raw.size.toLong()
        }, null).await()
        val drafts = LttrsDatabase.getInstance(app, accountId).mailboxDao().getMailboxOverviewItem(Role.DRAFTS)?.id
            ?: error("This account has no Drafts folder")
        val call = ImportEmailMethodCall.builder().accountId(mua.accountId)
            .email("m", EmailImport.builder().blobId(upload.blobId).mailboxIds(mapOf(drafts to true)).keywords(mapOf("\$draft" to true, "\$seen" to true)).build())
            .build()
        val res = mua.jmapClient.call(call).await().getMain(ImportEmailMethodResponse::class.java)
        val emailId = res.created?.get("m")?.id ?: error(res.notCreated?.get("m")?.description ?: "The server didn't take the message")
        if (mua.submit(emailId, identity).await() != true) error("The server didn't send the message")
    }

    private fun textPart(text: String): ByteArray {
        val qp = quotedPrintable(text.replace("\r\n", "\n").replace("\n", "\r\n"))
        return "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n$qp\r\n".toByteArray(Charsets.ISO_8859_1)
    }

    private fun base64Lines(b: ByteArray) = Base64.getMimeEncoder(76, "\r\n".toByteArray()).encodeToString(b)

    private fun address(name: String?, email: String) = if (name.isNullOrBlank()) email else "${encodeWord(name)} <$email>"

    private fun encodeWord(s: String) = if (s.all { it.code in 32..126 }) s else "=?UTF-8?B?" + Base64.getEncoder().encodeToString(s.toByteArray()) + "?="

    /** Quoted-printable, safe for signing: lines under 76, trailing spaces and "From " protected. */
    fun quotedPrintable(text: String): String {
        val out = StringBuilder()
        for ((n, line) in text.split("\r\n").withIndex()) {
            if (n > 0) out.append("\r\n")
            val bytes = line.toByteArray(Charsets.UTF_8)
            var col = 0
            bytes.forEachIndexed { i, byte ->
                val b = byte.toInt() and 0xFF
                val last = i == bytes.size - 1
                val enc = when {
                    b == '='.code || b < 32 || b > 126 -> "=%02X".format(b)
                    (b == ' '.code || b == '\t'.code) && last -> "=%02X".format(b)
                    col == 0 && line.startsWith("From ") && i == 0 -> "=46"
                    col == 0 && b == '.'.code -> "=2E"
                    else -> b.toChar().toString()
                }
                if (col + enc.length > 75) { out.append("=\r\n"); col = 0 }
                out.append(enc); col += enc.length
            }
        }
        return out.toString()
    }
}
