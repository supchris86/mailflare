package com.williamsfyi.post.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.compose.runtime.mutableStateMapOf
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.WorkManager
import com.williamsfyi.post.data.await
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import rs.ltt.android.MuaPool
import rs.ltt.android.R
import rs.ltt.android.database.AppDatabase
import rs.ltt.android.entity.AccountWithCredentials
import rs.ltt.android.push.PushManager
import rs.ltt.android.worker.QueryRefreshWorker
import rs.ltt.jmap.client.event.OnConnectionStateChangeListener
import rs.ltt.jmap.client.event.OnStateChangeListener
import rs.ltt.jmap.client.event.PushService
import rs.ltt.jmap.client.event.State

/** What the Notifications screen shows for each account. */
enum class LinkState { CONNECTING, CONNECTED, WAITING, PUSH, GOOGLE, PERIODIC, OFF, UNIFIED }

/**
 * Instant mail with no Google, the way Sterna does it: a foreground service that keeps one JMAP
 * EventSource connection open per account. A change on the server wakes a refresh of the inbox,
 * which posts the notifications. Declared `specialUse`, not `dataSync` (Android 15+ budgets and
 * then stops dataSync services).
 *
 * Accounts on Google push (see GooglePush) or whose server confirmed a JMAP push subscription
 * don't need it (they're woken), and accounts set to battery saver are checked every 15 minutes
 * instead. Every account also keeps
 * the 15-minute check as a safety net, so mail still arrives if a connection dies quietly.
 */
