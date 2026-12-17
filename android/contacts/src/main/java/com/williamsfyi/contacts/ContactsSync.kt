package com.williamsfyi.contacts

import android.accounts.Account
import android.content.ContentProviderClient
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Event
import android.provider.ContactsContract.CommonDataKinds.Nickname
import android.provider.ContactsContract.CommonDataKinds.Note
import android.provider.ContactsContract.CommonDataKinds.Organization
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.Photo
import android.provider.ContactsContract.CommonDataKinds.StructuredName
import android.provider.ContactsContract.CommonDataKinds.StructuredPostal
import android.provider.ContactsContract.CommonDataKinds.Website
import android.provider.ContactsContract.Data
import android.provider.ContactsContract.RawContacts
import android.util.Log
import com.williamsfyi.davsync.DavAuthException
import com.williamsfyi.davsync.DavClient
import com.williamsfyi.davsync.DavCollection
import com.williamsfyi.davsync.DavException
import com.williamsfyi.davsync.DavSyncTokenException
import com.williamsfyi.davsync.RawStore
import com.williamsfyi.davsync.SyncStats
import com.williamsfyi.davsync.SyncTokens
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Two-way sync between the server's address books (CardDAV) and Android's contacts, for the Post Calendar
 * account. Each contact's source id is its full address on the server, so several address books
 * can share the account.
 */
