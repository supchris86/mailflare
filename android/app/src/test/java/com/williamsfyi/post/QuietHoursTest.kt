package com.williamsfyi.post

import com.williamsfyi.post.push.NotifySettings
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QuietHoursTest {
    private fun m(h: Int, min: Int = 0) = h * 60 + min

    @Test fun overnightWindowWrapsPastMidnight() {
        assertTrue(NotifySettings.inWindow(m(23), m(22), m(7)))
        assertTrue(NotifySettings.inWindow(m(3), m(22), m(7)))
        assertFalse(NotifySettings.inWindow(m(7), m(22), m(7)))
        assertFalse(NotifySettings.inWindow(m(12), m(22), m(7)))
    }

    @Test fun daytimeWindow() {
        assertTrue(NotifySettings.inWindow(m(13, 30), m(13), m(14)))
        assertFalse(NotifySettings.inWindow(m(14), m(13), m(14)))
    }

    @Test fun emptyWindowIsNeverQuiet() = assertFalse(NotifySettings.inWindow(m(5), m(5), m(5)))
}
