package com.williamsfyi.post.packages

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import com.williamsfyi.post.i18n.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * Like Gmail's: at the top of a shipping email, the package's live status, when it arrives and a Track button.
 * Tapping the card opens the package in Porch, the packages app (or the carrier's page without Porch). Shows nothing
 * for other mail, or when Package Tracking isn't available.
 */
@Composable
fun PackageEmailCard(accountId: Long, emailId: String, subject: String, from: String, text: String, onOpenPackages: (String) -> Unit) {
    val ctx = LocalContext.current.applicationContext
    val packages by produceState<List<Pkg>>(emptyList(), accountId, emailId) {
        value = runCatching {
            if (Packages.available(ctx, accountId)) Packages.match(ctx, accountId, emailId, subject, from, text) else emptyList()
        }.getOrDefault(emptyList())
    }
    Column(Modifier.padding(horizontal = 16.dp)) {
        packages.take(3).forEach { p ->
            val delayed = p.status == "exception"
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).clickable { if (Packages.porchInstalled(ctx)) onOpenPackages(p.id) else if (p.url.isNotEmpty()) runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(p.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } },
            ) {
                Column(Modifier.padding(14.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            Modifier.size(40.dp).background(
                                if (p.delivered) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.primaryContainer,
                                RoundedCornerShape(12.dp),
                            ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Outlined.LocalShipping, null, tint = if (p.delivered) MaterialTheme.colorScheme.onTertiaryContainer else MaterialTheme.colorScheme.onPrimaryContainer)
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                dayText(p).ifEmpty { p.statusText.ifEmpty { "On the way" } },
                                style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
                                color = if (delayed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                listOf(p.title, p.carrierName, if (dayText(p).isNotEmpty()) p.statusText else "").filter { it.isNotBlank() }.joinToString(" · "),
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (p.url.isNotEmpty()) {
                            Spacer(Modifier.width(8.dp))
                            FilledTonalButton(onClick = {
                                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(p.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                            }) { Text("Track") }
                        }
                    }
                    EtaHero(p, Modifier.padding(top = 10.dp), compact = true)
                    LinearProgressIndicator(
                        progress = { p.progress },
                        color = if (delayed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                        modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                    )
                }
            }
        }
    }
}