class ContactsSync(
    context: Context,
    private val account: Account,
    private val provider: ContentProviderClient,
    private val dav: DavClient,
    private val origin: HttpUrl,
    private val tokens: SyncTokens,
    private val stats: SyncStats = SyncStats(),
) {
    private val store = RawStore(context, account.name)
    private val TAG = "PostContactsSync"

    private fun Uri.asSyncAdapter(): Uri = buildUpon()
        .appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true")
        .appendQueryParameter(RawContacts.ACCOUNT_NAME, account.name)
        .appendQueryParameter(RawContacts.ACCOUNT_TYPE, account.type)
        .build()

    private val rawUri get() = RawContacts.CONTENT_URI.asSyncAdapter()
    /** Only this account's contacts (never another account's, such as Google's). */
    private val mine = "${RawContacts.ACCOUNT_NAME}=? AND ${RawContacts.ACCOUNT_TYPE}=?"
    private fun mineArgs(vararg more: String) = arrayOf(account.name, account.type, *more)
    private val dataUri get() = Data.CONTENT_URI.asSyncAdapter()

    fun sync() {
        makeVisible()
        val home = dav.homeSet(origin, DavClient.Kind.CONTACTS)
        val books = dav.collections(home, DavClient.Kind.CONTACTS)
        for ((i, book) in books.withIndex()) {
            try {
                syncBook(book, first = i == 0)
            } catch (e: DavAuthException) {
                throw e
            } catch (e: DavException) {
                Log.w(TAG, "Address book ${book.name}: ${e.message}")
                stats.errors++
                if (e.code == 0) throw e
            }
        }
    }

    /** Contacts in an account without groups only show when the account says so. */
    private fun makeVisible() {
        val settings = ContactsContract.Settings.CONTENT_URI.asSyncAdapter()
        val v = ContentValues().apply {
            put(ContactsContract.Settings.ACCOUNT_NAME, account.name)
            put(ContactsContract.Settings.ACCOUNT_TYPE, account.type)
            put(ContactsContract.Settings.UNGROUPED_VISIBLE, 1)
            put(ContactsContract.Settings.SHOULD_SYNC, 1)
        }
        runCatching { provider.insert(settings, v) }
    }

    private fun sourceId(book: DavCollection, name: String) = book.url.resolve(name).toString()
    private fun tokenKey(book: DavCollection) = "cardTok:" + book.url

    private fun syncBook(book: DavCollection, first: Boolean) {
        val refetch = mutableSetOf<String>()
        if (!book.readOnly) {
            uploadDeletions(book)
            refetch += uploadChanges(book, first)
        }
        var token = tokens.get(tokenKey(book))
        var done = false
        if (token != null) {
            try {
                var rounds = 0
                do {
                    val ch = dav.changes(book.url, token!!)
                    remove(book, ch.removed)
                    download(book, ch.changed.keys + refetch.filter { it !in ch.removed })
                    refetch.clear()
                    if (ch.token != null) { token = ch.token; tokens.set(tokenKey(book), token) }
                    rounds++
                } while (ch.more && rounds < 20)
                done = true
            } catch (e: DavSyncTokenException) {
                Log.i(TAG, "Sync position forgotten for ${book.name}; listing it again")
            }
        }
        if (!done) {
            val (position, _) = dav.position(book.url)
            val remote = dav.etags(book.url)
            val local = localEtags(book)
            remove(book, local.keys - remote.keys)
            download(book, remote.filter { (name, etag) -> etag == null || local[name] != etag || name in refetch }.keys)
            tokens.set(tokenKey(book), position)
        }
    }

    /** name → ETag of this address book's contacts on the phone. */
    private fun localEtags(book: DavCollection): Map<String, String?> {
        val out = mutableMapOf<String, String?>()
        val prefix = book.url.toString()
        provider.query(rawUri, arrayOf(RawContacts.SOURCE_ID, RawContacts.SYNC1), "$mine AND ${RawContacts.SOURCE_ID} LIKE ? AND ${RawContacts.DELETED}=0", mineArgs("$prefix%"), null)?.use { c ->
            while (c.moveToNext()) {
                val url = c.getString(0)?.toHttpUrlOrNull() ?: continue
                dav.memberName(book.url, url)?.let { out[it] = c.getString(1) }
            }
        }
        return out
    }

    private fun rawId(sourceId: String): Long? =
        provider.query(rawUri, arrayOf(RawContacts._ID), "$mine AND ${RawContacts.SOURCE_ID}=?", mineArgs(sourceId), null)?.use { c -> if (c.moveToFirst()) c.getLong(0) else null }

    private fun remove(book: DavCollection, names: Collection<String>) {
        for (name in names) {
            val src = sourceId(book, name)
            provider.delete(rawUri, "$mine AND ${RawContacts.SOURCE_ID}=?", mineArgs(src))
            store.delete(src)
            stats.deleted++
        }
    }

    private fun download(book: DavCollection, names: Collection<String>) {
        if (names.isEmpty()) return
        val got = dav.multiget(book.url, DavClient.Kind.CONTACTS, names)
        for ((name, pair) in got) {
            val (vcf, etag) = pair
            try {
                val c = ContactMapping.read(vcf) ?: continue
                val src = sourceId(book, name)
                store.put(src, vcf)
                save(src, etag, c)
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't save $name: ${e.message}")
                stats.errors++
            }
        }
        remove(book, names.filter { it !in got })
    }

    /** Writes one contact: its raw contact (made if new) and all its data rows. */
    private fun save(src: String, etag: String?, c: ContactData) {
        val ops = ArrayList<ContentProviderOperation>()
        val existing = rawId(src)
        val back: Int
        if (existing == null) {
            ops += ContentProviderOperation.newInsert(rawUri)
                .withValue(RawContacts.ACCOUNT_NAME, account.name)
                .withValue(RawContacts.ACCOUNT_TYPE, account.type)
                .withValue(RawContacts.SOURCE_ID, src)
                .withValue(RawContacts.SYNC1, etag)
                .withValue(RawContacts.SYNC2, c.uid)
                .withValue(RawContacts.DIRTY, 0)
                .build()
            back = 0
            stats.inserted++
        } else {
            ops += ContentProviderOperation.newUpdate(ContentUris.withAppendedId(rawUri, existing))
                .withValue(RawContacts.SYNC1, etag).withValue(RawContacts.SYNC2, c.uid).withValue(RawContacts.DIRTY, 0).build()
            ops += ContentProviderOperation.newDelete(dataUri).withSelection("${Data.RAW_CONTACT_ID}=?", arrayOf(existing.toString())).build()
            back = -1
            stats.updated++
        }
        fun row(mime: String, vararg values: Pair<String, Any?>) {
            val b = ContentProviderOperation.newInsert(dataUri)
            if (back >= 0) b.withValueBackReference(Data.RAW_CONTACT_ID, back) else b.withValue(Data.RAW_CONTACT_ID, existing)
            b.withValue(Data.MIMETYPE, mime)
            for ((k, v) in values) b.withValue(k, v)
            ops += b.build()
        }
        row(StructuredName.CONTENT_ITEM_TYPE,
            StructuredName.DISPLAY_NAME to c.displayName, StructuredName.GIVEN_NAME to c.given, StructuredName.FAMILY_NAME to c.family,
            StructuredName.MIDDLE_NAME to c.middle, StructuredName.PREFIX to c.prefix, StructuredName.SUFFIX to c.suffix)
        c.nickname?.let { row(Nickname.CONTENT_ITEM_TYPE, Nickname.NAME to it) }
        for (e in c.emails) row(Email.CONTENT_ITEM_TYPE, Email.ADDRESS to e.value, Email.TYPE to e.type, Email.LABEL to e.label)
        for (p in c.phones) row(Phone.CONTENT_ITEM_TYPE, Phone.NUMBER to p.value, Phone.TYPE to p.type, Phone.LABEL to p.label)
        for (a in c.addresses) row(StructuredPostal.CONTENT_ITEM_TYPE,
            StructuredPostal.STREET to a.value.street, StructuredPostal.POBOX to a.value.poBox, StructuredPostal.CITY to a.value.city,
            StructuredPostal.REGION to a.value.region, StructuredPostal.POSTCODE to a.value.postcode, StructuredPostal.COUNTRY to a.value.country,
            StructuredPostal.TYPE to a.type, StructuredPostal.LABEL to a.label)
        if (c.company != null || c.jobTitle != null) row(Organization.CONTENT_ITEM_TYPE, Organization.COMPANY to c.company, Organization.TITLE to c.jobTitle, Organization.TYPE to Organization.TYPE_WORK)
        c.note?.let { row(Note.CONTENT_ITEM_TYPE, Note.NOTE to it) }
        c.birthday?.let { row(Event.CONTENT_ITEM_TYPE, Event.START_DATE to it, Event.TYPE to Event.TYPE_BIRTHDAY) }
        for (w in c.websites) row(Website.CONTENT_ITEM_TYPE, Website.URL to w, Website.TYPE to Website.TYPE_HOMEPAGE)
        c.photo?.let { row(Photo.CONTENT_ITEM_TYPE, Photo.PHOTO to it) }
        provider.applyBatch(ops)
    }

    // ---------------------------------------------------------------------------------------------
    // Local changes going up
    // ---------------------------------------------------------------------------------------------

    private fun uploadDeletions(book: DavCollection) {
        val prefix = book.url.toString()
        provider.query(rawUri, arrayOf(RawContacts._ID, RawContacts.SOURCE_ID, RawContacts.SYNC1), "$mine AND ${RawContacts.DELETED}=1", mineArgs(), null)?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val src = c.getString(1)
                if (src != null) {
                    if (!src.startsWith(prefix)) continue
                    val res = dav.delete(src.toHttpUrlOrNull() ?: continue, c.getString(2))
                    if (res.code !in 200..299 && res.code != 404 && res.code != 410 && res.code != 412) { stats.errors++; continue }
                    store.delete(src)
                }
                provider.delete(ContentUris.withAppendedId(rawUri, id), null, null)
                stats.deleted++
            }
        }
    }

    private fun uploadChanges(book: DavCollection, first: Boolean): Set<String> {
        val prefix = book.url.toString()
        val conflicts = mutableSetOf<String>()
        val rows = mutableListOf<Triple<Long, String?, String?>>()
        provider.query(rawUri, arrayOf(RawContacts._ID, RawContacts.SOURCE_ID, RawContacts.SYNC1), "$mine AND ${RawContacts.DIRTY}=1 AND ${RawContacts.DELETED}=0", mineArgs(), null)?.use { c ->
            while (c.moveToNext()) rows += Triple(c.getLong(0), c.getString(1), c.getString(2))
        }
        for ((id, src, etag) in rows) {
            if (src != null && !src.startsWith(prefix)) continue
            // A contact made on the phone goes to the first address book (Mailflare has one).
            if (src == null && !first) continue
            try {
                val data = readContact(id)
                val name = src?.toHttpUrlOrNull()?.let { dav.memberName(book.url, it) } ?: newName(data.uid)
                val target = sourceId(book, name)
                val uid = data.uid ?: name.removeSuffix(".vcf")
                val vcf = ContactMapping.write(data.copy(uid = uid), store.get(target))
                val res = if (src != null) dav.put(target.toHttpUrlOrNull()!!, vcf, DavClient.VCF, ifMatch = etag)
                          else dav.put(target.toHttpUrlOrNull()!!, vcf, DavClient.VCF, ifNoneMatch = true)
                when {
                    res.code in 200..299 -> {
                        store.put(target, vcf)
                        provider.update(ContentUris.withAppendedId(rawUri, id), ContentValues().apply {
                            put(RawContacts.SOURCE_ID, target); put(RawContacts.SYNC1, res.etag); put(RawContacts.SYNC2, uid); put(RawContacts.DIRTY, 0)
                        }, null, null)
                        stats.uploaded++
                        if (res.etag == null) conflicts += name
                    }
                    res.code == 412 -> conflicts += name
                    else -> { Log.w(TAG, "Uploading contact $id answered ${res.code}"); stats.errors++ }
                }
            } catch (e: DavAuthException) {
                throw e
            } catch (e: DavException) {
                if (e.code == 0) throw e
                stats.errors++
            }
        }
        return conflicts
    }

    private fun newName(uid: String?): String {
        val safe = uid?.takeIf { it.matches(Regex("[A-Za-z0-9._~@+=-]{1,190}")) }
        return (safe ?: java.util.UUID.randomUUID().toString()) + ".vcf"
    }

    private fun readContact(rawId: Long): ContactData {
        var uid: String? = null
        provider.query(ContentUris.withAppendedId(rawUri, rawId), arrayOf(RawContacts.SYNC2), null, null, null)?.use { c -> if (c.moveToFirst()) uid = c.getString(0) }
        var display: String? = null; var given: String? = null; var family: String? = null; var middle: String? = null
        var prefix: String? = null; var suffix: String? = null; var nickname: String? = null; var company: String? = null
        var title: String? = null; var note: String? = null; var birthday: String? = null; var photo: ByteArray? = null
        val emails = mutableListOf<Typed<String>>(); val phones = mutableListOf<Typed<String>>()
        val addresses = mutableListOf<Typed<PostalAddress>>(); val websites = mutableListOf<String>()
        provider.query(dataUri, null, "${Data.RAW_CONTACT_ID}=?", arrayOf(rawId.toString()), null)?.use { c ->
            fun s(col: String) = c.getColumnIndex(col).takeIf { it >= 0 && !c.isNull(it) }?.let { c.getString(it) }?.ifBlank { null }
            fun i(col: String) = c.getColumnIndex(col).takeIf { it >= 0 && !c.isNull(it) }?.let { c.getInt(it) } ?: 0
            while (c.moveToNext()) when (s(Data.MIMETYPE)) {
                StructuredName.CONTENT_ITEM_TYPE -> {
                    display = s(StructuredName.DISPLAY_NAME); given = s(StructuredName.GIVEN_NAME); family = s(StructuredName.FAMILY_NAME)
                    middle = s(StructuredName.MIDDLE_NAME); prefix = s(StructuredName.PREFIX); suffix = s(StructuredName.SUFFIX)
                }
                Nickname.CONTENT_ITEM_TYPE -> nickname = s(Nickname.NAME)
                Email.CONTENT_ITEM_TYPE -> s(Email.ADDRESS)?.let { emails += Typed(it, i(Email.TYPE), s(Email.LABEL)) }
                Phone.CONTENT_ITEM_TYPE -> s(Phone.NUMBER)?.let { phones += Typed(it, i(Phone.TYPE), s(Phone.LABEL)) }
                StructuredPostal.CONTENT_ITEM_TYPE -> addresses += Typed(
                    PostalAddress(s(StructuredPostal.STREET), s(StructuredPostal.POBOX), s(StructuredPostal.CITY), s(StructuredPostal.REGION), s(StructuredPostal.POSTCODE), s(StructuredPostal.COUNTRY)),
                    i(StructuredPostal.TYPE), s(StructuredPostal.LABEL))
                Organization.CONTENT_ITEM_TYPE -> { company = s(Organization.COMPANY); title = s(Organization.TITLE) }
                Note.CONTENT_ITEM_TYPE -> note = s(Note.NOTE)
                Event.CONTENT_ITEM_TYPE -> if (i(Event.TYPE) == Event.TYPE_BIRTHDAY) birthday = s(Event.START_DATE)?.let(ContactMapping::birthday)
                Website.CONTENT_ITEM_TYPE -> s(Website.URL)?.let { websites += it }
                Photo.CONTENT_ITEM_TYPE -> c.getColumnIndex(Photo.PHOTO).takeIf { it >= 0 && !c.isNull(it) }?.let { photo = c.getBlob(it) }
            }
        }
        return ContactData(uid, display, given, family, middle, prefix, suffix, nickname, emails, phones, addresses, company, title, note, birthday, websites, photo)
    }
}
