package com.williamsfyi.post

import com.google.gson.JsonParser
import com.williamsfyi.post.packages.Packages
import com.williamsfyi.post.packages.dayText
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PackagesTest {
    private val today = LocalDate.now().atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli()

    private fun parse(json: String) = Packages.parse(JsonParser.parseString(json).asJsonObject)

    @Test
    fun readsTheWorkersList() {
        val list = parse("""{"scannedAt":1,"packages":[
            {"id":"ups:1Z9","carrier":"ups","carrierName":"UPS","number":"1Z9","title":"Headphones","status":"out_for_delivery","statusText":"Out for delivery","eta":null,"updated":5,"events":[{"at":5,"status":"out_for_delivery","text":"Out for delivery: Headphones"}],"url":"https://ups.example/1Z9"},
            {"id":"usps:94","carrier":"usps","carrierName":"USPS","number":"94","title":"","status":"in_transit","statusText":"On the way","eta":$today,"updated":4},
            {"id":"fedex:12","carrier":"fedex","carrierName":"FedEx","number":"12","title":"Shoes","status":"delivered","statusText":"Delivered","archived":true,"updated":3}
        ]}""")
        assertEquals(3, list.size)
        assertEquals("Headphones", list[0].title)
        assertEquals(1, list[0].events.size)
        assertTrue(list[0].arrivingToday)
        assertEquals("Package", list[1].title)
        assertTrue("an ETA of today counts as arriving today", list[1].arrivingToday)
        assertEquals("Arriving today", dayText(list[1]))
        assertTrue(list[2].archived)
        assertFalse(list[2].arrivingToday)
    }

    @Test
    fun notificationWording() {
        assertEquals("Out for delivery" to "Headphones · arriving today · UPS", Packages.alert("out_for_delivery", "Headphones", "UPS"))
        assertEquals("Delivered" to "Book was delivered", Packages.alert("delivered", "Book", ""))
        assertEquals("Package delayed", Packages.alert("exception", "Shoes", "FedEx")!!.first)
        assertNull(Packages.alert("in_transit", "Book", "USPS"))
    }
}
