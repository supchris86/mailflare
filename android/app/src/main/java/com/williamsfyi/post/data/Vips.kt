package com.williamsfyi.post.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * VIPs (Sterna, Apple Mail): people whose mail gets its own view across all accounts and a notification that cuts
 * through (the "VIP mail" channel, high importance). Addresses, kept on this phone for every account.
 */
object Vips {
    private const val PREFS = "post_vips"
    private const val KEY = "addresses"
    private val _list = MutableStateFlow<Set<String>>(emptySet())
    private var loaded = false

    private fun load(c: Context): Set<String> {
        if (!loaded) {
            _list.value = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet(KEY, emptySet()).orEmpty()
            loaded = true
        }
        return _list.value
    }

    fun flow(c: Context): StateFlow<Set<String>> { load(c); return _list }

    @JvmStatic
    fun isVip(c: Context, address: String?): Boolean = address != null && address.lowercase() in load(c)

    fun set(c: Context, address: String, on: Boolean) {
        val next = load(c).toMutableSet().apply { if (on) add(address.lowercase()) else remove(address.lowercase()) }
        c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putStringSet(KEY, next).apply()
        _list.value = next
    }
}
