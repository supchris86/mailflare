package com.williamsfyi.post.data

import android.net.Uri

/**
 * Email tracker blocking (Sterna, Apple Mail Privacy): removes open-tracking pixels from a message before it's shown, and
 * refuses requests to known tracking hosts even when images from the web are allowed. Reports who was tracking.
 */
object Trackers {
    /** Known open-tracking and click-analytics hosts (suffix match). */
    private val HOSTS = listOf(
        "list-manage.com", "mailchimp.com", "mcusercontent.com", "sendgrid.net", "sendgrid.com", "mandrillapp.com", "mailgun.org",
        "mailgun.net", "sparkpostmail.com", "hubspot.com", "hubspotemail.net", "hs-analytics.net", "hubspotlinks.com", "klaviyo.com",
        "klclick.com", "klclick1.com", "exacttarget.com", "e.salesforce.com", "marketingcloudapps.com", "pardot.com", "mktoresp.com",
        "mktdns.com", "constantcontact.com", "rs6.net", "createsend.com", "cmail19.com", "cmail20.com", "campaign-archive.com",
        "awstrack.me", "mailtrack.io", "mixmax.com", "streak.com", "superhuman.com", "yesware.com", "getnotify.com", "bananatag.com",
        "mailtrack.com", "intercom-mail.com", "intercom.io", "customer.io", "customeriomail.com", "braze.com", "iterable.com",
        "links.iterable.com", "emarsys.net", "omnisend.com", "sailthru.com", "sendinblue.com", "brevo.com", "sib.emarsys.net",
        "mailjet.com", "mjt.lu", "convertkit-mail.com", "ck.page", "substack.com/o/", "beehiiv.com", "activehosted.com",
        "acemlna.com", "aweber.com", "getresponse.com", "postmarkapp.com", "pstmrk.it", "eloqua.com", "en25.com", "responsys.net",
        "doubleclick.net", "google-analytics.com", "facebook.com/tr", "bat.bing.com", "linkedin.com/emimp", "nl.ads.com",
    )
    /** Path shapes that only serve to log an open. */
    private val PATHS = Regex("""(/open(ed)?(\.gif|\.png|\.aspx|\.php)?([/?]|$)|/track(ing)?/open|/pixel|/beacon|/wf/open|/e/o/|/o\.gif|/trk|/imp(ression)?[/?]|/t\.gif|/spacer\.gif|/1x1)""", RegexOption.IGNORE_CASE)
    private val IMG = Regex("""(?is)<img\b[^>]*>""")
    private val SRC = Regex("""(?is)\bsrc\s*=\s*["']?([^"'\s>]+)""")

    data class Result(val html: String, val blocked: List<String>)

    fun isTracker(url: String): Boolean {
        val u = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        val host = u.host?.lowercase() ?: return false
        val hostPath = host + (u.path ?: "")
        return HOSTS.any { h -> if ('/' in h) hostPath.endsWith(h) || hostPath.contains(h) else host == h || host.endsWith(".$h") }
    }

    private fun tiny(tag: String): Boolean {
        fun attr(n: String) = Regex("""(?is)\b$n\s*=\s*["']?(\d+)""").find(tag)?.groupValues?.get(1)?.toIntOrNull()
        val w = attr("width"); val h = attr("height")
        if ((w != null && w <= 2) && (h == null || h <= 2)) return true
        if ((h != null && h <= 2) && (w == null || w <= 2)) return true
        val style = Regex("""(?is)\bstyle\s*=\s*["']([^"']*)""").find(tag)?.groupValues?.get(1)?.lowercase().orEmpty().replace(" ", "")
        return "display:none" in style || "visibility:hidden" in style || Regex("""(width|height):[01]px""").containsMatchIn(style)
    }

    fun strip(html: String): Result {
        val blocked = mutableListOf<String>()
        val out = IMG.replace(html) { m ->
            val tag = m.value
            val src = SRC.find(tag)?.groupValues?.get(1).orEmpty()
            if (!src.startsWith("http", true)) return@replace tag
            if (isTracker(src) || tiny(tag) || PATHS.containsMatchIn(Uri.parse(src).path.orEmpty())) {
                blocked += who(src); ""
            } else tag
        }
        return Result(out, blocked)
    }

    /** A readable name for the tracker: the site's main domain. */
    fun who(url: String): String {
        val host = runCatching { Uri.parse(url).host }.getOrNull()?.lowercase() ?: return "Unknown"
        val parts = host.split('.')
        return if (parts.size >= 2) parts.takeLast(2).joinToString(".") else host
    }
}
