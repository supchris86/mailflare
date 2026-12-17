package com.williamsfyi.calendar.dav

import android.content.Context
import java.io.File
import java.security.MessageDigest

/**
 * The server's copy of each event and contact, as Post Calendar last read or wrote it, kept in its's own
 * storage. When the phone changes one, it edits this copy (not a new file), so properties Post Calendar
 * doesn't show (attachments, video-call links, extra alarms, categories) survive the round trip.
 */
class RawStore(context: Context, account: String) {
    private val dir = File(context.noBackupFilesDir, "dav/" + hash(account).take(24)).apply { mkdirs() }

    private fun file(key: String) = File(dir, hash(key))

    fun get(key: String): String? = file(key).takeIf { it.exists() }?.readText()
    fun put(key: String, text: String) { file(key).writeText(text) }
    fun delete(key: String) { file(key).delete() }

    companion object {
        fun hash(s: String): String = MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

        /** Forgets every copy kept for an account (it was removed). */
        fun clear(context: Context, account: String) { File(context.noBackupFilesDir, "dav/" + hash(account).take(24)).deleteRecursively() }
    }
}
