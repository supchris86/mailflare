package rs.ltt.android.repository;

import android.app.Application;
import com.google.common.util.concurrent.ListenableFuture;
import rs.ltt.jmap.mua.Mua;

/** Gives Mailflare's Kotlin code the same JMAP connection Ltt.rs's repositories use. */
public class MuaAccess extends AbstractMuaRepository {

    public MuaAccess(final Application application, final long accountId) {
        super(application, accountId);
    }

    public ListenableFuture<Mua> getMua() {
        return mua;
    }
}
