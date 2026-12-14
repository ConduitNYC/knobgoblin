plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.knobgoblin.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.knobgoblin.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.2.0-808"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
}
