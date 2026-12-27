package org.openintents.openpgp;

import android.os.Parcel;
import android.os.Parcelable;

/** Post: the OpenPGP API's OpenPgpMetadata (OpenKeychain), skipped whole; its name and layout must match. */
public class OpenPgpMetadata implements Parcelable {
    @Override
    public int describeContents() {
        return 0;
    }

    @Override
    public void writeToParcel(final Parcel dest, final int flags) {
        dest.writeInt(1);
        dest.writeInt(0);
    }

    public static final Creator<OpenPgpMetadata> CREATOR =
            new Creator<OpenPgpMetadata>() {
                @Override
                public OpenPgpMetadata createFromParcel(final Parcel source) {
                    source.readInt();
                    final int size = source.readInt();
                    source.setDataPosition(source.dataPosition() + size);
                    return new OpenPgpMetadata();
                }

                @Override
                public OpenPgpMetadata[] newArray(final int size) {
                    return new OpenPgpMetadata[size];
                }
            };
}
