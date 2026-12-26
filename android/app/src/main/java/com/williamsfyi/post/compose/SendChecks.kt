package com.williamsfyi.post.compose

/** Checks before sending, like Sterna's forgotten-attachment warning. */
object SendChecks {
    private val WORDS = Regex(
        "(?i)\\b(attach(ed|ing|ment|ments)?|enclos(ed|ing|ure)|see the (file|pdf|document)|find the (file|pdf|document)|" +
            "pi[eè]ce jointe|adjunt[oa]s?|anhang|angeh[äa]ngt|allegat[oi]|anexo)\\b",
    )

    /** True when the new text (not the quoted reply or forward) mentions an attachment. */
    fun mentionsAttachment(subject: String, body: String): Boolean {
        val fresh = body.lineSequence()
            .takeWhile { line ->
                val t = line.trim()
                !(t.startsWith("On ") && t.endsWith("wrote:")) && !t.startsWith("-----") && !t.startsWith("---------- Forwarded")
            }
            .filterNot { it.trimStart().startsWith(">") }
            .joinToString("\n")
        return WORDS.containsMatchIn(subject.removePrefix("Fwd:").removePrefix("Fw:")) && !subject.startsWith("Fwd", true) || WORDS.containsMatchIn(fresh)
    }
}
