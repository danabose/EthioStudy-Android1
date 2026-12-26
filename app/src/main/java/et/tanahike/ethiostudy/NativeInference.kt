package et.tanahike.ethiostudy

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

object NativeInference {
    @Volatile private var loadedPath: String? = null
    val activeModelPath: String? get() = loadedPath
    private val stopped = AtomicBoolean(false)
    private val stoppedByUser = AtomicBoolean(false)
    val wasStoppedByUser: Boolean get() = stoppedByUser.get()

    init {
        System.loadLibrary("ethiostudy_jni")
    }

    @Synchronized
    fun load(path: String): Boolean {
        if (loadedPath == path) return true
        unload()
        val result = nativeLoadModel(path, 2048)
        if (result) loadedPath = path
        return result
    }

    @Synchronized
    fun initialize(nativeLibraryDir: String) {
        nativeInitialize(nativeLibraryDir)
    }

    fun stream(prompt: String, onProgress: (String) -> Unit): Flow<String> = callbackFlow<String> {
        stopped.set(false)
        stoppedByUser.set(false)
        nativeResetStop()
        check(loadedPath != null) { "Choose and download a Hakim model before starting offline chat." }
        val producer = this
        launch(Dispatchers.IO) {
            try {
                nativeGenerate(prompt, 512, { bytes ->
                    if (!stopped.get()) trySend(bytes)
                }, onProgress)
                producer.close()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                producer.close(error)
            }
        }
        awaitClose {
            stopped.set(true)
            nativeStop()
        }
    }.buffer(Channel.UNLIMITED)

    fun stop() {
        stoppedByUser.set(true)
        stopped.set(true)
        nativeStop()
    }

    @Synchronized
    fun unload() {
        nativeUnload()
        loadedPath = null
    }

    private external fun nativeLoadModel(path: String, contextSize: Int): Boolean
    private external fun nativeInitialize(nativeLibraryDir: String)
    private external fun nativeResetStop()
    private external fun nativeGenerate(
        prompt: String,
        maxTokens: Int,
        onToken: (String) -> Unit,
        onProgress: (String) -> Unit
    )
    private external fun nativeStop()
    private external fun nativeUnload()
}
