package com.williamsfyi.post.pgp

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.os.Parcel
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.openintents.openpgp.OpenPgpError
import org.openintents.openpgp.OpenPgpSignatureResult
import kotlin.coroutines.resume

/**
 * OpenKeychain through the OpenPGP API (like K-9, FairEmail and Sterna): Post hands the data to OpenKeychain, which
 * holds the keys and asks the person when it needs to (unlock a key, pick one, allow Post). Spoken directly over
 * its service binder, so no extra library.
 */
object OpenPgp {
    const val PACKAGE = "org.sufficientlysecure.keychain"
    private const val SERVICE = "org.openintents.openpgp.IOpenPgpService2"
    private const val API_VERSION = 11

    const val ACTION_GET_SIGN_KEY_ID = "org.openintents.openpgp.action.GET_SIGN_KEY_ID"
    const val ACTION_CLEARTEXT_SIGN = "org.openintents.openpgp.action.CLEARTEXT_SIGN"
    const val ACTION_SIGN_AND_ENCRYPT = "org.openintents.openpgp.action.SIGN_AND_ENCRYPT"
    const val ACTION_DECRYPT_VERIFY = "org.openintents.openpgp.action.DECRYPT_VERIFY"
    const val EXTRA_SIGN_KEY_ID = "sign_key_id"
    const val EXTRA_USER_IDS = "user_ids"
    const val EXTRA_ASCII_ARMOR = "ascii_armor"

    fun installed(c: Context) = runCatching { c.packageManager.getPackageInfo(PACKAGE, 0); true }.getOrDefault(false)

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences("post_pgp", Context.MODE_PRIVATE)
    fun enabled(c: Context, accountId: Long) = prefs(c).getBoolean("on_$accountId", false) && installed(c)
    fun setEnabled(c: Context, accountId: Long, on: Boolean) = prefs(c).edit().putBoolean("on_$accountId", on).apply()
    fun signKey(c: Context, accountId: Long): Long = prefs(c).getLong("key_$accountId", 0L)
    fun setSignKey(c: Context, accountId: Long, key: Long) = prefs(c).edit().putLong("key_$accountId", key).apply()

    sealed class Result {
        class Success(val output: ByteArray, val signature: Int?, val data: Intent) : Result()
        /** OpenKeychain needs the person (unlock, choose, allow): start [intent], then run again with its answer. */
        class NeedsUser(val intent: PendingIntent) : Result()
        class Failure(val message: String) : Result()
    }

    /** Runs one OpenPGP API call. [data] carries the action and extras; [input] is what to work on. */
    suspend fun run(c: Context, data: Intent, input: ByteArray?): Result = withContext(Dispatchers.IO) {
        val binder = runCatching { withTimeout(10_000) { bind(c.applicationContext) } }.getOrNull()
            ?: return@withContext Result.Failure("Couldn't reach OpenKeychain. Is it installed?")
        try {
            data.putExtra("api_version", API_VERSION)
            val inPipe = input?.let { bytes ->
                val (read, write) = ParcelFileDescriptor.createPipe()
                Thread { runCatching { ParcelFileDescriptor.AutoCloseOutputStream(write).use { it.write(bytes) } } }.start()
                read
            }
            val pipeId = (System.nanoTime() and 0x7fffffff).toInt()
            val outPipe = createOutputPipe(binder.second, pipeId)
            val out = java.io.ByteArrayOutputStream()
            val reader = outPipe?.let { pfd ->
                Thread { runCatching { ParcelFileDescriptor.AutoCloseInputStream(pfd).use { it.copyTo(out) } } }.apply { start() }
            }
            val result = execute(binder.second, data, inPipe, pipeId)
            inPipe?.close()
            result.setExtrasClassLoader(OpenPgp::class.java.classLoader)
            when (result.getIntExtra("result_code", 0)) {
                1 -> {
                    reader?.join(30_000)
                    val sig = runCatching { (result.getParcelableExtra<OpenPgpSignatureResult>("signature"))?.result }.getOrNull()
                    Result.Success(out.toByteArray(), sig, result)
                }
                2 -> {
                    runCatching { outPipe?.close() }
                    @Suppress("DEPRECATION")
                    val pi = result.getParcelableExtra<PendingIntent>("intent") ?: return@withContext Result.Failure("OpenKeychain asked for something Post can't show")
                    Result.NeedsUser(pi)
                }
                else -> {
                    runCatching { outPipe?.close() }
                    @Suppress("DEPRECATION")
                    val err = runCatching { result.getParcelableExtra<OpenPgpError>("error")?.message }.getOrNull()
                    Result.Failure(err?.ifBlank { null } ?: "OpenKeychain couldn't do it")
                }
            }
        } catch (e: Exception) {
            Result.Failure(e.message ?: "OpenKeychain stopped unexpectedly")
        } finally {
            runCatching { c.applicationContext.unbindService(binder.first) }
        }
    }

