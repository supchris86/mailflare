package com.williamsfyi.mailflare.data

import com.google.common.util.concurrent.FutureCallback
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import java.util.concurrent.ExecutionException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/** Waits for one of Ltt.rs's Guava futures without blocking a thread. */
suspend fun <T> ListenableFuture<T>.await(): T = suspendCancellableCoroutine { cont ->
    Futures.addCallback(this, object : FutureCallback<T> {
        override fun onSuccess(result: T) = cont.resume(result)
        override fun onFailure(t: Throwable) =
            cont.resumeWithException(if (t is ExecutionException && t.cause != null) t.cause!! else t)
    }, MoreExecutors.directExecutor())
    cont.invokeOnCancellation { cancel(true) }
}
