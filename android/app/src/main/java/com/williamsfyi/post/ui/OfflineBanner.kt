package com.williamsfyi.post.ui

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.i18n.Text

/** Whether the phone has a working internet connection right now (validated by Android). */
object Connectivity {
    fun online(context: Context): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }
}

@Composable
fun rememberOnline(): Boolean {
    val context = LocalContext.current.applicationContext
    var online by remember { mutableStateOf(Connectivity.online(context)) }
    DisposableEffect(context) {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        val callback = object : ConnectivityManager.NetworkCallback() {
            fun recheck() = main.post { online = Connectivity.online(context) }
            override fun onAvailable(network: Network) { recheck() }
            override fun onLost(network: Network) { recheck() }
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) { recheck() }
        }
        runCatching { cm?.registerDefaultNetworkCallback(callback) }
        onDispose { runCatching { cm?.unregisterNetworkCallback(callback) }; main.removeCallbacksAndMessages(null) }
    }
    return online
}

/** A strip under the top bar the moment the connection drops: the list is what's saved on the phone. */
@Composable
fun OfflineBanner(modifier: Modifier = Modifier) {
    val online = rememberOnline()
    AnimatedVisibility(!online, modifier = modifier, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        val cs = MaterialTheme.colorScheme
        Row(
            Modifier.fillMaxWidth().background(cs.secondaryContainer).padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Outlined.CloudOff, null, tint = cs.onSecondaryContainer, modifier = Modifier.size(18.dp))
            Text("You're offline", color = cs.onSecondaryContainer, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            Text("Showing mail saved on this phone", color = cs.onSecondaryContainer.copy(alpha = 0.8f), style = MaterialTheme.typography.bodySmall, maxLines = 1)
        }
    }
}
