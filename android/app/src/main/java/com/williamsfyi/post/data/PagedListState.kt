package com.williamsfyi.post.data

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.livedata.observeAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.LiveData
import androidx.paging.PagedList

/**
 * Ltt.rs's lists come from Room as PagedList. This hands them to Compose: [get] loads around the
 * index (like a RecyclerView adapter would), and [version] changes whenever pages arrive so the
 * list recomposes.
 */
class PagedListState<T : Any>(val list: PagedList<T>?, val version: Int) {
    val size: Int get() = list?.size ?: 0
    operator fun get(index: Int): T? {
        val l = list ?: return null
        if (index !in 0 until l.size) return null
        l.loadAround(index)
        return l[index]
    }
    fun peek(index: Int): T? = list?.let { if (index in 0 until it.size) it[index] else null }
}

@Suppress("DEPRECATION")
@Composable
fun <T : Any> LiveData<PagedList<T>>.collectAsPagedState(): PagedListState<T> {
    // Tied to this LiveData: when the list being shown changes (another filter, folder or search),
    // the previous list's rows go at once instead of staying until the new one has loaded.
    val source = this
    var list by androidx.compose.runtime.remember(source) { androidx.compose.runtime.mutableStateOf(source.value) }
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    // Room hands out a new list after every change (an archive, a delete, a sync). The new list is shown once it has
    // rows where the old one was being looked at, so the screen never flashes empty placeholder rows in between.
    DisposableEffect(source, owner) {
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        var pending: PagedList<T>? = null
        var pendingCallback: PagedList.Callback? = null
        fun ready(next: PagedList<T>, prev: PagedList<T>?): Boolean {
            if (prev == null || prev.size == 0) return true
            // A sync rewrites the list's rows inside one transaction, and Room can hand out an empty list in the
            // middle of it. An empty list after a full one waits, so it doesn't flash "You're all caught up".
            if (next.size == 0) return false
            val at = ((prev.lastKey as? Int) ?: 0).coerceIn(0, next.size - 1)
            return next[at] != null
        }
        fun show(next: PagedList<T>) {
            pendingCallback?.let { cb -> pending?.removeWeakCallback(cb) }
            pending = null; pendingCallback = null
            main.removeCallbacksAndMessages(null)
            list = next
        }
        val observer = androidx.lifecycle.Observer<PagedList<T>> { next ->
            if (ready(next, list)) { show(next); return@Observer }
            pendingCallback?.let { cb -> pending?.removeWeakCallback(cb) }
            pending = next
            val cb = object : PagedList.Callback() {
                fun check() { if (pending === next && ready(next, list)) show(next) }
                override fun onChanged(position: Int, count: Int) = check()
                override fun onInserted(position: Int, count: Int) = check()
                override fun onRemoved(position: Int, count: Int) = check()
            }
            pendingCallback = cb
            next.addWeakCallback(null, cb)
            if (next.size > 0) next.loadAround(((list?.lastKey as? Int) ?: 0).coerceIn(0, next.size - 1))
            // Never wait long: show it anyway after a moment (longer for an empty list, which a full one usually follows).
            main.removeCallbacksAndMessages(null)
            main.postDelayed({ if (pending === next) show(next) }, if (next.size == 0) 1500L else 400L)
        }
        source.observe(owner, observer)
        onDispose {
            source.removeObserver(observer)
            main.removeCallbacksAndMessages(null)
            pendingCallback?.let { cb -> pending?.removeWeakCallback(cb) }
        }
    }
    var version by remember { mutableIntStateOf(0) }
    DisposableEffect(list) {
        val l = list
        val callback = object : PagedList.Callback() {
            override fun onChanged(position: Int, count: Int) { version++ }
            override fun onInserted(position: Int, count: Int) { version++ }
            override fun onRemoved(position: Int, count: Int) { version++ }
        }
        l?.addWeakCallback(null, callback)
        version++
        onDispose { l?.removeWeakCallback(callback) }
    }
    return PagedListState(list, version)
}
