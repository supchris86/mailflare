package com.williamsfyi.post.signin

import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle

/**
 * Lets Post Calendar, Post Contacts, Post Drive and Porch sign in through Post, without the browser: they ask for a
 * one-time "Sign in with Mailflare" code bound to their own PKCE challenge, then trade it themselves for a device
 * key and session of their own. Only those apps, signed with the same key as Post, are answered; Post's own
 * credentials never leave Post.
 */
class SsoProvider : ContentProvider() {
    private val allowed = mapOf(
        "com.post.calendar" to ("post-calendar" to "com.post.calendar:/sso"),
        "com.post.contacts" to ("post-contacts" to "com.post.contacts:/sso"),
        "com.post.drive" to ("post-drive" to "com.post.drive:/sso"),
        // Porch, the packages app (Packages left Post for it).
        "com.post.porch" to ("post-porch" to "com.post.porch:/sso"),
    )

    override fun onCreate() = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
        val ctx = context ?: return null
        val caller = callingPackage ?: return null
        val pm = ctx.packageManager
        val (clientId, redirect) = allowed[caller] ?: return null
        if (pm.checkSignatures(ctx.packageName, caller) != PackageManager.SIGNATURE_MATCH) return null
        if (pm.getPackagesForUid(Binder.getCallingUid())?.contains(caller) != true) return null
        return when (method) {
            "status" -> Bundle().apply { putBoolean("signedIn", ctx.getSharedPreferences("post_sso", 0).contains("session")) }
            "grant" -> {
                val challenge = extras?.getString("codeChallenge") ?: return null
                val device = extras.getString("deviceName") ?: caller
                val r = MailflareSso.grantFor(ctx, clientId, redirect, challenge, device) ?: return null
                Bundle().apply { r.forEach { (k, v) -> putString(k, v) }; putString("redirectUri", redirect); putString("clientId", clientId) }
            }
            else -> null
        }
    }

    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<out String>?) = 0
}
