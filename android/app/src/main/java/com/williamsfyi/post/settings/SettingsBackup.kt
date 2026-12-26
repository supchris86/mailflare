package com.williamsfyi.post.settings

import android.content.Context
import android.net.Uri
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.doublePreferencesKey
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import com.williamsfyi.post.data.AppPrefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Settings export and import (a small JSON file). Account links and keys stay on the phone;
 * everything else (look, swipes, reading, notifications, quiet hours) comes along.
 */
object SettingsBackup {
    private fun private(name: String) = name.startsWith("mailflare_") || name.contains("token") || name.contains("secret") || name.contains("password")

    suspend fun export(ctx: Context, uri: Uri): Int = withContext(Dispatchers.IO) {
        val prefs = AppPrefs.get(ctx).data.first().asMap()
        val out = JSONObject()
        var n = 0
        prefs.forEach { (k, v) ->
            if (private(k.name)) return@forEach
            val item = JSONObject()
            when (v) {
                is Boolean -> item.put("t", "b").put("v", v)
                is Int -> item.put("t", "i").put("v", v)
                is Long -> item.put("t", "l").put("v", v)
                is Float -> item.put("t", "f").put("v", v.toDouble())
                is Double -> item.put("t", "d").put("v", v)
                is String -> item.put("t", "s").put("v", v)
                is Set<*> -> item.put("t", "set").put("v", JSONArray(v.map { it.toString() }))
                else -> return@forEach
            }
            out.put(k.name, item); n++
        }
        val doc = JSONObject().put("app", "Post for Android").put("version", 1).put("settings", out)
        ctx.contentResolver.openOutputStream(uri, "wt")!!.use { it.write(doc.toString(2).toByteArray()) }
        n
    }

    suspend fun import(ctx: Context, uri: Uri): Int = withContext(Dispatchers.IO) {
        val text = ctx.contentResolver.openInputStream(uri)!!.use { it.readBytes().decodeToString() }
        val doc = JSONObject(text)
        require(doc.optString("app") == "Post for Android") { "That isn't a Post settings file." }
        val s = doc.getJSONObject("settings")
        var n = 0
        AppPrefs.get(ctx).edit { p ->
            s.keys().forEach { name ->
                if (private(name)) return@forEach
                val item = s.getJSONObject(name)
                when (item.optString("t")) {
                    "b" -> p[booleanPreferencesKey(name)] = item.getBoolean("v")
                    "i" -> p[intPreferencesKey(name)] = item.getInt("v")
                    "l" -> p[longPreferencesKey(name)] = item.getLong("v")
                    "f" -> p[floatPreferencesKey(name)] = item.getDouble("v").toFloat()
                    "d" -> p[doublePreferencesKey(name)] = item.getDouble("v")
                    "s" -> p[stringPreferencesKey(name)] = item.getString("v")
                    "set" -> p[stringSetPreferencesKey(name)] = item.getJSONArray("v").let { a -> (0 until a.length()).map { a.getString(it) }.toSet() }
                    else -> return@forEach
                }
                n++
            }
        }
        n
    }
}
