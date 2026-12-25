package et.tanahike.ethiostudy

import android.annotation.SuppressLint
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import et.tanahike.ethiostudy.ai.LlamaEngine
import et.tanahike.ethiostudy.ai.ModelCatalog
import et.tanahike.ethiostudy.bridge.EthioBridge
import et.tanahike.ethiostudy.data.PdfIndexer
import et.tanahike.ethiostudy.data.StudyDatabase

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var bridge: EthioBridge
    private lateinit var db: StudyDatabase
    private lateinit var llama: LlamaEngine

    private val pickDocLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) bridge.handlePickedDocument(uri)
    }

    private val pickGgufLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) bridge.handlePickedGguf(uri)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)

        db = StudyDatabase(this)
        llama = LlamaEngine(this)
        val catalog = ModelCatalog(this)
        val pdfIndexer = PdfIndexer(this, db)

        webView = WebView(this)
        setContentView(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
        }
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = WebViewClient()

        bridge = EthioBridge(
            activity = this,
            webView = webView,
            db = db,
            llama = llama,
            catalog = catalog,
            pdfIndexer = pdfIndexer,
            onPickDocument = {
                pickDocLauncher.launch(
                    arrayOf("application/pdf", "text/plain", "text/markdown", "text/csv", "application/json")
                )
            },
            onPickGguf = {
                pickGgufLauncher.launch(arrayOf("*/*"))
            }
        )
        webView.addJavascriptInterface(bridge, "EthioNative")
        webView.loadUrl("file:///android_asset/www/index.html")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("window.handleAndroidBack && window.handleAndroidBack();") { res ->
                    if (res != "true") {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })
    }

    override fun onDestroy() {
        bridge.dispose()
        super.onDestroy()
    }
}
