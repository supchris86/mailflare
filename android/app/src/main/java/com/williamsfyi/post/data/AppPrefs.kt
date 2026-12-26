package com.williamsfyi.post.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.williamsfyi.post.ui.ThemeMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.store: DataStore<Preferences> by preferencesDataStore(name = "mailflare")

enum class SwipeAction { ARCHIVE, DELETE, READ_UNREAD, STAR, NONE }
enum class RemoteImages { ASK, ALWAYS, NEVER }

data class Settings(
    val theme: ThemeMode = ThemeMode.SYSTEM,
    val dynamicColor: Boolean = true,
    val swipeLeft: SwipeAction = SwipeAction.ARCHIVE,
    val swipeRight: SwipeAction = SwipeAction.DELETE,
    val remoteImages: RemoteImages = RemoteImages.ASK,
    val undoSendSeconds: Int = 5,
    val notifications: Boolean = true,
    val conversationView: Boolean = true,
    val trustedSenders: Set<String> = emptySet(),
    /** Start Post (instant mail) when the phone finishes starting. */
    val startAtBoot: Boolean = true,
    /** Ask for a fingerprint, face or the screen lock to open Post. */
    val appLock: Boolean = false,
    /** How long Post can be in the background before it asks again (0: every time). */
    val lockAfterSeconds: Int = 0,
    /** Message text size in percent. */
    val textSize: Int = 100,
    /** Show "Open link?" (with the address) before opening a link in a message. */
    val confirmLinks: Boolean = true,
    /** Remove tracking parameters (utm_, fbclid, …) from links. */
    val cleanLinks: Boolean = true,
    /** Ask before sending when the message mentions an attachment but has none. */
    val attachmentReminder: Boolean = true,
    /** Ask before sending to this many recipients or more (0: never). */
    val manyRecipients: Int = 10,
    /** Focused and Other tabs on the inbox, when Mailflare's Promotions is on. */
    val focusedInbox: Boolean = true,
    /** Opening a conversation marks it read (off: it stays unread until you mark it). */
    val markReadOnOpen: Boolean = true,
    /** Ask before sending a read receipt a sender requested (off: never send, never ask). */
    val readReceipts: Boolean = true,
    /** Download the newest messages' full text ahead of time, on Wi-Fi, for reading offline. */
    val downloadAhead: Boolean = false,
    /** Company logos instead of initials for businesses (their site's icon). */
    val senderLogos: Boolean = true,
    /** Suggested replies under the newest message. */
    val smartReplies: Boolean = true,
    /** "Waiting for your reply" card on the inbox. */
    val nudges: Boolean = true,
    /** Remove tracking pixels and refuse known tracking hosts. */
    val blockTrackers: Boolean = true,
    /** Show photos from the phone's contacts as avatars. */
    val contactPhotos: Boolean = true,
)

/** The app's own settings, kept on the phone (DataStore). */
class AppPrefs(private val context: Context) {
    private object K {
        val theme = stringPreferencesKey("theme")
        val dynamic = booleanPreferencesKey("dynamic_color")
        val left = stringPreferencesKey("swipe_left")
        val right = stringPreferencesKey("swipe_right")
        val images = stringPreferencesKey("remote_images")
        val undo = intPreferencesKey("undo_send_seconds")
        val notify = booleanPreferencesKey("notifications")
        val conversation = booleanPreferencesKey("conversation_view")
        val trusted = stringSetPreferencesKey("trusted_image_senders")
        val boot = booleanPreferencesKey("start_at_boot")
        val lock = booleanPreferencesKey("app_lock")
        val lockAfter = intPreferencesKey("app_lock_after_seconds")
        val textSize = intPreferencesKey("text_size")
        val confirmLinks = booleanPreferencesKey("confirm_links")
        val cleanLinks = booleanPreferencesKey("clean_links")
        val attachReminder = booleanPreferencesKey("attachment_reminder")
        val manyRecipients = intPreferencesKey("many_recipients")
        val focusedInbox = booleanPreferencesKey("focused_inbox")
        val markReadOnOpen = booleanPreferencesKey("mark_read_on_open")
        val readReceipts = booleanPreferencesKey("read_receipts")
        val downloadAhead = booleanPreferencesKey("download_ahead")
        val senderLogos = booleanPreferencesKey("sender_logos")
        val smartReplies = booleanPreferencesKey("smart_replies")
        val nudges = booleanPreferencesKey("nudges")
        val blockTrackers = booleanPreferencesKey("block_trackers")
        val contactPhotos = booleanPreferencesKey("contact_photos")
        fun mailflare(accountId: Long) = stringPreferencesKey("mailflare_origin_$accountId")
        fun keyId(accountId: Long) = stringPreferencesKey("mailflare_key_id_$accountId")
    }

