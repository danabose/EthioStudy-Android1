plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "et.tanahike.ethiostudy"
    compileSdk = 35

    defaultConfig {
        applicationId = "et.tanahike.ethiostudy"
        minSdk = 26
        targetSdk = 35
        versionCode = 16
        versionName = "1.6.0"
        ndk {
            abiFilters += "arm64-v8a"
        }
        externalNativeBuild {
            cmake {
                cppFlags += listOf("-std=c++17", "-fexceptions", "-frtti")
                arguments += listOf(
                    "-DANDROID_STL=c++_shared",
                    "-DLLAMA_BUILD_TESTS=OFF",
                    "-DLLAMA_BUILD_EXAMPLES=OFF",
                    "-DLLAMA_BUILD_SERVER=OFF",
                    "-DGGML_BACKEND_DL=ON",
                    "-DGGML_CPU_ALL_VARIANTS=ON",
                    "-DGGML_LLAMAFILE=OFF"
                )
                targets += listOf(
                    "ethiostudy_jni",
                    "nllb_jni",
                    "ggml-cpu-android_armv8.0_1",
                    "ggml-cpu-android_armv8.2_1",
                    "ggml-cpu-android_armv8.2_2",
                    "ggml-cpu-android_armv8.6_1",
                    "ggml-cpu-android_armv9.0_1",
                    "ggml-cpu-android_armv9.2_1",
                    "ggml-cpu-android_armv9.2_2"
                )
            }
        }
    }

    buildTypes {
        debug {
        }

        val signingFile = System.getenv("KEYSTORE_FILE")
        val signingPassword = System.getenv("KEYSTORE_PASSWORD")
        val signingAlias = System.getenv("KEY_ALIAS")
        val signingKeyPassword = System.getenv("KEY_PASSWORD")
        if (!signingFile.isNullOrBlank() && !signingPassword.isNullOrBlank() &&
            !signingAlias.isNullOrBlank() && !signingKeyPassword.isNullOrBlank()) {
            signingConfigs.create("releaseKeys") {
                storeFile = file(signingFile)
                storePassword = signingPassword
                keyAlias = signingAlias
                keyPassword = signingKeyPassword
            }
            buildTypes.getByName("release").signingConfig = signingConfigs.getByName("releaseKeys")
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
    packaging {
        jniLibs.useLegacyPackaging = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.10.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")
}
