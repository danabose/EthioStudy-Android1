-keepclassmembers class et.tanahike.ethiostudy.bridge.EthioBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class et.tanahike.ethiostudy.ai.LlamaEngine { *; }
-keep class et.tanahike.ethiostudy.ai.LlamaEngine$* { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}
