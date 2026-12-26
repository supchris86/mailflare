package com.williamsfyi.post.data

/**
 * Smart reply suggestions, worked out on the phone from the newest message (nothing leaves the device).
 * Short, neutral replies for the common cases: thanks, questions, plans, files, good news.
 */
object SmartReply {
    private val dayOrTime = Regex("""\b(meet|meeting|call|available|free|tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|lunch|dinner|coffee|time|schedule|\d{1,2}(:\d\d)?\s?(am|pm))\b""")

    fun suggest(text: String): List<String> {
        val t = text.lowercase().take(2000)
        return when {
            Regex("""\b(congrat|congratulations)""").containsMatchIn(t) -> listOf("Thank you so much!", "Thanks, I really appreciate it!", "Thank you!")
            Regex("""\b(thank you|thanks|thx|appreciate)\b""").containsMatchIn(t) && !t.contains("?") -> listOf("You're welcome!", "Happy to help.", "Anytime!")
            t.contains("?") && dayOrTime.containsMatchIn(t) -> listOf("That works for me.", "Sounds good, see you then.", "Can we find another time?")
            Regex("""\b(attached|attachment|enclosed|see the file|find the)\b""").containsMatchIn(t) -> listOf("Thanks, got it!", "Thanks, I'll take a look.", "Received, thank you.")
            t.contains("?") -> listOf("Yes, that works.", "Let me check and get back to you.", "Sorry, I can't.")
            Regex("""\b(sorry|apolog)""").containsMatchIn(t) -> listOf("No worries!", "That's okay, thanks for letting me know.", "No problem at all.")
            else -> listOf("Thanks!", "Got it, thanks.", "Sounds good.")
        }
    }
}
