package com.williamsfyi.post

import com.williamsfyi.post.ui.PreviewText
import org.junit.Assert.assertEquals
import org.junit.Test

class PreviewTextTest {
    @Test fun plainTextIsKept() {
        assertEquals("Hi Chris, Thanks, The Facebook team", PreviewText.clean("Hi Chris,\n Thanks,  The Facebook team"))
        assertEquals("Order total < \$25 & free", PreviewText.clean("Order total < \$25 & free"))
    }

    @Test fun rawHtmlPreviewsBecomeTextOrNothing() {
        // eBay: a doctype and a tracking comment, cut off at 256 characters.
        assertEquals("", PreviewText.clean("<!DOCTYPE html> <!--d5cae089-e24a-45f1-9c1b-0a7e4f2c11aa--> <html lang=\"en\"><head><meta charset=\"utf-8\"><style>body{margin:0}"))
        // Reddit and August: an XHTML doctype and the start of the head.
        assertEquals("", PreviewText.clean("<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\"> <html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>Reddit</title>"))
        // Body text after the head survives, with entities decoded.
        assertEquals("Your package is out for delivery & arrives today.",
            PreviewText.clean("<!DOCTYPE html><html><head><style>p{}</style></head><body><p>Your package is <b>out for delivery</b> &amp; arrives&nbsp;today.</p>"))
        assertEquals("It’s here — 50% off", PreviewText.clean("<div>It&rsquo;s here &mdash; 50&#37; off</div>"))
    }
}
