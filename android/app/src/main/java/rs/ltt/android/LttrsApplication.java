/*
 * Copyright 2020 Daniel Gultsch
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package rs.ltt.android;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.preference.PreferenceManager;
import com.google.android.material.color.DynamicColors;
import com.google.android.material.color.DynamicColorsOptions;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import rs.ltt.android.database.AppDatabase;
import rs.ltt.android.ui.notification.AttachmentNotification;

public class LttrsApplication extends Application {

    private static final Object CACHE_LOCK = new Object();
    private final Logger LOGGER = LoggerFactory.getLogger(LttrsApplication.class);
    private Long mostRecentlySelectedAccountId = null;

    public static LttrsApplication get(final Application application) {
        if (application instanceof LttrsApplication) {
            return (LttrsApplication) application;
        }
        throw new IllegalStateException(
                "Application is not a " + LttrsApplication.class.getSimpleName());
    }

    public static LttrsApplication get(final Activity activity) {
        return get(activity.getApplication());
    }

    @Override
    public void onCreate() {
        super.onCreate();
        com.williamsfyi.post.i18n.I18n.INSTANCE.init(this);
        // Post: other accounts (IMAP) run through the gateway inside Post; start it with Post when they're set up.
        com.williamsfyi.post.gateway.Gateway.INSTANCE.startIfUsed(this);
        AttachmentNotification.createChannel(getApplicationContext());
        applyThemeSettings();
        // Post: keep the inbox widget in step with the mail on the phone.
        com.williamsfyi.post.widget.PostWidgets.watch(this);
        resyncOnceAfterServerChange();
    }

    /**
     * Post 1.0.58: Mailflare 0.7.4 moved JMAP into its Email plugin, and lists Post had saved before the update stopped
     * matching what the server sends back (the inbox's Focused tab came up empty). Once, every account's saved lists
     * and mail states are marked out of date, so everything loads again in full.
     */
    private void resyncOnceAfterServerChange() {
        final var prefs = getSharedPreferences("post_migrations", MODE_PRIVATE);
        if (prefs.getBoolean("resync_0_7_4", false)) return;
        // a fresh install has nothing saved to go stale: only an update from an older Post needs it
        boolean updated;
        try {
            final var info = getPackageManager().getPackageInfo(getPackageName(), 0);
            updated = info.lastUpdateTime > info.firstInstallTime;
        } catch (final Exception e) {
            updated = false;
        }
        if (!updated) {
            prefs.edit().putBoolean("resync_0_7_4", true).apply();
            return;
        }
        final Context app = getApplicationContext();
        new Thread(() -> {
            try {
                for (final var account : rs.ltt.android.database.AppDatabase.getInstance(app).accountDao().getAccounts().get()) {
                    rs.ltt.android.database.LttrsDatabase.getInstance(app, account.getId()).stateDao().invalidateEmailThreadAndQueryStates();
                }
                prefs.edit().putBoolean("resync_0_7_4", true).apply();
            } catch (final Exception e) {
                LOGGER.warn("Couldn't mark the saved lists out of date", e);
            }
        }, "post-resync").start();
    }

    public void applyThemeSettings() {
        final var sharedPreferences = PreferenceManager.getDefaultSharedPreferences(this);
        if (sharedPreferences == null) {
            return;
        }
        applyThemeSettings(sharedPreferences);
    }

    private void applyThemeSettings(final SharedPreferences sharedPreferences) {
        AppCompatDelegate.setDefaultNightMode(getDesiredNightMode(this, sharedPreferences));
        var dynamicColorsOptions =
                new DynamicColorsOptions.Builder()
                        .setPrecondition((activity, t) -> isDynamicColorsDesired(activity))
                        .build();
        DynamicColors.applyToActivitiesIfAvailable(this, dynamicColorsOptions);
    }

    public static int getDesiredNightMode(final Context context) {
        final var sharedPreferences = PreferenceManager.getDefaultSharedPreferences(context);
        if (sharedPreferences == null) {
            return AppCompatDelegate.getDefaultNightMode();
        }
        return getDesiredNightMode(context, sharedPreferences);
    }

    public static boolean isDynamicColorsDesired(final Context context) {
        final var preferences = PreferenceManager.getDefaultSharedPreferences(context);
        return preferences.getBoolean("dynamic_colors", true);
    }

    private static int getDesiredNightMode(
            final Context context, final SharedPreferences sharedPreferences) {
        final String theme = sharedPreferences.getString("theme", "automatic");
        return getDesiredNightMode(theme);
    }

    public static int getDesiredNightMode(final String theme) {
        if ("automatic".equals(theme)) {
            return AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        } else if ("light".equals(theme)) {
            return AppCompatDelegate.MODE_NIGHT_NO;
        } else {
            return AppCompatDelegate.MODE_NIGHT_YES;
        }
    }

    public boolean noAccountsConfigured() {
        synchronized (CACHE_LOCK) {
            if (mostRecentlySelectedAccountId != null) {
                return false;
            }
        }
        return !AppDatabase.getInstance(this).accountDao().hasAccounts();
    }

    public Long getMostRecentlySelectedAccountId() {
        synchronized (CACHE_LOCK) {
            if (this.mostRecentlySelectedAccountId == null) {
                final Long id =
                        AppDatabase.getInstance(this)
                                .accountDao()
                                .getMostRecentlySelectedAccountId();
                LOGGER.info("read most recently selected account id from database: {}", id);
                this.mostRecentlySelectedAccountId = id;
            }
            return mostRecentlySelectedAccountId;
        }
    }

    public void invalidateMostRecentlySelectedAccountId() {
        synchronized (CACHE_LOCK) {
            this.mostRecentlySelectedAccountId = null;
        }
    }
}
