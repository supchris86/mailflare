package com.williamsfyi.post.compose

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.FormatListBulleted
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.FormatBold
import androidx.compose.material.icons.outlined.FormatItalic
import androidx.compose.material.icons.outlined.FormatListNumbered
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.FormatStrikethrough
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp

/** Wraps the selection in marks, or puts them around the cursor. */
fun TextFieldValue.wrap(open: String, close: String = open): TextFieldValue {
    val a = selection.min; val z = selection.max
    val t = text
    // Already wrapped: take the marks off.
    if (a >= open.length && z + close.length <= t.length && t.substring(a - open.length, a) == open && t.substring(z, z + close.length) == close) {
        val n = t.removeRange(z, z + close.length).removeRange(a - open.length, a)
        return copy(text = n, selection = TextRange(a - open.length, z - open.length))
    }
    val n = t.substring(0, a) + open + t.substring(a, z) + close + t.substring(z)
    return copy(text = n, selection = if (a == z) TextRange(a + open.length) else TextRange(a + open.length, z + open.length))
}

/** Adds (or removes) a mark at the start of each selected line: "- ", "1. ", "> ". */
fun TextFieldValue.linePrefix(prefix: String, numbered: Boolean = false): TextFieldValue {
    val t = text
    val start = t.lastIndexOf('\n', (selection.min - 1).coerceAtLeast(0)).let { if (selection.min == 0) 0 else if (it < 0) 0 else it + 1 }
    val endNl = t.indexOf('\n', selection.max).let { if (it < 0) t.length else it }
    val lines = t.substring(start, endNl).split('\n')
    val marked = Regex(if (numbered) """^\d+\.\s""" else "^" + Regex.escape(prefix))
    val all = lines.all { marked.containsMatchIn(it) }
    val out = lines.mapIndexed { i, l -> if (all) l.replaceFirst(marked, "") else (if (numbered) "${i + 1}. " else prefix) + l }.joinToString("\n")
    val n = t.substring(0, start) + out + t.substring(endNl)
    return copy(text = n, selection = TextRange(start + out.length))
}

fun TextFieldValue.link(): TextFieldValue {
    val a = selection.min; val z = selection.max
    val label = text.substring(a, z).ifEmpty { "link" }
    val inserted = "[$label](https://)"
    val n = text.substring(0, a) + inserted + text.substring(z)
    val urlAt = a + label.length + 3 + "https://".length
    return copy(text = n, selection = TextRange(urlAt))
}

@Composable
fun FormatBar(value: TextFieldValue, onChange: (TextFieldValue) -> Unit, modifier: Modifier = Modifier) {
    @Composable
    fun b(icon: ImageVector, label: String, f: (TextFieldValue) -> TextFieldValue) =
        IconButton(onClick = { onChange(f(value)) }, modifier = Modifier.size(40.dp)) { Icon(icon, label, Modifier.size(20.dp)) }
    Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = modifier) {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp)) {
            b(Icons.Outlined.FormatBold, "Bold") { it.wrap("**") }
            b(Icons.Outlined.FormatItalic, "Italic") { it.wrap("*") }
            b(Icons.Outlined.FormatStrikethrough, "Strikethrough") { it.wrap("~~") }
            b(Icons.AutoMirrored.Outlined.FormatListBulleted, "Bulleted list") { it.linePrefix("- ") }
            b(Icons.Outlined.FormatListNumbered, "Numbered list") { it.linePrefix("", numbered = true) }
            b(Icons.Outlined.FormatQuote, "Quote") { it.linePrefix("> ") }
            b(Icons.Outlined.Link, "Link") { it.link() }
            b(Icons.Outlined.Code, "Code") { it.wrap("`") }
        }
    }
}
