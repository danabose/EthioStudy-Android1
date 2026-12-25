package et.tanahike.ethiostudy.ai

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

data class HakimModelSpec(
    val key: String,
    val name: String,
    val repo: String,
    val filename: String,
    val sizeLabel: String,
    val approxBytes: Long,
    val persona: String
) {
    val downloadUrl: String
        get() = "https://huggingface.co/$repo/resolve/main/$filename"
}

class ModelCatalog(private val context: Context) {

    val modelsDir: File = File(context.filesDir, "models").apply { mkdirs() }

    val catalog: List<HakimModelSpec> = listOf(
        HakimModelSpec(
            key = "hakim-0.5b",
            name = "1. Hakim (0.5B) — Fast",
            repo = "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
            filename = "qwen2.5-0.5b-instruct-q4_k_m.gguf",
            sizeLabel = "~400 MB",
            approxBytes = 400_000_000L,
            persona = "Fast Q&A • Best for 3–4 GB RAM phones"
        ),
        HakimModelSpec(
            key = "hakim-0.6b",
            name = "2. Hakim (0.6B) — Think",
            repo = "unsloth/Qwen3-0.6B-GGUF",
            filename = "Qwen3-0.6B-Q4_K_M.gguf",
            sizeLabel = "~409 MB",
            approxBytes = 410_000_000L,
            persona = "Reasoning Mode • Step-by-step <think> traces"
        ),
        HakimModelSpec(
            key = "hakim-1.5b",
            name = "3. Hakim (1.5B) — Balanced",
            repo = "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
            filename = "qwen2.5-1.5b-instruct-q4_k_m.gguf",
            sizeLabel = "~1.0 GB",
            approxBytes = 1_050_000_000L,
            persona = "Balanced Tutor • Grades 9–12 Study Companion"
        ),
        HakimModelSpec(
            key = "hakim-3b",
            name = "4. Hakim (3B) — Pro",
            repo = "Qwen/Qwen2.5-3B-Instruct-GGUF",
            filename = "qwen2.5-3b-instruct-q4_k_m.gguf",
            sizeLabel = "~2.0 GB",
            approxBytes = 2_050_000_000L,
            persona = "Pro Quality • Best on 6+ GB RAM devices"
        )
    )

    private val cancelFlag = AtomicBoolean(false)

    @Volatile
    var downloadingKey: String? = null
        private set

    fun fileFor(key: String): File? {
        if (key.startsWith("local:")) {
            val fname = key.removePrefix("local:")
            val f = File(modelsDir, fname)
            return if (f.exists()) f else null
        }
        val spec = catalog.firstOrNull { it.key == key } ?: return null
        return File(modelsDir, spec.filename)
    }

    fun isCached(key: String): Boolean {
        val f = fileFor(key) ?: return false
        return f.exists() && f.length() > 10_000_000L
    }

    fun cancelDownload() {
        cancelFlag.set(true)
    }

    fun deleteModel(key: String): Boolean {
        val f = fileFor(key) ?: return false
        val part = File(f.parentFile, f.name + ".part")
        if (part.exists()) part.delete()
        return if (f.exists()) f.delete() else false
    }

