package et.tanahike.ethiostudy

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.nio.charset.StandardCharsets

object NllbNative {
    private val mutex = Mutex()
    @Volatile private var handle = 0L
    @Volatile private var loadedPath: String? = null
    val isLoaded: Boolean get() = handle != 0L

    init {
        System.loadLibrary("nllb_jni")
    }

    suspend fun load(path: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            if (loadedPath == path && handle != 0L) return@withLock
            freeHandle()
            val nextHandle = nativeLoad(path, 2)
            check(nextHandle != 0L) { "CTranslate2 could not initialize the NLLB model." }
            handle = nextHandle
            loadedPath = path
        }
    }

    suspend fun translate(text: String, sourceTag: String, targetTag: String): String =
        withContext(Dispatchers.IO) {
            mutex.withLock {
                check(handle != 0L) { "Load the offline translation model first." }
                String(
                    nativeTranslate(handle, text.toByteArray(StandardCharsets.UTF_8), sourceTag, targetTag),
                    StandardCharsets.UTF_8
                )
            }
        }

    @Synchronized
    fun cancel() {
        val current = handle
        if (current != 0L) nativeCancel(current)
    }

    suspend fun unload() = withContext(Dispatchers.IO) {
        mutex.withLock { freeHandle() }
    }

    @Synchronized
    private fun freeHandle() {
        val current = handle
        handle = 0L
        loadedPath = null
        if (current != 0L) nativeFree(current)
    }

    private external fun nativeLoad(modelDirectory: String, threads: Int): Long
    private external fun nativeFree(handle: Long)
    private external fun nativeCancel(handle: Long)
    private external fun nativeTranslate(handle: Long, text: ByteArray, sourceTag: String, targetTag: String): ByteArray
}
