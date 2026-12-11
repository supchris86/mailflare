package com.williamsfyi.mailflare.compose

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import rs.ltt.android.ui.model.ComposeViewModel

/**
 * Gmail's Undo send. The message waits here for a few seconds before it's handed to Ltt.rs's
 * outbox (which then sends it, even offline later). Undo brings the same draft back to edit.
 */
object UndoSend {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var job: Job? = null

    /** The draft waiting to go, or brought back by Undo. */
    var pending: ComposeViewModel? by mutableStateOf(null); private set
    var waiting by mutableStateOf(false); private set
    var sentCount by mutableStateOf(0); private set
    var error by mutableStateOf<String?>(null); private set

    fun schedule(vm: ComposeViewModel, seconds: Int) {
        job?.cancel()
        pending = vm
        if (seconds <= 0) { commit(vm); return }
        waiting = true
        job = scope.launch {
            delay(seconds * 1000L)
            commit(vm)
        }
    }

    private fun commit(vm: ComposeViewModel) {
        waiting = false
        try {
            vm.send()
            sentCount++
            pending = null
        } catch (e: IllegalStateException) {
            error = "Couldn't send. The message was kept so you can fix it."
        }
    }

    /** Stops the send; returns true when there's a draft to reopen. */
    fun undo(): Boolean {
        val running = job?.isActive == true
        job?.cancel()
        waiting = false
        return running && pending != null
    }

    fun take(): ComposeViewModel? = pending

    fun release() { if (!waiting) pending = null }

    fun clearError() { error = null }
}