    fun importLocalGguf(uri: Uri): Pair<String, File> {
        var displayName = "custom_model.gguf"
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) displayName = c.getString(0) ?: displayName
        }
        val safe = displayName.replace(Regex("[^A-Za-z0-9._-]"), "_")
            .let { if (it.lowercase().endsWith(".gguf")) it else "$it.gguf" }
        val dest = File(modelsDir, safe)
        context.contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(dest).use { output ->
                val buf = ByteArray(1024 * 64)
                var read: Int
                while (input.read(buf).also { read = it } != -1) {
                    output.write(buf, 0, read)
                }
            }
        } ?: throw IllegalStateException("Could not read selected file.")
        return "local:$safe" to dest
    }

    fun downloadModel(
        key: String,
        onProgress: (downloadedBytes: Long, totalBytes: Long, pct: Int) -> Unit
    ): File {
        val spec = catalog.firstOrNull { it.key == key }
            ?: throw IllegalArgumentException("Unknown model: $key")
        val target = File(modelsDir, spec.filename)
        val part = File(modelsDir, "${spec.filename}.part")

        cancelFlag.set(false)
        downloadingKey = key
        try {
            var existing = if (part.exists()) part.length() else 0L
            var currentUrl = spec.downloadUrl
            var conn: HttpURLConnection? = null

            // Follow redirects manually so Range header survives HF -> CDN redirects
            for (hop in 0 until 6) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    setRequestProperty("User-Agent", "EthioStudyPro-Android/1.6")
                    if (existing > 0) {
                        setRequestProperty("Range", "bytes=$existing-")
                    }
                }
                val code = conn.responseCode
                if (code in 301..308) {
                    val loc = conn.getHeaderField("Location") ?: break
                    conn.disconnect()
                    currentUrl = loc
                    continue
                }
                if (code == 416) {
                    conn.disconnect()
                    if (part.exists()) part.renameTo(target)
                    return target
                }
                if (code !in 200..299) {
                    val msg = "Download failed (HTTP $code)"
                    conn.disconnect()
                    throw IllegalStateException(msg)
                }
                val contentLen = conn.contentLengthLong
                val isPartial = (code == 206)
                if (!isPartial) existing = 0L
                val total = if (contentLen > 0) existing + contentLen else spec.approxBytes

                var downloaded = existing
                var lastEmitMs = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(part, isPartial).use { out ->
                        val buf = ByteArray(1024 * 64)
                        var n: Int
                        while (input.read(buf).also { n = it } != -1) {
                            if (cancelFlag.get()) {
                                throw InterruptedException("Download cancelled")
                            }
                            out.write(buf, 0, n)
                            downloaded += n
                            val now = System.currentTimeMillis()
                            if (now - lastEmitMs >= 350) {
                                lastEmitMs = now
                                val pct = if (total > 0) ((downloaded * 100L) / total).toInt().coerceIn(0, 99) else 0
                                onProgress(downloaded, total, pct)
                            }
                        }
                    }
                }
                conn.disconnect()
                if (target.exists()) target.delete()
                if (!part.renameTo(target)) {
                    throw IllegalStateException("Could not finalize downloaded model file.")
                }
                onProgress(downloaded, downloaded, 100)
                return target
            }
            throw IllegalStateException("Too many redirects while downloading.")
        } finally {
            downloadingKey = null
        }
    }

    fun listModelsJson(activeKey: String?): JSONArray {
        val arr = JSONArray()
        for (spec in catalog) {
            val f = File(modelsDir, spec.filename)
            val cached = f.exists() && f.length() > 10_000_000L
            arr.put(
                JSONObject()
                    .put("key", spec.key)
                    .put("name", spec.name)
                    .put("size_label", spec.sizeLabel)
                    .put("persona", spec.persona)
                    .put("cached", cached)
                    .put("active", cached && activeKey == spec.key)
                    .put("downloading", downloadingKey == spec.key)
                    .put("bytes", if (cached) f.length() else 0L)
            )
        }
        // Any imported custom .gguf files
        val knownNames = catalog.map { it.filename }.toSet()
        modelsDir.listFiles()?.filter {
            it.isFile && it.name.lowercase().endsWith(".gguf") && it.name !in knownNames
        }?.forEach { f ->
            val key = "local:${f.name}"
            arr.put(
                JSONObject()
                    .put("key", key)
                    .put("name", "Imported: ${f.name}")
                    .put("size_label", "${f.length() / (1024 * 1024)} MB")
                    .put("persona", "Custom local GGUF model")
                    .put("cached", true)
                    .put("active", activeKey == key)
                    .put("downloading", false)
                    .put("bytes", f.length())
            )
        }
        return arr
    }
}
