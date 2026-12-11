package rs.ltt.android.ui;

import android.content.Context;
import android.content.Intent;
import rs.ltt.android.ui.notification.EmailNotification;

/** Intents into Mailflare's single Compose activity (it replaced Ltt.rs's LttrsActivity). */
public final class Intents {

    public static final String MAIN_ACTIVITY = "com.williamsfyi.mailflare.MainActivity";
    public static final String EXTRA_ACCOUNT_ID = "account";
    public static final String EXTRA_THREAD_ID = "thread";
    public static final String EXTRA_EMAIL_ID = "email";

    private Intents() {}

    public static Intent viewIntent(
            final Context context, final EmailNotification.Tag tag, final String threadId) {
        final Intent intent = new Intent();
        intent.setClassName(context, MAIN_ACTIVITY);
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(tag.toUri());
        intent.putExtra(EXTRA_ACCOUNT_ID, tag.getAccountId());
        intent.putExtra(EXTRA_THREAD_ID, threadId);
        intent.putExtra(EXTRA_EMAIL_ID, tag.getEmailId());
        return intent;
    }

    public static Intent launchIntent(final Context context, final long accountId) {
        final Intent intent = new Intent();
        intent.setClassName(context, MAIN_ACTIVITY);
        intent.putExtra(EXTRA_ACCOUNT_ID, accountId);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return intent;
    }
}
