# EthioStudy Pro for Android

Offline-first study app for Ethiopian secondary students. The Android application is `et.tanahike.ethiostudy`, version `1.6.0` (16), with minimum API 26 and target/compile API 35. Author: Daniel Aschalew, Tanahike School, Ethiopia.

## Build

The GitHub Actions workflow builds `:app:assembleDebug` on pushes to `main` and manual dispatch. It installs JDK 17, Android SDK 35, NDK `27.0.12077973`, CMake `3.22.1`, and Gradle `8.11.1`, creates launcher and splash artwork from the root `download.webp`, and fetches pinned llama.cpp, CTranslate2, and SentencePiece sources at build time. Only `arm64-v8a` is packaged. A signed release build is added when all four release secrets are configured: `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD`.

```sh
ANDROID_HOME="$HOME/Android/Sdk" gradle :app:assembleDebug
```

The native CMake project expects the pinned llama.cpp checkout at `app/src/main/cpp/llama.cpp` and the CTranslate2/SentencePiece sources prepared by `.github/scripts/prepare-native-deps.sh`; the workflow supplies them and intentionally does not vendor upstream source. Model weights are not bundled. Choose one of the four listed Hakim GGUF models to download once, or import a `.gguf` file using Android's document picker, then tap **Load & activate** before offline chat. Choosing a model in the selector alone does not activate it; the app shows which model is currently active in memory. The separate NLLB-200 distilled 600M INT8 translator downloads its four pinned model/tokenizer files (630,016,302 bytes total) only after the user accepts the model's CC BY-NC 4.0 terms. Those weights are not redistributed in this app. After download, local inference, translation, and indexed study sources work offline.

## Included capabilities

- JNI llama.cpp generation on-device with runtime-selected ARM CPU kernels, ChatML prompts, UTF-8-safe streamed tokens, stop control, decode-only live token rate (excluding prompt evaluation), 2048-token context, and a device-memory warning.
- Four Hakim GGUF model presets, resumable HTTP downloads with progress/pause/delete, and offline SAF model import.
- Genuine offline NLLB-200 INT8 translation among English, Amharic, Afaan Oromo, Tigrinya, and Somali using the native CTranslate2/SentencePiece engine. Its resumable downloads are pinned by revision, expected size, and SHA-256; translation runs locally after setup. The 600M model may need over 1 GB of working memory.
- PDF per-page extraction and text, Markdown, Python, JSON, CSV, and HTTP(S) page indexing; private SQLite library/notes/settings; pure Kotlin BM25 retrieval; clickable exact PDF page proofs.
- Offline/online AI switch, Gemini and OpenAI model selection, Android-Keystore-encrypted local API keys, and key-file import.
- Permission-first Agentic Mode, sandboxed HTML preview, YouTube search confirmation, private file workspace, four mobile tabs, eight themes, and thirteen response-language choices.
- ESSLCE quiz and guide generation through the selected real AI provider, scientific calculator, pinned notes, and Markdown export through Android's share sheet.
- Cloud AI uses the selectable Gemini and OpenAI models; local NLLB is a translation model, not a replacement for the Hakim chat tutor. The app does not claim that the translator's weights are bundled or installed until they are downloaded and verified.

PDF extraction requires a text layer; scanned pages need OCR before they can be searched. Online providers receive the question and selected textbook excerpts, while offline mode keeps inference on device. No remote UI assets or JavaScript CDNs are used.
