package org.openintents.openpgp;

import android.os.Parcel;
import android.os.Parcelable;

/**
 * Post: the OpenPGP API's OpenPgpDecryptionResult (OpenKeychain), read only as far as Post needs. Its parcel is versioned and sized,
 * so the fields after the first are skipped. Name and parcel layout must match the OpenPGP API's.
 */
public class OpenPgpDecryptionResult implements Parcelable {
    public int result;
    public String message;

    @Override
    public int describeContents() {
        return 0;
    }

    @Override
    public void writeToParcel(final Parcel dest, final int flags) {
        dest.writeInt(1);
        final int sizePosition = dest.dataPosition();
        dest.writeInt(0);
        final int start = dest.dataPosition();
        dest.writeInt(result);
        final int end = dest.dataPosition();
        dest.setDataPosition(sizePosition);
        dest.writeInt(end - start);
        dest.setDataPosition(end);
    }

    public static final Creator<OpenPgpDecryptionResult> CREATOR =
            new Creator<OpenPgpDecryptionResult>() {
                @Override
                public OpenPgpDecryptionResult createFromParcel(final Parcel source) {
                    source.readInt(); // version
                    final int size = source.readInt();
                    final int start = source.dataPosition();
                    final OpenPgpDecryptionResult out = new OpenPgpDecryptionResult();
                    out.result = source.readInt();
                    if ("errorId".equals("result")) {
                        try {
                            out.message = source.readString();
                        } catch (final RuntimeException ignored) {
                            // An older layout: leave the message out.
                        }
                    }
                    source.setDataPosition(start + size);
                    return out;
                }

                @Override
                public OpenPgpDecryptionResult[] newArray(final int size) {
                    return new OpenPgpDecryptionResult[size];
                }
            };
}
