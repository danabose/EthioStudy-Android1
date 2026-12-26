package et.tanahike.ethiostudy

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.Uri
import android.provider.OpenableColumns
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.text.PDFTextStripper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.Normalizer
import java.util.Locale
import kotlin.math.ln

data class Passage(val text: String, val page: Int, val title: String, val bookId: Long = 0)

class StudyStore(context: Context) : SQLiteOpenHelper(context, "ethiostudy.db", null, 1) {
    private val appContext = context.applicationContext

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE books(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,source TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,page_count INTEGER NOT NULL DEFAULT 0,selected INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE chunks(id INTEGER PRIMARY KEY AUTOINCREMENT,book_id INTEGER NOT NULL,page INTEGER NOT NULL,content TEXT NOT NULL,FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE)")
        db.execSQL("CREATE INDEX chunks_book_page ON chunks(book_id,page)")
        db.execSQL("CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,content TEXT NOT NULL,created_at INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun addDocument(uri: Uri, displayName: String? = null): JSONObject {
        val name = displayName ?: queryName(uri) ?: "Imported source"
        val suffix = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
        val kind = if (suffix == "pdf") "pdf" else suffix
        require(kind in setOf("pdf", "txt", "md", "py", "json", "csv")) {
            "Supported source formats: PDF, TXT, Markdown, Python, JSON and CSV."
        }
        val source = uri.toString()
        val db = writableDatabase
        val existing = db.rawQuery("SELECT id FROM books WHERE source=?", arrayOf(source))
        if (existing.moveToFirst()) {
            val id = existing.getLong(0)
            existing.close()
            return bookById(id) ?: JSONObject()
        }
        existing.close()

        val values = ContentValues().apply {
            put("title", name)
            put("source", source)
            put("kind", kind)
            put("created_at", System.currentTimeMillis())
        }
        val id = db.insertOrThrow("books", null, values)
        try {
            val passages = if (kind == "pdf") readPdf(uri, name) else {
                val text = appContext.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                    ?: error("Could not open $name.")
                chunkText(text, 0, name)
            }
            savePassages(id, passages)
            val pageCount = passages.maxOfOrNull { it.page }?.takeIf { it > 0 } ?: passages.size
            db.execSQL("UPDATE books SET page_count=? WHERE id=?", arrayOf(pageCount, id))
            return bookById(id) ?: JSONObject().put("id", id).put("title", name)
        } catch (error: Exception) {
            db.delete("books", "id=?", arrayOf(id.toString()))
            throw error
        }
    }

    fun addWebPage(address: String): JSONObject {
        val parsed = URL(address.trim())
        require(parsed.protocol == "https" || parsed.protocol == "http") { "Only HTTP and HTTPS textbook URLs are supported." }
        val connection = (parsed.openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 20_000
            setRequestProperty("User-Agent", "EthioStudyPro/1.6 (textbook reader)")
            instanceFollowRedirects = true
        }
        val body = try {
            require(connection.responseCode in 200..299) { "Textbook fetch failed with HTTP ${connection.responseCode}." }
            connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
        require(body.isNotBlank()) { "The fetched page did not contain readable text." }
        val title = Regex("<title[^>]*>(.*?)</title>", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
            .find(body)?.groupValues?.get(1)?.replace(Regex("\\s+"), " ")?.trim()
            ?: parsed.host
        val text = body
            .replace(Regex("(?is)<(script|style|noscript|svg)[^>]*>.*?</\\1>"), " ")
            .replace(Regex("(?i)<br\\s*/?>|</(p|div|li|h[1-6]|tr|section|article)>"), "\n")
            .replace(Regex("<[^>]+>"), " ")
            .replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<")
            .replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'")
            .replace(Regex("[ \\t\\r]+"), " ").trim()
        val source = parsed.toString()
        val db = writableDatabase
        val old = db.rawQuery("SELECT id FROM books WHERE source=?", arrayOf(source))
        if (old.moveToFirst()) {
            val id = old.getLong(0)
            old.close()
            return bookById(id) ?: JSONObject()
        }
        old.close()
        val id = db.insertOrThrow("books", null, ContentValues().apply {
            put("title", title)
            put("source", source)
            put("kind", "web")
            put("created_at", System.currentTimeMillis())
        })
        try {
            val passages = chunkText(text, 0, title)
            savePassages(id, passages)
            return bookById(id) ?: JSONObject().put("id", id).put("title", title)
        } catch (error: Exception) {
            db.delete("books", "id=?", arrayOf(id.toString()))
            throw error
        }
    }

    fun booksJson(): JSONArray {
        val rows = readableDatabase.rawQuery("SELECT id,title,kind,page_count,selected,source FROM books ORDER BY created_at DESC", null)
        return JSONArray().also { result ->
            rows.use {
                while (it.moveToNext()) result.put(JSONObject()
                    .put("id", it.getLong(0)).put("title", it.getString(1)).put("kind", it.getString(2))
                    .put("pages", it.getInt(3)).put("selected", it.getInt(4) == 1).put("source", it.getString(5)))
            }
        }
    }

    fun setBookSelected(id: Long, selected: Boolean) {
        check(writableDatabase.update("books", ContentValues().apply { put("selected", if (selected) 1 else 0) }, "id=?", arrayOf(id.toString())) > 0) {
            "Source no longer exists."
        }
    }

    fun deleteBook(id: Long) {
        check(writableDatabase.delete("books", "id=?", arrayOf(id.toString())) > 0) { "Source no longer exists." }
    }

    fun pageProof(bookId: Long, page: Int): JSONObject? {
        val rows = readableDatabase.rawQuery(
            "SELECT b.title,c.content FROM chunks c JOIN books b ON b.id=c.book_id WHERE b.id=? AND c.page=? ORDER BY c.id",
            arrayOf(bookId.toString(), page.toString())
        )
        return rows.use {
            if (!it.moveToFirst()) null
            else {
                val title = it.getString(0)
                val text = buildString {
                    do {
                        if (isNotEmpty()) append("\n")
                        append(it.getString(1))
                    } while (it.moveToNext())
                }
                JSONObject().put("title", title).put("page", page).put("text", text)
            }
        }
    }

    fun search(query: String, limit: Int = 5): List<Passage> {
        val rows = readableDatabase.rawQuery(
            "SELECT c.content,c.page,b.title,b.id FROM chunks c JOIN books b ON b.id=c.book_id WHERE b.selected=1",
            null
        )
        val documents = mutableListOf<Passage>()
        rows.use { while (it.moveToNext()) documents += Passage(it.getString(0), it.getInt(1), it.getString(2), it.getLong(3)) }
        if (documents.isEmpty()) return emptyList()
        val queryTerms = tokenize(query).toSet()
        if (queryTerms.isEmpty()) return emptyList()
        val termFrequency = documents.map { tokenize(it.text).groupingBy { token -> token }.eachCount() }
        val documentFrequency = queryTerms.associateWith { term -> termFrequency.count { term in it } }
        val averageLength = (termFrequency.sumOf { it.values.sum() }.toDouble() / documents.size).coerceAtLeast(1.0)
        return documents.mapIndexed { index, passage ->
            val counts = termFrequency[index]
            val length = counts.values.sum().coerceAtLeast(1)
            val score = queryTerms.sumOf { term ->
                val tf = counts[term] ?: 0
                if (tf == 0) 0.0 else {
                    val idf = ln(1 + (documents.size - (documentFrequency[term] ?: 0) + 0.5) / ((documentFrequency[term] ?: 0) + 0.5))
                    idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * length / averageLength))
                }
            }
            passage to score
        }.filter { it.second > 0 }.sortedByDescending { it.second }.take(limit).map { it.first }
    }

    fun saveNote(title: String, content: String): Long {
        require(title.isNotBlank() && content.isNotBlank()) { "A note needs a title and content." }
        return writableDatabase.insertOrThrow("notes", null, ContentValues().apply {
            put("title", title.take(120))
            put("content", content)
            put("created_at", System.currentTimeMillis())
        })
    }

    fun notesJson(): JSONArray {
        val rows = readableDatabase.rawQuery("SELECT id,title,content,created_at FROM notes ORDER BY created_at DESC", null)
        return JSONArray().also { result ->
            rows.use { while (it.moveToNext()) result.put(JSONObject().put("id", it.getLong(0)).put("title", it.getString(1)).put("content", it.getString(2)).put("createdAt", it.getLong(3))) }
        }
    }

    fun getSetting(key: String, default: String = ""): String {
        val cursor = readableDatabase.rawQuery("SELECT value FROM settings WHERE key=?", arrayOf(key))
        return cursor.use { if (it.moveToFirst()) it.getString(0) else default }
    }

    fun putSetting(key: String, value: String) {
        writableDatabase.insertWithOnConflict("settings", null, ContentValues().apply {
            put("key", key)
            put("value", value)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun readPdf(uri: Uri, title: String): List<Passage> {
        PDFBoxResourceLoader.init(appContext)
        val input = appContext.contentResolver.openInputStream(uri) ?: error("Could not open PDF.")
        val document = input.use { PDDocument.load(it) }
        document.use { pdf ->
            val pages = mutableListOf<Passage>()
            val stripper = PDFTextStripper()
            for (page in 1..pdf.numberOfPages) {
                stripper.startPage = page
                stripper.endPage = page
                val text = stripper.getText(pdf).trim()
                if (text.isNotBlank()) pages += chunkText(text, page, title)
            }
            require(pages.isNotEmpty()) { "This PDF has no extractable text. Scanned pages need OCR before indexing." }
            return pages
        }
    }

    private fun chunkText(text: String, page: Int, title: String): List<Passage> {
        val normalized = text.replace("\r\n", "\n").replace('\r', '\n').trim()
        if (normalized.isEmpty()) return emptyList()
        val maxLength = 3200
        val overlap = 240
        val result = mutableListOf<Passage>()
        var start = 0
        while (start < normalized.length) {
            var end = (start + maxLength).coerceAtMost(normalized.length)
            if (end < normalized.length) {
                val boundary = normalized.lastIndexOfAny(charArrayOf('\n', '.', ' '), end)
                if (boundary > start + maxLength / 2) end = boundary + 1
            }
            result += Passage(normalized.substring(start, end).trim(), page, title)
            if (end == normalized.length) break
            start = (end - overlap).coerceAtLeast(start + 1)
        }
        return result
    }

    private fun savePassages(bookId: Long, passages: List<Passage>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            passages.forEach { passage ->
                db.insertOrThrow("chunks", null, ContentValues().apply {
                    put("book_id", bookId)
                    put("page", passage.page)
                    put("content", passage.text)
                })
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun bookById(id: Long): JSONObject? {
        val cursor = readableDatabase.rawQuery("SELECT id,title,kind,page_count,selected,source FROM books WHERE id=?", arrayOf(id.toString()))
        return cursor.use {
            if (!it.moveToFirst()) null else JSONObject().put("id", it.getLong(0)).put("title", it.getString(1))
                .put("kind", it.getString(2)).put("pages", it.getInt(3)).put("selected", it.getInt(4) == 1).put("source", it.getString(5))
        }
    }

    private fun queryName(uri: Uri): String? {
        val cursor = appContext.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null) ?: return null
        return cursor.use { if (it.moveToFirst()) it.getString(0) else null }
    }

    private fun tokenize(text: String): List<String> = Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFKC)
        .split(Regex("[^\\p{L}\\p{N}]+")).filter { it.length > 1 }
}
