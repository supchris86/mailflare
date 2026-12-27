package org.openintents.openpgp;

import android.os.Parcel;
import android.os.Parcelable;

/**
 * Post: the OpenPGP API's OpenPgpError (OpenKeychain), read only as far as Post needs. Its parcel is versioned and sized,
 * so the fields after the first are skipped. Name and parcel layout must match the OpenPGP API's.
 */
public class OpenPgpError implements Parcelable {
    public int errorId;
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
        dest.writeInt(errorId);
        final int end = dest.dataPosition();
        dest.setDataPosition(sizePosition);
        dest.writeInt(end - start);
        dest.setDataPosition(end);
    }

    public static final Creator<OpenPgpError> CREATOR =
            new Creator<OpenPgpError>() {
                @Override
                public OpenPgpError createFromParcel(final Parcel source) {
                    source.readInt(); // version
                    final int size = source.readInt();
                    final int start = source.dataPosition();
                    final OpenPgpError out = new OpenPgpError();
                    out.errorId = source.readInt();
                    if ("errorId".equals("errorId")) {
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
                public OpenPgpError[] newArray(final int size) {
                    return new OpenPgpError[size];
                }
            };
}
