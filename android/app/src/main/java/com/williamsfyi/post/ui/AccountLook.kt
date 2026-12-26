package com.williamsfyi.post.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Each account's own colour and photo (like Sterna): chosen in Settings, kept inside Post (the photo is a small copy
 * in Post's own storage), shown in the drawer, Settings and that account's notifications.
 */
object AccountLook {
    /** Colours to pick from. */
    val colors = listOf(0xFF1E88E5, 0xFF43A047, 0xFFE53935, 0xFFFB8C00, 0xFF8E24AA, 0xFF00897B, 0xFFD81B60, 0xFF6D4C41, 0xFF546E7A, 0xFFFDD835).map { it.toInt() }

    /** Bumped on every change, so avatars redraw. */
    val version = MutableStateFlow(0)

    private fun prefs(c: Context) = c.getSharedPreferences("post_account_look", Context.MODE_PRIVATE)
    private fun photoFile(c: Context, id: Long) = File(File(c.filesDir, "account-photos").apply { mkdirs() }, "$id.jpg")
    private val bitmaps = HashMap<Long, Pair<Long, Bitmap?>>()

    @JvmStatic
    fun color(c: Context, id: Long): Int? = prefs(c).getInt("color_$id", 0).takeIf { it != 0 }

    fun setColor(c: Context, id: Long, color: Int?) {
        prefs(c).edit().apply { if (color == null) remove("color_$id") else putInt("color_$id", color) }.apply()
        version.value++
    }

    fun photo(c: Context, id: Long): Bitmap? {
        val f = photoFile(c, id)
        if (!f.exists()) return null
        val stamp = f.lastModified()
        synchronized(bitmaps) { bitmaps[id]?.takeIf { it.first == stamp }?.let { return it.second } }
        val b = runCatching { BitmapFactory.decodeFile(f.path) }.getOrNull()
        synchronized(bitmaps) { bitmaps[id] = stamp to b }
        return b
    }

    /** Copies the picked picture into Post, cropped square and shrunk to 256 px. */
    fun setPhoto(c: Context, id: Long, uri: Uri?) {
        val f = photoFile(c, id)
        if (uri == null) { f.delete() } else {
            val src = c.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) } ?: return
            val side = minOf(src.width, src.height)
            val square = Bitmap.createBitmap(src, (src.width - side) / 2, (src.height - side) / 2, side, side)
            val small = Bitmap.createScaledBitmap(square, 256, 256, true)
            f.outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 88, it) }
        }
        version.value++
    }
}

/** An account's picture: its photo, or its initial on its colour (or the usual colour when none is chosen). */
@Composable
fun AccountAvatar(accountId: Long?, name: String?, size: Dp = 40.dp, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val v by AccountLook.version.collectAsState()
    if (accountId == null) { Avatar(name, name, size = size, modifier = modifier); return }
    val photo = remember(accountId, v) { AccountLook.photo(context, accountId) }
    val color = remember(accountId, v) { AccountLook.color(context, accountId) }
    when {
        photo != null -> Image(photo.asImageBitmap(), name, contentScale = ContentScale.Crop, modifier = modifier.size(size).clip(CircleShape))
        color != null -> {
            val c = Color(color)
            val initial = name?.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?"
            Box(modifier.size(size).clip(CircleShape).background(c), contentAlignment = Alignment.Center) {
                Text(initial, color = if (c.luminance() > 0.4f) Color(0xFF101A1C) else Color.White, fontWeight = FontWeight.Medium, fontSize = (size.value * 0.42f).sp)
            }
        }
        else -> Avatar(name, name, size = size, modifier = modifier)
    }
}