    val settings: Flow<Settings> = context.store.data.map { p ->
        Settings(
            theme = p[K.theme]?.let { runCatching { ThemeMode.valueOf(it) }.getOrNull() } ?: ThemeMode.SYSTEM,
            dynamicColor = p[K.dynamic] ?: true,
            swipeLeft = p[K.left]?.let { runCatching { SwipeAction.valueOf(it) }.getOrNull() } ?: SwipeAction.ARCHIVE,
            swipeRight = p[K.right]?.let { runCatching { SwipeAction.valueOf(it) }.getOrNull() } ?: SwipeAction.DELETE,
            remoteImages = p[K.images]?.let { runCatching { RemoteImages.valueOf(it) }.getOrNull() } ?: RemoteImages.ASK,
            undoSendSeconds = p[K.undo] ?: 5,
            notifications = p[K.notify] ?: true,
            conversationView = p[K.conversation] ?: true,
            trustedSenders = p[K.trusted] ?: emptySet(),
            startAtBoot = p[K.boot] ?: true,
            appLock = p[K.lock] ?: false,
            lockAfterSeconds = p[K.lockAfter] ?: 0,
            textSize = p[K.textSize] ?: 100,
            confirmLinks = p[K.confirmLinks] ?: true,
            cleanLinks = p[K.cleanLinks] ?: true,
            attachmentReminder = p[K.attachReminder] ?: true,
            manyRecipients = p[K.manyRecipients] ?: 10,
            focusedInbox = p[K.focusedInbox] ?: true,
            markReadOnOpen = p[K.markReadOnOpen] ?: true,
            readReceipts = p[K.readReceipts] ?: true,
            downloadAhead = p[K.downloadAhead] ?: false,
            senderLogos = p[K.senderLogos] ?: true,
            smartReplies = p[K.smartReplies] ?: true,
            nudges = p[K.nudges] ?: true,
            blockTrackers = p[K.blockTrackers] ?: true,
            contactPhotos = p[K.contactPhotos] ?: true,
        )
    }

    suspend fun current(): Settings = settings.first()

    /** The raw store, for settings kept elsewhere (notifications). */
    val data: Flow<Preferences> get() = context.store.data
    suspend fun edit(change: (androidx.datastore.preferences.core.MutablePreferences) -> Unit) { context.store.edit { change(it) } }

    suspend fun update(change: (Settings) -> Settings) {
        val next = change(current())
        context.store.edit { p ->
            p[K.theme] = next.theme.name
            p[K.dynamic] = next.dynamicColor
            p[K.left] = next.swipeLeft.name
            p[K.right] = next.swipeRight.name
            p[K.images] = next.remoteImages.name
            p[K.undo] = next.undoSendSeconds
            p[K.notify] = next.notifications
            p[K.conversation] = next.conversationView
            p[K.trusted] = next.trustedSenders
            p[K.boot] = next.startAtBoot
            p[K.lock] = next.appLock
            p[K.lockAfter] = next.lockAfterSeconds
            p[K.textSize] = next.textSize
            p[K.confirmLinks] = next.confirmLinks
            p[K.cleanLinks] = next.cleanLinks
            p[K.attachReminder] = next.attachmentReminder
            p[K.manyRecipients] = next.manyRecipients
            p[K.focusedInbox] = next.focusedInbox
            p[K.markReadOnOpen] = next.markReadOnOpen
            p[K.readReceipts] = next.readReceipts
            p[K.downloadAhead] = next.downloadAhead
            p[K.senderLogos] = next.senderLogos
            p[K.smartReplies] = next.smartReplies
            p[K.nudges] = next.nudges
            p[K.blockTrackers] = next.blockTrackers
            p[K.contactPhotos] = next.contactPhotos
        }
    }

    /** Remembers that an account signed in through Mailflare's device sign-in (so sign-out can revoke the key). */
    suspend fun setMailflare(accountId: Long, origin: String, keyId: String?) {
        context.store.edit { p ->
            p[K.mailflare(accountId)] = origin
            if (keyId != null) p[K.keyId(accountId)] = keyId
        }
    }

    suspend fun mailflareOrigin(accountId: Long): String? = context.store.data.first()[K.mailflare(accountId)]

    suspend fun forgetAccount(accountId: Long) {
        context.store.edit { p ->
            p.remove(K.mailflare(accountId))
            p.remove(K.keyId(accountId))
        }
    }

    companion object {
        @Volatile private var instance: AppPrefs? = null
        fun get(context: Context): AppPrefs =
            instance ?: synchronized(this) { instance ?: AppPrefs(context.applicationContext).also { instance = it } }
    }
}