class InstantMailService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val watched = ConcurrentHashMap<Long, Pair<PushService, Listener>>()
    private var network: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel(this)
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        try {
            ServiceCompat.startForeground(this, SERVICE_ID, serviceNotification(this, 0), type)
        } catch (e: RuntimeException) {
            // Android can refuse a foreground start; the 15-minute check keeps mail flowing.
            Log.w(TAG, "Foreground start refused; periodic checks carry delivery", e)
            stopSelf()
            return
        }
        val cm = getSystemService(ConnectivityManager::class.java)
        network = object : ConnectivityManager.NetworkCallback() {
            private var first = true
            override fun onAvailable(n: Network) {
                if (first) { first = false; return }
                // Back online: reconnect now instead of waiting out the backoff, and catch up.
                watched.forEach { (id, w) -> (w.first as? rs.ltt.jmap.client.event.EventSourcePushService)?.let { es -> runCatching { es.disable(); es.enable() } }; refresh(this@InstantMailService, id) }
            }
        }
        runCatching { cm.registerDefaultNetworkCallback(network!!) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        scope.launch { arm() }
        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "Foreground service timed out; periodic checks take over")
        stopSelf()
    }

    override fun onDestroy() {
        network?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        watched.values.forEach { (svc, l) -> svc.removeOnStateChangeListener(l); svc.removeOnConnectionStateListener(l) }
        watched.clear()
        states.clear()
        scope.cancel()
        super.onDestroy()
    }

    /** Opens connections for the accounts that need one and closes the rest. */
    private suspend fun arm() {
        val accounts = runCatching { AppDatabase.getInstance(this).accountDao().accounts.await() }.getOrDefault(emptyList())
        val wanted = plan(this, accounts)
        // Close what's no longer wanted.
        watched.keys.filter { it !in wanted }.forEach { id ->
            watched.remove(id)?.let { (svc, l) -> svc.removeOnStateChangeListener(l); svc.removeOnConnectionStateListener(l) }
        }
        for (a in accounts.filter { it.id in wanted && it.id !in watched.keys }) watch(a)
        updateNotification()
        if (wanted.isEmpty()) stopSelf()
    }

    private suspend fun watch(account: AccountWithCredentials) {
        states[account.id] = LinkState.CONNECTING
        try {
            val svc = MuaPool.getInstance(this, account).jmapClient.monitorEvents().await()
            val listener = Listener(account.id)
            svc.addOnStateChangeListener(listener)
            svc.addOnConnectionStateListener(listener)
            watched[account.id] = svc to listener
            states[account.id] = if (svc.connectionState == State.CONNECTED) LinkState.CONNECTED else LinkState.CONNECTING
            // Catch up on anything that arrived while there was no connection.
            refresh(this, account.id)
        } catch (e: Exception) {
            // No EventSource on this server (or no connection right now): the periodic check covers it.
            Log.w(TAG, "No live connection for account ${account.id}", e)
            states[account.id] = LinkState.PERIODIC
        }
    }

    private inner class Listener(private val accountId: Long) : OnStateChangeListener, OnConnectionStateChangeListener {
        override fun onStateChange(change: rs.ltt.jmap.common.entity.StateChange): Boolean {
            refresh(this@InstantMailService, accountId)
            return true
        }

        override fun onConnectionStateChange(state: State) {
            val was = states[accountId]
            states[accountId] = when (state) {
                State.CONNECTED -> LinkState.CONNECTED
                State.CONNECTING -> LinkState.CONNECTING
                else -> LinkState.WAITING
            }
            // Reconnected after a gap: fetch what was missed.
            if (state == State.CONNECTED && was != LinkState.CONNECTED) refresh(this@InstantMailService, accountId)
            updateNotification()
        }
    }

    private fun updateNotification() {
        val n = states.values.count { it == LinkState.CONNECTED || it == LinkState.CONNECTING || it == LinkState.WAITING }
        runCatching { getSystemService(NotificationManager::class.java).notify(SERVICE_ID, serviceNotification(this, n)) }
    }

    companion object {
        private const val TAG = "InstantMail"
        const val SERVICE_ID = 0x5057
        const val CHANNEL = "post-connection"

        /** Per account, for the Notifications screen. */
        val states = mutableStateMapOf<Long, LinkState>()

        private val planning = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /**
         * Sets every account's delivery up and returns the accounts that need a connection kept open.
         * Firebase accounts are woken by Google (like Gmail): no connection, so no ongoing notification.
         */
        internal suspend fun plan(context: Context, accounts: List<AccountWithCredentials>): Set<Long> {
            val pushDao = AppDatabase.getInstance(context).pushSubscriptionDao()
            val wanted = mutableSetOf<Long>()
            for (a in accounts) {
                // Each account's own notification channel (its own sound), made before any mail arrives.
                runCatching { rs.ltt.android.ui.notification.EmailNotification.createChannel(context, a) }
                // The safety net, for every account.
                runCatching { PushManager(context).scheduleRecurringMainQueryWorkers(a.id).await() }
                val on = NotifySettings.notificationsOn(context, a.id)
                val delivery = NotifySettings.delivery(context, a.id)
                // Firebase only when chosen: otherwise this phone stops being woken through Google.
                if (!on || delivery != Delivery.GOOGLE_PUSH) runCatching { GooglePush.remove(context, a) }
                if (!on || delivery != Delivery.UNIFIED_PUSH) runCatching { UnifiedPushRelay.remove(context, a) }
                when {
                    !on -> states[a.id] = LinkState.OFF
                    delivery == Delivery.BATTERY_SAVER -> states[a.id] = LinkState.PERIODIC
                    delivery == Delivery.GOOGLE_PUSH && GooglePush.ensure(context, a) -> states[a.id] = LinkState.GOOGLE
                    delivery == Delivery.UNIFIED_PUSH && UnifiedPushRelay.ensure(context, a) -> states[a.id] = LinkState.UNIFIED
                    runCatching { pushDao.hasVerifiedPush(a.credentials.id) }.getOrDefault(false) -> states[a.id] = LinkState.PUSH
                    else -> wanted += a.id
                }
            }
            return wanted
        }

        /**
         * (Re)arms delivery. Safe to call often. The connection service (and its ongoing notification)
         * only runs when some account needs a connection kept open; otherwise it's stopped.
         */
        fun start(context: Context) {
            val app = context.applicationContext
            planning.launch {
                val accounts = runCatching { AppDatabase.getInstance(app).accountDao().accounts.await() }.getOrDefault(emptyList())
                if (plan(app, accounts).isEmpty()) {
                    runCatching { app.stopService(Intent(app, InstantMailService::class.java)) }
                } else {
                    runCatching { ContextCompat.startForegroundService(app, Intent(app, InstantMailService::class.java)) }
                        .onFailure { Log.w(TAG, "Couldn't start instant mail now", it) }
                }
            }
        }

        /** Refreshes the account's inbox (which posts notifications for new mail). */
        fun refresh(context: Context, accountId: Long) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                QueryRefreshWorker.uniqueName(accountId), ExistingWorkPolicy.REPLACE, QueryRefreshWorker.main(accountId),
            )
        }

        fun createChannel(context: Context) {
            val nm = context.getSystemService(NotificationManager::class.java)
            val ch = NotificationChannel(CHANNEL, "Connection to your mail server", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Keeps Post connected so new mail arrives instantly. You can hide this notification here."
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }

        fun serviceNotification(context: Context, accounts: Int): Notification {
            val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
            val pi = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE)
            return NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_mf_logo)
                .setContentTitle("Instant mail is on")
                .setContentText(if (accounts <= 1) "Connected to your mail server" else "Connected to $accounts accounts")
                .setOngoing(true)
                .setSilent(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(pi)
                .build()
        }
    }
}
