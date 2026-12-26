import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.roborazzi)
}

// Release signing comes from keystore.properties (kept out of git) or the environment, never from the repo.
val signing = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(key: String, env: String): String? = signing.getProperty(key) ?: System.getenv(env)?.ifBlank { null }

// Firebase Cloud Messaging: the project's google-services.json, kept out of git like the signing key
// (POST_FIREBASE_CONFIG, or android/google-services.json). Without it Post builds with Firebase off
// and offers only "Connected" and "15 min" delivery.
data class FirebaseConfig(val appId: String, val apiKey: String, val projectId: String, val senderId: String)
val firebase: FirebaseConfig? = run {
    val f = System.getenv("POST_FIREBASE_CONFIG")?.ifBlank { null }?.let { file(it) } ?: rootProject.file("google-services.json")
    if (!f.exists()) return@run null
    @Suppress("UNCHECKED_CAST")
    val root = groovy.json.JsonSlurper().parse(f) as Map<String, Any?>
    val info = root["project_info"] as Map<String, Any?>
    val client = (root["client"] as List<Map<String, Any?>>).first { c ->
        ((c["client_info"] as Map<String, Any?>)["android_client_info"] as Map<String, Any?>)["package_name"] == "com.post.email"
    }
    FirebaseConfig(
        appId = (client["client_info"] as Map<String, Any?>)["mobilesdk_app_id"] as String,
        apiKey = ((client["api_key"] as List<Map<String, Any?>>).first())["current_key"] as String,
        projectId = info["project_id"] as String,
        senderId = info["project_number"] as String,
    )
}

android {
    // The data layer comes from Ltt.rs and keeps its package (and its R class); the app id is Mailflare's own.
    namespace = "rs.ltt.android"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.post.email"
        minSdk = 26
        targetSdk = 37
        versionCode = 41
        versionName = "1.0.40"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("boolean", "FIREBASE", (firebase != null).toString())
        firebase?.let {
            // The same resources the google-services plugin would make; Firebase starts itself from them.
            resValue("string", "google_app_id", it.appId)
            resValue("string", "google_api_key", it.apiKey)
            resValue("string", "gcm_defaultSenderId", it.senderId)
            resValue("string", "project_id", it.projectId)
        }
        javaCompileOptions {
            annotationProcessorOptions {
                arguments += mapOf("room.schemaLocation" to "$projectDir/schemas")
            }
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

    packaging {
        resources {
            excludes += setOf("META-INF/DEPENDENCIES", "META-INF/versions/9/OSGI-INF/MANIFEST.MF", "META-INF/INDEX.LIST", "META-INF/*.kotlin_module")
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    lint {
        disable += setOf("MissingTranslation")
    }
}

dependencies {
    coreLibraryDesugaring(libs.desugar)

    // Compose and Material 3 Expressive
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material3.adaptive)
    implementation(libs.compose.icons)
    // Home-screen widgets.
    implementation(libs.glance.appwidget)
    implementation(libs.glance.material3)
    implementation(libs.compose.runtime.livedata)
    implementation(libs.activity.compose)
    implementation(libs.navigation.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.livedata)
    implementation(libs.lifecycle.process)
    implementation(libs.lifecycle.service)
    implementation(libs.paging.compose)
    implementation(libs.core.ktx)
    implementation(libs.core.splashscreen)
    implementation(libs.datastore)
    implementation(libs.webkit)
    implementation(libs.coil.compose)
    // Coil 3 loads web images (sender logos) only with a network module.
    implementation(libs.coil.network)
    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)

    // Ltt.rs's data layer
    implementation(libs.room.runtime)
    implementation(libs.room.guava)
    implementation(libs.room.paging)
    annotationProcessor(libs.room.compiler)
    implementation(libs.work.runtime)
    implementation(libs.paging.runtime)
    implementation(libs.material)
    implementation(libs.preference)
    implementation(libs.appcompat)
    implementation(libs.biometric)
    implementation(libs.exifinterface)
    implementation(libs.tink.webpush)
    implementation(libs.firebase.messaging)
    implementation(libs.hsluv)
    implementation(libs.logback.android)
    implementation(libs.jmap.mua)
    implementation(libs.autocrypt.jmap)
    // S/MIME: checking signatures, decrypting, signing and encrypting (CMS), like Sterna.
    implementation("org.bouncycastle:bcpkix-jdk18on:1.80.2")
    implementation(libs.guava)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.jmap.mock.server)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.work.testing)
}

// Robolectric's Android runtime, downloaded by Gradle (cached, retried) and used offline by the tests.
val robolectricRuntime: Configuration by configurations.creating
dependencies {
    robolectricRuntime("org.robolectric:android-all-instrumented:17-robolectric-16653203-i7")
}
val robolectricJars = layout.buildDirectory.dir("robolectric-jars")
val copyRobolectricJars by tasks.registering(Copy::class) {
    from(robolectricRuntime)
    into(robolectricJars)
}
tasks.withType<Test>().configureEach {
    dependsOn(copyRobolectricJars)
    systemProperty("robolectric.offline", "true")
    systemProperty("roborazzi.test.record", "true")
    systemProperty("robolectric.dependency.dir", robolectricJars.get().asFile.absolutePath)
    maxHeapSize = "2g"
    // Each test class in its own JVM: Ltt.rs keeps app-wide singletons (Mua and database caches, a
    // shared executor) that one class's removed accounts and stopped servers must not leave to the next.
    forkEvery = 1
    // A failing test's full message in the log, so CI failures can be read without the report.
    testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
    // The JMAP libraries reach the tests twice (plain and Android-transformed); jmap-common reads a
    // registry from every copy and fails on duplicates, so keep one copy of each jar.
    doFirst {
        val all = classpath.files.toList()
        val plain = all.filter { it.path.contains("/modules-2/") }.map { it.name }.toSet()
        classpath = files(all.filterNot { it.path.contains("/transforms/") && it.name.startsWith("jmap-") && it.name in plain })
    }
}
