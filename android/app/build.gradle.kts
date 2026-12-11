plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "ru.etupulse.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "ru.etupulse.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 11
        versionName = "1.0.10"
    }

    signingConfigs {
        create("stable") {
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            storeFile = if (!ksPath.isNullOrBlank()) file(ksPath) else file("etupulse-signing.p12")
            storeType = "PKCS12"
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: "etupulse123"
            keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "etupulse"
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: "etupulse123"
        }
    }

    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("stable")
        }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("stable")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}
