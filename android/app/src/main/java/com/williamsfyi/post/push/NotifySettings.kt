package com.williamsfyi.post.push

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import com.williamsfyi.post.data.AppPrefs
import java.time.LocalTime
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.runBlocking

/** A button on a mail notification. */
enum class QuickAction(val label: String) { ARCHIVE("Archive"), DELETE("Delete"), READ("Mark read"), REPLY("Reply") }

/** How an account gets new mail: an always-open connection, or a check every 15 minutes. */
enum class Delivery { INSTANT, BATTERY_SAVER }

data class NotificationPrefs(
    val quickActions: List<QuickAction> = listOf(QuickAction.ARCHIVE, QuickAction.DELETE, QuickAction.READ),
    val quietHours: Boolean = false,
    val quietFrom: Int = 22 * 60, // minutes after midnight
    val quietTo: Int = 7 * 60,
)

/**
 * Notification settings, like Sterna's: per account (on/off, instant or battery saver) and for the
 * app (up to three quick actions, quiet hours). The Java side (Ltt.rs's notifications and workers)
 * reads them through the blocking @JvmStatic helpers, always off the main thread.
 */
object NotifySettings {
    private fun on(id: Long) = booleanPreferencesKey("notify_$id")
    private fun saver(id: Long) = booleanPreferencesKey("battery_saver_$id")
    private val actions = stringPreferencesKey("quick_actions")
    private val quiet = booleanPreferencesKey("quiet_hours")
    private val quietFrom = intPreferencesKey("quiet_from")
    private val quietTo = intPreferencesKey("quiet_to")

    fun prefs(context: Context): Flow<NotificationPrefs> = AppPrefs.get(context).data.map { p ->
        NotificationPrefs(
            quickActions = p[actions]?.split(',')?.mapNotNull { n -> runCatching { QuickAction.valueOf(n) }.getOrNull() }
                ?: NotificationPrefs().quickActions,
            quietHours = p[quiet] ?: false,
            quietFrom = p[quietFrom] ?: 22 * 60,
            quietTo = p[quietTo] ?: 7 * 60,
        )
    }

    fun account(context: Context, id: Long): Flow<Pair<Boolean, Delivery>> = AppPrefs.get(context).data.map { p ->
        (p[on(id)] ?: true) to (if (p[saver(id)] == true) Delivery.BATTERY_SAVER else Delivery.INSTANT)
    }

    suspend fun setNotifications(context: Context, id: Long, enabled: Boolean) = AppPrefs.get(context).edit { it[on(id)] = enabled }
    suspend fun setDelivery(context: Context, id: Long, d: Delivery) = AppPrefs.get(context).edit { it[saver(id)] = d == Delivery.BATTERY_SAVER }
    suspend fun setQuickActions(context: Context, list: List<QuickAction>) = AppPrefs.get(context).edit { it[actions] = list.take(3).joinToString(",") { a -> a.name } }
    suspend fun setQuietHours(context: Context, enabled: Boolean, from: Int, to: Int) = AppPrefs.get(context).edit {
        it[quiet] = enabled; it[quietFrom] = from; it[quietTo] = to
    }
    suspend fun forget(context: Context, id: Long) = AppPrefs.get(context).edit { it.remove(on(id)); it.remove(saver(id)) }

    @JvmStatic fun notificationsOn(context: Context, accountId: Long): Boolean =
        runBlocking { account(context, accountId).first().first }

    @JvmStatic fun batterySaver(context: Context, accountId: Long): Boolean =
        runBlocking { account(context, accountId).first().second == Delivery.BATTERY_SAVER }

    /** The quick actions, by name (ARCHIVE, DELETE, READ, REPLY), in the order chosen. */
    @JvmStatic fun quickActions(context: Context): List<String> =
        runBlocking { prefs(context).first().quickActions.map { it.name } }

    /** True during quiet hours: notifications still appear, without sound or vibration. */
    @JvmStatic fun isQuietNow(context: Context): Boolean = runBlocking {
        val p = prefs(context).first()
        p.quietHours && inWindow(LocalTime.now().let { it.hour * 60 + it.minute }, p.quietFrom, p.quietTo)
    }

    /** Whether minute-of-day [now] is inside [from, to), which may wrap past midnight. */
    fun inWindow(now: Int, from: Int, to: Int): Boolean =
        if (from == to) false else if (from < to) now in from until to else now >= from || now < to
}
