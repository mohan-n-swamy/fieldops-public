plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val serverUrl = (findProperty("serverUrl") as String?)
    ?: System.getenv("FIELDOPS_SERVER_URL")
    ?: "https://api.fieldops.example.org:8443"

val appId = (findProperty("applicationId") as String?)
    ?: System.getenv("FIELDOPS_APPLICATION_ID")
    ?: "org.fieldops.tracker.dev"

val releaseKeystorePath = System.getenv("FIELDOPS_KEYSTORE_PATH")

android {
    namespace = "org.fieldops.tracker"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = appId
        minSdk = 26
        targetSdk = 36
        versionCode = 5
        versionName = "0.3.0"
        buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
    }

    signingConfigs {
        getByName("debug") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        create("releaseKey") {
            if (!releaseKeystorePath.isNullOrBlank()) {
                storeFile = file(releaseKeystorePath)
                storePassword = System.getenv("FIELDOPS_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("FIELDOPS_KEY_ALIAS") ?: ""
                keyPassword = System.getenv("FIELDOPS_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = if (!releaseKeystorePath.isNullOrBlank()) {
                signingConfigs.getByName("releaseKey")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    buildFeatures {
        buildConfig = true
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
    implementation("org.jetbrains.kotlin:kotlin-stdlib:2.2.21")
}
