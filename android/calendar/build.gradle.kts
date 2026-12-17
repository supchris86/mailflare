import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.roborazzi)
}

// Post Calendar: Mailflare's calendar on the phone (and the Pebble app), kept apart from Post so Post stays an email
// client. Post Contacts (:contacts) does the same for contacts; both use :davsync. Signing and Firebase come from the same places as Post's (see app/build.gradle.kts).
val signing = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(key: String, env: String): String? = signing.getProperty(key) ?: System.getenv(env)?.ifBlank { null }

// Firebase: the same project as Post (post-44351) with an Android app for com.post.calendar added to it. Without
// that app in google-services.json, Post Calendar builds with Firebase off and syncs every 30 minutes only.
data class FirebaseConfig(val appId: String, val apiKey: String, val projectId: String, val senderId: String)
val firebase: FirebaseConfig? = run {
    val f = System.getenv("POST_FIREBASE_CONFIG")?.ifBlank { null }?.let { file(it) } ?: rootProject.file("google-services.json")
    if (!f.exists()) return@run null
    @Suppress("UNCHECKED_CAST")
    val root = groovy.json.JsonSlurper().parse(f) as Map<String, Any?>
    val info = root["project_info"] as Map<String, Any?>
    val client = (root["client"] as List<Map<String, Any?>>).firstOrNull { c ->
        ((c["client_info"] as Map<String, Any?>)["android_client_info"] as Map<String, Any?>)["package_name"] == "com.post.calendar"
    } ?: return@run null
    FirebaseConfig(
        appId = (client["client_info"] as Map<String, Any?>)["mobilesdk_app_id"] as String,
        apiKey = ((client["api_key"] as List<Map<String, Any?>>).first())["current_key"] as String,
        projectId = info["project_id"] as String,
        senderId = info["project_number"] as String,
    )
}

android {
    namespace = "com.williamsfyi.calendar"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.post.calendar"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("boolean", "FIREBASE", (firebase != null).toString())
        // The Android account type (Settings → Accounts → Post Calendar), one per build.
        resValue("string", "dav_account_type", "com.post.calendar")
        firebase?.let {
            resValue("string", "google_app_id", it.appId)
            resValue("string", "google_api_key", it.apiKey)
            resValue("string", "gcm_defaultSenderId", it.senderId)
            resValue("string", "project_id", it.projectId)
        }
    }

    signingConfigs {
        create("release") {
            val store = signingValue("storeFile", "POST_KEYSTORE")
            if (store != null) {
                storeFile = rootProject.file(store)
                storePassword = signingValue("storePassword", "POST_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "POST_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "POST_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingValue("storeFile", "POST_KEYSTORE") != null) signingConfig = signingConfigs.getByName("release")
        }
        debug {
            applicationIdSuffix = ".debug"
            resValue("string", "dav_account_type", "com.post.calendar.debug")
        }
    }

    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }

    testOptions {
        unitTests { isIncludeAndroidResources = true }
    }

    lint {
        disable += setOf("MissingTranslation")
    }
}

dependencies {
    coreLibraryDesugaring(libs.desugar)
    implementation(project(":davsync"))

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}

// Robolectric's Android runtime, used offline by the tests (as in app/).
val robolectricRuntime: Configuration by configurations.creating
dependencies {
    robolectricRuntime("org.robolectric:android-all-instrumented:17-robolectric-16653203-i7")
}
val robolectricJars = layout.buildDirectory.dir("robolectric-jars")
val copyRobolectricJars = tasks.register<Copy>("copyRobolectricJars") {
    from(robolectricRuntime)
    into(robolectricJars)
}
tasks.withType<Test>().configureEach {
    dependsOn(copyRobolectricJars)
    systemProperty("robolectric.offline", "true")
    systemProperty("roborazzi.test.record", "true")
    systemProperty("robolectric.dependency.dir", robolectricJars.get().asFile.absolutePath)
    maxHeapSize = "2g"
    testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
