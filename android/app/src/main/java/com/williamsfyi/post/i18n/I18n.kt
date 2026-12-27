package com.williamsfyi.post.i18n

import android.content.Context
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Post in other languages. Post's screens are written in English; each phrase is looked up in a table for the phone's
 * (or Post's own, Android 13+) language, in assets/i18n: keys.json lists the English phrases, <lang>.tsv the
 * translations by number. Phrases with values in them ("{0} archived") match whatever fills the gap. A phrase with no
 * translation stays in English.
 */
object I18n {
    val LANGUAGES = listOf("es", "fr", "de", "it", "pt", "zh", "ja", "ko", "ar", "ru", "hi")

    private lateinit var app: Context
    private class Table(val exact: Map<String, String>, val patterns: List<Pair<Regex, String>>)
    private val tables = ConcurrentHashMap<String, Table>()
    private val cache = ConcurrentHashMap<String, String>()
    @Volatile private var cachedFor = ""

    fun init(c: Context) { app = c.applicationContext }

    private fun language(): String {
        val l = Locale.getDefault().language
        return if (l in LANGUAGES) l else ""
    }

    private fun load(lang: String): Table = tables.getOrPut(lang) {
        runCatching {
            val keys = org.json.JSONArray(app.assets.open("i18n/keys.json").bufferedReader().readText())
            val exact = HashMap<String, String>(keys.length() * 2)
            val patterns = ArrayList<Pair<Regex, String>>()
            app.assets.open("i18n/$lang.tsv").bufferedReader().forEachLine { line ->
                val tab = line.indexOf('\t')
                if (tab <= 0) return@forEachLine
                val i = line.substring(0, tab).toIntOrNull() ?: return@forEachLine
                if (i !in 0 until keys.length()) return@forEachLine
                val en = keys.getString(i)
                val tr = line.substring(tab + 1).replace("\\n", "\n")
                if (tr.isEmpty()) return@forEachLine
                if (Regex("""\{\d}""").containsMatchIn(en)) {
                    // "{0} archived" matches "3 archived" (and longer values).
                    val rx = Regex.escape(en).replace(Regex("""\{(\d)}""")) { "\\E(?<g${it.groupValues[1]}>.*?)\\Q" }
                    patterns += Regex("^$rx$", RegexOption.DOT_MATCHES_ALL) to tr
                } else exact[en] = tr
            }
            Table(exact, patterns.sortedByDescending { it.first.pattern.length })
        }.getOrElse { Table(emptyMap(), emptyList()) }
    }

    /** The phrase in the current language (English when there's no translation). */
    @JvmStatic
    fun tr(s: String): String {
        if (!::app.isInitialized || s.isEmpty()) return s
        val lang = language()
        if (lang.isEmpty()) return s
        if (cachedFor != lang) { cache.clear(); cachedFor = lang }
        cache[s]?.let { return it }
        val t = load(lang)
        val out = t.exact[s] ?: t.patterns.firstNotNullOfOrNull { (rx, tr) ->
            rx.matchEntire(s)?.let { m ->
                Regex("""\{(\d)}""").replace(tr) { g -> runCatching { m.groups["g${g.groupValues[1]}"]?.value }.getOrNull().orEmpty() }
            }
        } ?: s
        if (cache.size < 4000) cache[s] = out
        return out
    }
}
