# EthioStudy Pro for Android

Offline-first study app for Android (`et.tanahike.ethiostudy`, version 1.6.0). The mobile UI is bundled in `app/src/main/assets/www` and does not load external scripts or stylesheets.

## Build

The GitHub Actions workflow installs JDK 17, Android SDK 35, NDK `27.0.12077973`, CMake `3.22.1`, and Gradle `8.11.1`; it generates launcher icons from `download.webp`, shallow-clones llama.cpp tag `v1.1.1`, and builds the debug APK. A release APK is also built when the `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` secrets are configured.

```sh
gradle :app:assembleDebug
```

The native build expects llama.cpp v1.1.1 at `app/src/main/cpp/llama.cpp`. The workflow checks out that pinned source before Gradle runs. The app targets only `arm64-v8a`.

## Included capabilities

- Local GGUF inference through JNI/llama.cpp with 2048-token context, ChatML prompts, streaming tokens, stop control, and throughput reporting.
- Four Hakim tutor presets, resumable model downloads, and SAF import of local GGUF files. The preset metadata discloses the upstream GGUF weight identity; the tutor persona does not rebrand the underlying model weights.
- Page-by-page PDF indexing, text/Markdown/code/JSON/CSV chunking, web text fetching, SQLite source/notes/settings storage, BM25 retrieval, and exact extracted-page proof.
- Optional Gemini/OpenAI completion with API keys encrypted using Android Keystore.
- Four mobile tabs, eight themes, thirteen response-language options, permission-gated agent actions, study studio, scientific calculator, Markdown notes, and Android share-sheet export.

PDF extraction is text-based; scanned pages without an embedded text layer require OCR before they can be searched. ONNX Runtime is not included; its optional language-bridge status is shown in Settings.
