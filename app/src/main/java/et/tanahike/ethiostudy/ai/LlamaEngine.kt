package et.tanahike.ethiostudy.ai

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets

class LlamaEngine(private val context: Context) {

    interface TokenCallback {
        fun onTokenBytes(bytes: ByteArray)
    }

    companion object {
        private const val TAG = "LlamaEngine"
        private var libraryLoaded = false

        init {
            try {
                System.loadLibrary("ethio_llama")
                libraryLoaded = true
            } catch (t: Throwable) {
                Log.e(TAG, "Failed to load native library ethio_llama", t)
            }
        }

        fun formatChatML(systemPrompt: String, userPrompt: String): String =
            "<|im_start|>system\n$systemPrompt<|im_end|>\n" +
                "<|im_start|>user\n$userPrompt<|im_end|>\n" +
                "<|im_start|>assistant\n"
    }

    @Volatile
    var activeModelPath: String? = null
        private set

    @Volatile
    var activeModelKey: String? = null
        private set

    @Volatile
    var lastTokensPerSec: Float = 0f
        private set

    private external fun nativeLoadModel(path: String, nCtx: Int, nThreads: Int): Boolean
    private external fun nativeUnloadModel()
    private external fun nativeIsLoaded(): Boolean
    private external fun nativeStop()
    private external fun nativeGenerate(
        prompt: String,
        maxTokens: Int,
        temperature: Float,
        callback: TokenCallback
    ): Int

    fun isLibraryAvailable(): Boolean = libraryLoaded
    fun isLoaded(): Boolean = libraryLoaded && nativeIsLoaded()

    fun totalRamMb(): Long {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        return info.totalMem / (1024L * 1024L)
    }

    fun recommendedThreads(): Int {
        val cores = Runtime.getRuntime().availableProcessors()
        return cores.coerceIn(2, 6).let { if (it >= 6) 4 else it }
    }

    fun ramWarningForModel(modelKey: String): String? {
        val ramMb = totalRamMb()
        return when {
            modelKey == "hakim-3b" && ramMb < 4200 ->
                "Your phone has ${ramMb} MB RAM. Hakim 3B needs ~2.5 GB free and may be slow or close. Hakim 0.5B or 1.5B is safer!"
            modelKey == "hakim-1.5b" && ramMb < 2600 ->
                "Your phone has ${ramMb} MB RAM. Hakim 0.5B (~400 MB) is recommended."
            else -> null
        }
    }

    suspend fun loadModel(key: String, file: File, nCtx: Int = 2048): Boolean =
        withContext(Dispatchers.IO) {
            if (!libraryLoaded || !file.exists()) return@withContext false
            val ok = nativeLoadModel(file.absolutePath, nCtx, recommendedThreads())
            if (ok) {
                activeModelKey = key
                activeModelPath = file.absolutePath
            } else {
                activeModelKey = null
                activeModelPath = null
            }
            ok
        }

    suspend fun unloadModel() = withContext(Dispatchers.IO) {
        if (libraryLoaded) nativeUnloadModel()
        activeModelKey = null
        activeModelPath = null
    }

    fun stop() {
        if (libraryLoaded) nativeStop()
    }

    fun generateStream(
        prompt: String,
        maxTokens: Int = 420,
        temperature: Float = 0.25f
    ): Flow<String> = channelFlow {
        if (!isLoaded()) {
            throw IllegalStateException("No offline GGUF model is loaded.")
        }
        val startNs = System.nanoTime()
        val utf8Buf = ByteArrayOutputStream()
        var emittedTokens = 0

        val cb = object : TokenCallback {
            override fun onTokenBytes(bytes: ByteArray) {
                utf8Buf.write(bytes)
                val raw = utf8Buf.toByteArray()
                val safeLen = findCompleteUtf8Length(raw)
                if (safeLen > 0) {
                    val text = String(raw, 0, safeLen, StandardCharsets.UTF_8)
                    utf8Buf.reset()
                    if (safeLen < raw.size) {
                        utf8Buf.write(raw, safeLen, raw.size - safeLen)
                    }
                    emittedTokens++
                    trySend(text)
                }
            }
        }

        val count = withContext(Dispatchers.IO) {
            nativeGenerate(prompt, maxTokens, temperature, cb)
        }
        if (utf8Buf.size() > 0) {
            trySend(String(utf8Buf.toByteArray(), StandardCharsets.UTF_8))
        }
        val elapsedSec = ((System.nanoTime() - startNs) / 1_000_000_000.0).coerceAtLeast(0.05)
        lastTokensPerSec = (if (count > 0) count else emittedTokens) / elapsedSec.toFloat()
    }

    private fun findCompleteUtf8Length(bytes: ByteArray): Int {
        var i = 0
        while (i < bytes.size) {
            val b = bytes[i].toInt() and 0xFF
            val seqLen = when {
                b < 0x80 -> 1
                (b and 0xE0) == 0xC0 -> 2
                (b and 0xF0) == 0xE0 -> 3
                (b and 0xF8) == 0xF0 -> 4
                else -> 1
            }
            if (i + seqLen > bytes.size) break
            i += seqLen
        }
        return i
    }
}
