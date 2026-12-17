plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
}

// CalDAV/CardDAV sync shared by Post Calendar (:calendar) and Post Contacts (:contacts): the WebDAV client, the
// iCalendar/vCard line format, the Android account and sync adapter, the Worker's wake-ups and the setup screen.
android {
    namespace = "com.williamsfyi.davsync"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig { minSdk = 26 }
    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
}

dependencies {
    coreLibraryDesugaring(libs.desugar)
    api(platform(libs.compose.bom))
    api(libs.compose.ui)
    api(libs.compose.material3)
    api(libs.compose.icons)
    api(libs.activity.compose)
    api(libs.core.ktx)
    api(libs.okhttp)
    api(libs.firebase.messaging)
    implementation(libs.tink.webpush)
}