    private suspend fun bind(c: Context): Pair<ServiceConnection, IBinder> = suspendCancellableCoroutine { cont ->
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder) { if (cont.isActive) cont.resume(this to service) }
            override fun onServiceDisconnected(name: ComponentName?) {}
        }
        val ok = c.bindService(Intent(SERVICE).setPackage(PACKAGE), conn, Context.BIND_AUTO_CREATE)
        if (!ok) { runCatching { c.unbindService(conn) }; cont.cancel() }
        cont.invokeOnCancellation { runCatching { c.unbindService(conn) } }
    }

    // IOpenPgpService2: createOutputPipe(int) is the first call, execute(Intent, ParcelFileDescriptor, int) the second.
    private fun createOutputPipe(b: IBinder, pipeId: Int): ParcelFileDescriptor? {
        val data = Parcel.obtain(); val reply = Parcel.obtain()
        try {
            data.writeInterfaceToken(SERVICE)
            data.writeInt(pipeId)
            b.transact(IBinder.FIRST_CALL_TRANSACTION, data, reply, 0)
            reply.readException()
            return if (reply.readInt() != 0) ParcelFileDescriptor.CREATOR.createFromParcel(reply) else null
        } finally { data.recycle(); reply.recycle() }
    }

    private fun execute(b: IBinder, intent: Intent, input: ParcelFileDescriptor?, pipeId: Int): Intent {
        val data = Parcel.obtain(); val reply = Parcel.obtain()
        try {
            data.writeInterfaceToken(SERVICE)
            data.writeInt(1); intent.writeToParcel(data, 0)
            if (input != null) { data.writeInt(1); input.writeToParcel(data, 0) } else data.writeInt(0)
            data.writeInt(pipeId)
            b.transact(IBinder.FIRST_CALL_TRANSACTION + 1, data, reply, 0)
            reply.readException()
            return if (reply.readInt() != 0) Intent.CREATOR.createFromParcel(reply) else Intent()
        } finally { data.recycle(); reply.recycle() }
    }

    /** "Signed by …" for a signature result. */
    fun signatureText(code: Int?): Pair<Boolean, String>? = when (code) {
        null, -1 -> null
        1 -> true to "Signed, and the key is confirmed"
        3 -> true to "Signed (key not confirmed in OpenKeychain)"
        2 -> false to "Signed, but OpenKeychain doesn't have the sender's key"
        4 -> false to "Signed with a revoked key"
        5 -> false to "Signed with an expired key"
        6 -> false to "Signed with an insecure key"
        else -> false to "The signature doesn't match"
    }

    private val ARMOR = Regex("-----BEGIN PGP (MESSAGE|SIGNED MESSAGE)-----[\\s\\S]+?-----END PGP (MESSAGE|SIGNATURE)-----")

    /** The first inline OpenPGP block in a text, if any. */
    fun inlineBlock(text: String): String? = ARMOR.find(text)?.value
}
