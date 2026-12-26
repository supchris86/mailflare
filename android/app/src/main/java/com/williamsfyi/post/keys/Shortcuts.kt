package com.williamsfyi.post.keys

import android.view.KeyEvent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Keyboard shortcuts (Gmail's, as in Sterna and Post for Windows) for a hardware keyboard, a Chromebook or DeX. Keys a text
 * field takes never get here: MainActivity passes on only the keys nothing on screen used.
 */
enum class Shortcut(val keys: String, val what: String) {
    COMPOSE("c", "Compose"), SEARCH("/", "Search"), NEXT("j", "Next conversation"), PREVIOUS("k", "Previous conversation"),
    OPEN("o or Enter", "Open conversation"), BACK("u or Esc", "Back to the list"), ARCHIVE("e", "Archive"), DELETE("#", "Delete"),
    STAR("s", "Star or unstar"), SELECT("x", "Select conversation"), REPLY("r", "Reply"), REPLY_ALL("a", "Reply all"),
    FORWARD("f", "Forward"), UNREAD("Shift+U", "Mark unread"), READ("Shift+I", "Mark read"), INBOX("g then i", "Go to the inbox"),
    ALL_INBOXES("g then a", "All inboxes"), ATTACHMENTS("g then f", "Attachments"), HELP("?", "Keyboard shortcuts"),
}

object Shortcuts {
    val events = MutableSharedFlow<Shortcut>(extraBufferCapacity = 8)
    val help = MutableStateFlow(false)
    private var gAt = 0L

    /** From Activity.onKeyDown: true when the key was a shortcut. */
    fun onKey(code: Int, e: KeyEvent): Boolean {
        if (e.isCtrlPressed || e.isAltPressed || e.isMetaPressed || e.repeatCount > 0) return false
        val now = System.currentTimeMillis()
        val afterG = now - gAt < 1200
        val ch = e.unicodeChar.toChar()
        val s = when {
            afterG && ch == 'i' -> Shortcut.INBOX
            afterG && ch == 'a' -> Shortcut.ALL_INBOXES
            afterG && ch == 'f' -> Shortcut.ATTACHMENTS
            ch == 'g' -> { gAt = now; return true }
            ch == 'c' -> Shortcut.COMPOSE
            ch == '/' -> Shortcut.SEARCH
            ch == 'j' -> Shortcut.NEXT
            ch == 'k' -> Shortcut.PREVIOUS
            ch == 'o' || code == KeyEvent.KEYCODE_ENTER -> Shortcut.OPEN
            ch == 'u' || code == KeyEvent.KEYCODE_ESCAPE -> Shortcut.BACK
            ch == 'e' -> Shortcut.ARCHIVE
            ch == '#' || code == KeyEvent.KEYCODE_FORWARD_DEL -> Shortcut.DELETE
            ch == 's' -> Shortcut.STAR
            ch == 'x' -> Shortcut.SELECT
            ch == 'r' -> Shortcut.REPLY
            ch == 'a' -> Shortcut.REPLY_ALL
            ch == 'f' -> Shortcut.FORWARD
            ch == 'U' -> Shortcut.UNREAD
            ch == 'I' -> Shortcut.READ
            ch == '?' -> { help.value = true; return true }
            else -> null
        } ?: return false
        gAt = 0
        return events.tryEmit(s)
    }
}

/** Runs [handle] for each shortcut while this screen is shown. */
@Composable
fun OnShortcut(handle: (Shortcut) -> Unit) {
    val h by rememberUpdatedState(handle)
    LaunchedEffect(Unit) { Shortcuts.events.collect { h(it) } }
}

@Composable
fun ShortcutsHelp(onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Keyboard shortcuts") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Shortcut.entries.forEach { s ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                        Surface(shape = RoundedCornerShape(6.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest, modifier = Modifier.width(96.dp)) {
                            Text(s.keys, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
                        }
                        Text(s.what, modifier = Modifier.padding(start = 12.dp))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
    )
}
