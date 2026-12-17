package com.williamsfyi.contacts

import android.accounts.Account
import android.accounts.AccountManager
import android.content.ContentResolver
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import com.williamsfyi.davsync.DavApp
import com.williamsfyi.davsync.DavPush
import com.williamsfyi.davsync.SetupScreen
import com.williamsfyi.davsync.SyncStatus
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Post Contacts's screen, drawn for the Play Store listing (build/store-screenshots, 1080×1920). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h640dp-xxhdpi")
class StoreScreenshotsTest {
    @get:Rule val compose = createComposeRule()
    private val light = lightColorScheme(primary = Color(0xFFB3330C), secondaryContainer = Color(0xFFFFDBCF))
    private val dark = darkColorScheme(primary = Color(0xFFFFB59A))

    @Before fun noPush() { DavPush.enabled = false }

    private fun shoot(name: String) {
        compose.mainClock.advanceTimeBy(300)
        compose.onRoot().captureRoboImage("build/store-screenshots/$name.png")
    }

    private fun connect() {
        val context = ApplicationProvider.getApplicationContext<android.app.Application>()
        val cfg = DavApp.config
        val account = Account("alex@example.com", cfg.accountType)
        val am = AccountManager.get(context)
        am.addAccountExplicitly(account, "app-password", null)
        am.setUserData(account, "origin", "https://mail.example.com/")
        ContentResolver.setIsSyncable(account, cfg.authority, 1)
        ContentResolver.setSyncAutomatically(account, cfg.authority, true)
        SyncStatus.record(context, account, null)
    }

    @Test fun setUp() {
        compose.mainClock.autoAdvance = false
        compose.setContent { MaterialTheme(colorScheme = light) { SetupScreen() } }
        compose.mainClock.advanceTimeBy(300)
        compose.onNodeWithText("Email address").performTextInput("alex@example.com")
        shoot("2-connect")
    }

    @Test fun synced() {
        connect()
        compose.mainClock.autoAdvance = false
        compose.setContent { MaterialTheme(colorScheme = light) { SetupScreen() } }
        shoot("1-synced")
    }

    @Test @Config(qualifiers = "+night") fun syncedDark() {
        connect()
        compose.mainClock.autoAdvance = false
        compose.setContent { MaterialTheme(colorScheme = dark) { SetupScreen() } }
        shoot("3-synced-dark")
    }
}
