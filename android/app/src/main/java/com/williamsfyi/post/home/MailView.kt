package com.williamsfyi.post.home

import rs.ltt.jmap.common.entity.Role
import rs.ltt.jmap.mua.util.KeywordLabel

/** What the list is showing: a folder (null id = the inbox), a keyword view like Starred, or a search. */
sealed interface MailView {
    val title: String
    val role: Role?
    data class Mailbox(val id: String?, override val title: String, override val role: Role?) : MailView
    data class Keyword(val label: KeywordLabel) : MailView {
        override val title: String get() = if (label.role == Role.FLAGGED) "Starred" else label.name
        override val role: Role? get() = label.role
    }
    /** Every unread conversation, whatever folder or label (except Trash and Spam), like Sterna's Unread view. */
    data object Unread : MailView {
        override val title: String get() = "Unread"
        override val role: Role? get() = null
    }
    data class Search(val term: String) : MailView {
        override val title: String get() = term
        override val role: Role? get() = null
    }

    companion object {
        val Inbox = Mailbox(null, "Inbox", Role.INBOX)
    }
}

/** Asks the home screen to show a view (from a widget or a notification). */
object HomeRequests {
    val view = androidx.compose.runtime.mutableStateOf<MailView?>(null)
}
