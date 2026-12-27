package com.williamsfyi.post.packages

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.williamsfyi.post.i18n.I18n
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

enum class EtaTone { SOON, TODAY, LATE, DELIVERED }

/** The ETA as the card's headline: "Arriving / Tomorrow / Dec 28 · in 2 days", or when it was delivered. */
data class EtaInfo(val tone: EtaTone, val kicker: String, val big: String, val low: String, val day: LocalDate, val live: Boolean = false)

fun etaInfo(p: Pkg): EtaInfo? {
    val loc = Locale.getDefault()
    val today = LocalDate.now()
    fun weekday(d: LocalDate) = d.dayOfWeek.getDisplayName(TextStyle.FULL, loc).replaceFirstChar { it.titlecase(loc) }
    fun long(d: LocalDate) = d.format(DateTimeFormatter.ofPattern("EEEE, MMMM d", loc)).replaceFirstChar { it.titlecase(loc) }
    fun short(d: LocalDate) = d.format(DateTimeFormatter.ofPattern("MMM d", loc))
    val t = I18n::tr
    if (p.delivered) {
        val d = Instant.ofEpochMilli(p.deliveredAt ?: p.updated).atZone(ZoneId.systemDefault()).toLocalDate()
        val n = ChronoUnit.DAYS.between(today, d)
        val big = when { n == 0L -> t("Today"); n == -1L -> t("Yesterday"); n > -7 -> weekday(d); else -> short(d) }
        return EtaInfo(EtaTone.DELIVERED, t("Delivered"), big, long(d), d)
    }
    if (p.status == "out_for_delivery") return EtaInfo(EtaTone.TODAY, t("Arriving"), t("Today"), t("Out for delivery"), today, live = true)
    val eta = p.eta ?: return null
    val d = etaDay(eta)
    val k = ChronoUnit.DAYS.between(today, d)
    return when {
        k < 0 -> EtaInfo(EtaTone.LATE, t("Was expected"), short(d), if (p.status == "exception") p.statusText.ifBlank { t("There's a delay") } else t("Running late"), d)
        k == 0L -> EtaInfo(EtaTone.TODAY, t("Arriving"), t("Today"), long(d), d)
        else -> EtaInfo(
            EtaTone.SOON, t("Arriving"),
            when { k == 1L -> t("Tomorrow"); k < 7 -> weekday(d); else -> short(d) },
            (if (k < 7) short(d) else weekday(d)) + " · " + t("in $k day${if (k == 1L) "" else "s"}"), d,
        )
    }
}

/** A calendar tile and the day in large type, on a soft gradient. */
@Composable
fun EtaHero(p: Pkg, modifier: Modifier = Modifier, compact: Boolean = false) {
    val e = etaInfo(p) ?: return
    val cs = MaterialTheme.colorScheme
    val green = if (cs.surface.red < 0.5f) Color(0xFF81C995) else Color(0xFF188038)
    val accent = when (e.tone) { EtaTone.LATE -> cs.error; EtaTone.DELIVERED -> green; else -> cs.primary }
    val onAccent = when (e.tone) { EtaTone.LATE -> cs.onError; EtaTone.DELIVERED -> if (cs.surface.red < 0.5f) Color(0xFF0B2E14) else Color.White; else -> cs.onPrimary }
    val loc = Locale.getDefault()
    Box(
        modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp))
            .background(Brush.linearGradient(listOf(accent.copy(alpha = 0.16f), accent.copy(alpha = 0.04f))))
            .padding(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Surface(shape = RoundedCornerShape(14.dp), color = cs.surfaceContainerLowest, shadowElevation = 3.dp, modifier = Modifier.width(if (compact) 60.dp else 68.dp)) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        e.day.month.getDisplayName(TextStyle.SHORT, loc).uppercase(loc).trimEnd('.'),
                        color = onAccent, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.3.sp,
                        modifier = Modifier.fillMaxWidth().background(accent).padding(vertical = 3.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                    Text("${e.day.dayOfMonth}", fontSize = if (compact) 26.sp else 32.sp, fontWeight = FontWeight.Bold, lineHeight = 34.sp, modifier = Modifier.padding(top = 2.dp))
                    Text(
                        e.day.dayOfWeek.getDisplayName(TextStyle.SHORT, loc).uppercase(loc).trimEnd('.'),
                        fontSize = 11.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.9.sp, color = cs.onSurfaceVariant, modifier = Modifier.padding(bottom = 6.dp),
                    )
                }
            }
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (e.live) { LiveDot(accent); Spacer(Modifier.width(6.dp)) }
                    Text(e.kicker.uppercase(loc), color = accent, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.7.sp, maxLines = 1)
                }
                Text(
                    e.big, fontSize = if (compact) 30.sp else 38.sp, lineHeight = if (compact) 34.sp else 42.sp, fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.5).sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Text(e.low, style = MaterialTheme.typography.bodyMedium, color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** Out for delivery: a softly pulsing dot. */
@Composable
private fun LiveDot(color: Color) {
    val pulse = rememberInfiniteTransition(label = "live")
    val ring by pulse.animateFloat(1f, 2.4f, infiniteRepeatable(tween(1400), RepeatMode.Restart), label = "ring")
    Box(Modifier.size(8.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(8.dp).scale(ring).alpha(((2.4f - ring) / 1.4f).coerceIn(0f, 1f) * 0.5f).clip(CircleShape).background(color))
        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
    }
}
