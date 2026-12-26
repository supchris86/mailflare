package com.williamsfyi.post.data

import android.app.Application
import rs.ltt.android.repository.LttrsRepository

/** Pinned conversations (Sterna's Pin): a $pinned keyword on the server, so pins show on every device. */
object Pins {
    const val KEYWORD = "\$pinned"

    fun set(app: Application, accountId: Long, threadIds: Collection<String>, on: Boolean) {
        val repo = LttrsRepository(app, accountId)
        if (on) repo.addKeyword(threadIds, KEYWORD) else repo.removeKeyword(threadIds, KEYWORD)
    }
}
