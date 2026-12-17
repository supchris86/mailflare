package com.williamsfyi.contacts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Post Contacts: reading and writing vCards, keeping what it doesn't show. */
@RunWith(RobolectricTestRunner::class)
class ContactMappingTest {
    // ---------------------------------------------------------------------------------------------
    // vCard
    // ---------------------------------------------------------------------------------------------

    private val card = """
        BEGIN:VCARD
        VERSION:3.0
        UID:c-1
        FN:Sarah Williams
        N:Williams;Sarah;;;
        EMAIL;TYPE=INTERNET;TYPE=HOME:sarah@example.com
        item1.TEL:+1 555 0100
        item1.X-ABLabel:Grandma's
        TEL;TYPE=CELL:+1 555 0101
        ADR;TYPE=HOME:;;1 Main St;Kansas City;MO;64105;USA
        BDAY:1988-04-05
        PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ
        X-SOCIALPROFILE:twitter:sarah
        END:VCARD
    """.trimIndent()

    @Test fun readsAndWritesContacts() {
        val c = ContactMapping.read(card)!!
        assertEquals("Sarah Williams", c.displayName)
        assertEquals("Sarah", c.given)
        assertEquals("Williams", c.family)
        assertEquals(ContactMapping.EMAIL_HOME, c.emails.single().type)
        assertEquals("Grandma's", c.phones[0].label)
        assertEquals(ContactMapping.PHONE_CUSTOM, c.phones[0].type)
        assertEquals(ContactMapping.PHONE_MOBILE, c.phones[1].type)
        assertEquals("Kansas City", c.addresses.single().value.city)
        assertEquals("1988-04-05", c.birthday)
        assertNotNull(c.photo)

        val out = ContactMapping.write(c.copy(nickname = "Sare", phones = c.phones.drop(1)), card)
        assertTrue(out.contains("NICKNAME:Sare"))
        assertTrue("other properties stay", out.contains("X-SOCIALPROFILE:twitter:sarah"))
        assertTrue("the server's photo stays", out.contains("PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ"))
        assertFalse("a removed number goes, with its label", out.contains("Grandma"))
        assertTrue(out.contains("TEL;TYPE=CELL:+1 555 0101"))
        assertTrue(out.startsWith("BEGIN:VCARD\r\nVERSION:3.0"))
        assertEquals("--04-05", ContactMapping.birthday("--0405"))
    }

}
