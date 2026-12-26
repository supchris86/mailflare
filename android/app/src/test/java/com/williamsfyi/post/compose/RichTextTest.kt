package com.williamsfyi.post.compose

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RichTextTest {
    @Test
    fun formatting() {
        assertFalse(RichText.hasFormatting("Hi Sarah,\nsee you at 5.\n\n-- \nChris"))
        assertTrue(RichText.hasFormatting("This is **important**"))
        val html = RichText.toHtml("Hi **there** and *you*\n- one\n- two\n[site](https://example.com) <x>\n> quoted")
        assertTrue(html, html.contains("<b>there</b>") && html.contains("<i>you</i>"))
        assertTrue(html, html.contains("<ul><li>one</li><li>two</li></ul>"))
        assertTrue(html, html.contains("<a href=\"https://example.com\">site</a>") && html.contains("&lt;x&gt;"))
        assertTrue(html, html.contains("<blockquote"))
        assertEquals("Hi there and you\nsite (https://example.com)", RichText.toPlain("Hi **there** and *you*\n[site](https://example.com)"))
        assertFalse(RichText.toHtml("snake_case_name").contains("<i>"))
    }
}
