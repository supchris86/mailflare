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
    DisposableEffect(source, owner) {
        val observer = androidx.lifecycle.Observer<PagedList<T>> { list = it }
        source.observe(owner, observer)
        onDispose { source.removeObserver(observer) }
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
