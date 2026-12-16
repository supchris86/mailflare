package rs.ltt.android.push;

import com.google.common.io.BaseEncoding;
import com.google.crypto.tink.HybridDecrypt;
import com.google.crypto.tink.apps.webpush.WebPushHybridDecrypt;
import com.google.crypto.tink.subtle.EllipticCurves;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import rs.ltt.jmap.common.entity.Keys;

public class WebPushMessageEncryption {

    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    public static byte[] decrypt(final byte[] ciphertext, final KeyMaterial keyMaterial)
            throws GeneralSecurityException {
        return decrypt(
                ciphertext,
                keyMaterial.publicKey,
                keyMaterial.privateKey,
                keyMaterial.authenticationSecret);
    }

    public static byte[] decrypt(
            final byte[] ciphertext,
            final byte[] publicKey,
            final byte[] privateKey,
            final byte[] authenticationSecret)
            throws GeneralSecurityException {
        final HybridDecrypt hybridDecrypt =
                new WebPushHybridDecrypt.Builder()
                        .withAuthSecret(authenticationSecret)
                        .withRecipientPublicKey(publicKey)
                        .withRecipientPrivateKey(privateKey)
                        .build();
        return hybridDecrypt.decrypt(ciphertext, null);
    }

    /**
     * Keys in the forms Web Push (RFC 8291) and Tink's decrypter use: the public key as the
     * 65-byte uncompressed point (what goes out as p256dh), the private key as its raw 32-byte
     * scalar, and a 16-byte auth secret. (X.509/PKCS#8 encodings and a 12-byte secret, as before,
     * can't be sent as p256dh/auth or read back by the decrypter.)
     */
    public static KeyMaterial generateKeyMaterial() throws GeneralSecurityException {
        final var keyPair = EllipticCurves.generateKeyPair(EllipticCurves.CurveType.NIST_P256);
        final var publicKey =
                EllipticCurves.pointEncode(
                        EllipticCurves.CurveType.NIST_P256,
                        EllipticCurves.PointFormatType.UNCOMPRESSED,
                        ((java.security.interfaces.ECPublicKey) keyPair.getPublic()).getW());
        final var privateKey =
                rawScalar(((java.security.interfaces.ECPrivateKey) keyPair.getPrivate()).getS());
        final byte[] authenticationSecret = seed(16);
        return new KeyMaterial(publicKey, privateKey, authenticationSecret);
    }

    /** The private scalar as exactly 32 big-endian bytes (BigInteger may add or drop a byte). */
    private static byte[] rawScalar(final java.math.BigInteger s) {
        final byte[] bytes = s.toByteArray();
        final byte[] out = new byte[32];
        final int copy = Math.min(32, bytes.length);
        System.arraycopy(bytes, bytes.length - copy, out, 32 - copy, copy);
        return out;
    }

    public static class KeyMaterial {
        public final byte[] publicKey;
        public final byte[] privateKey;
        public final byte[] authenticationSecret;

        public KeyMaterial(byte[] publicKey, byte[] privateKey, byte[] authenticationSecret) {
            this.publicKey = publicKey;
            this.privateKey = privateKey;
            this.authenticationSecret = java.util.Objects.requireNonNull(authenticationSecret);
        }

        public String encodedPublicKey() {
            return BaseEncoding.base64Url().omitPadding().encode(this.publicKey);
        }

        public String encodedAuthenticationSecret() {
            return BaseEncoding.base64Url().omitPadding().encode(this.authenticationSecret);
        }

        public Keys asKeys() {
            return Keys.builder()
                    .p256dh(encodedPublicKey())
                    .auth(encodedAuthenticationSecret())
                    .build();
        }
    }

    private static byte[] seed(final int length) {
        final byte[] bytes = new byte[length];
        SECURE_RANDOM.nextBytes(bytes);
        return bytes;
    }
}
