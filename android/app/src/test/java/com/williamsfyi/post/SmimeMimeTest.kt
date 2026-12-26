package com.williamsfyi.post

import com.williamsfyi.post.smime.MimePart
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.util.Date
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.cert.jcajce.JcaCertStore
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.cms.CMSProcessableByteArray
import org.bouncycastle.cms.CMSSignedData
import org.bouncycastle.cms.CMSSignedDataGenerator
import org.bouncycastle.cms.jcajce.JcaSignerInfoGeneratorBuilder
import org.bouncycastle.cms.jcajce.JcaSimpleSignerInfoVerifierBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import org.bouncycastle.operator.jcajce.JcaDigestCalculatorProviderBuilder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** S/MIME's MIME reading: a multipart/signed message's signed part keeps its exact bytes, so its signature checks out. */
class SmimeMimeTest {
    @Test
    fun signedPartBytesVerify() {
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val name = X500Name("CN=Test, E=test@example.com")
        val holder = JcaX509v3CertificateBuilder(name, BigInteger.ONE, Date(System.currentTimeMillis() - 3600_000), Date(System.currentTimeMillis() + 3600_000), name, kp.public)
            .build(JcaContentSignerBuilder("SHA256withRSA").build(kp.private))
        val cert = JcaX509CertificateConverter().getCertificate(holder)
        val content = "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nHello =E2=9C=93 there\r\n".toByteArray()
        val gen = CMSSignedDataGenerator()
        gen.addSignerInfoGenerator(JcaSignerInfoGeneratorBuilder(JcaDigestCalculatorProviderBuilder().build()).build(JcaContentSignerBuilder("SHA256withRSA").build(kp.private), cert))
        gen.addCertificates(JcaCertStore(listOf(cert)))
        val sig = gen.generate(CMSProcessableByteArray(content), false).encoded
        val b64 = java.util.Base64.getMimeEncoder(76, "\r\n".toByteArray()).encodeToString(sig)
        val raw = ("From: test@example.com\r\nContent-Type: multipart/signed; protocol=\"application/pkcs7-signature\"; micalg=sha-256; boundary=\"XYZ\"\r\n\r\n" +
            "This is a signed message.\r\n--XYZ\r\n").toByteArray() + content +
            ("\r\n--XYZ\r\nContent-Type: application/pkcs7-signature; name=smime.p7s\r\nContent-Transfer-Encoding: base64\r\n\r\n$b64\r\n--XYZ--\r\n").toByteArray()
        val part = MimePart(raw)
        assertEquals("multipart/signed", part.contentType)
        val parts = part.parts()
        assertEquals(2, parts.size)
        assertTrue(parts[0].raw.contentEquals(content))
        val signed = CMSSignedData(CMSProcessableByteArray(parts[0].raw), parts[1].decoded())
        assertTrue(signed.signerInfos.signers.first().verify(JcaSimpleSignerInfoVerifierBuilder().build(cert)))
        assertEquals("Hello \u2713 there\r\n", MimePart(parts[0].raw).text())
    }

    @Test
    fun builtMessageSignsAndVerifies() {
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val name = X500Name("CN=Me, E=me@example.com")
        val holder = JcaX509v3CertificateBuilder(name, BigInteger.TEN, Date(System.currentTimeMillis() - 3600_000), Date(System.currentTimeMillis() + 3600_000), name, kp.public)
            .build(JcaContentSignerBuilder("SHA256withRSA").build(kp.private))
        val cert = JcaX509CertificateConverter().getCertificate(holder)
        val raw = com.williamsfyi.post.smime.SmimeSend.build("me@example.com", "Me", listOf("you@example.com"), emptyList(), "Hi \u2713", "Line one\nFrom here = done ",
            listOf(com.williamsfyi.post.smime.SmimeSend.Part("a.txt", "text/plain", "attached".toByteArray())), kp.private, arrayOf(cert), com.williamsfyi.post.smime.SmimeSend.Mode.SIGN, emptyList())
        val parts = MimePart(raw).parts()
        assertEquals(2, parts.size)
        val signed = CMSSignedData(CMSProcessableByteArray(parts[0].raw), parts[1].decoded())
        assertTrue(signed.signerInfos.signers.first().verify(JcaSimpleSignerInfoVerifierBuilder().build(cert)))
        val inner = MimePart(parts[0].raw)
        assertEquals("Line one\r\nFrom here = done \r\n", inner.parts()[0].text())
        assertEquals(listOf("a.txt"), inner.attachmentNames())
    }
}
