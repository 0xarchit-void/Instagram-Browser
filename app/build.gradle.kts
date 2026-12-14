plugins {
    id("com.android.application") version "9.0.1"
}

// JavaScript assets ship minified (Terser via tools/minify-js.mjs); the sources under
// src/main/assets stay readable and are never modified. The generated directory below
// replaces the assets source set, so every variant packages the minified copies.
val minifyJsAssets by tasks.registering(Exec::class) {
    description = "Minifies JavaScript assets for the APK"
    group = "build"
    val inputDir = layout.projectDirectory.dir("src/main/assets")
    val outputDir = layout.buildDirectory.dir("generated/assets/minified")
    inputs.dir(inputDir)
    outputs.dir(outputDir)
    commandLine(
        "node",
        rootProject.file("tools/minify-js.mjs").absolutePath,
        inputDir.asFile.absolutePath,
        outputDir.get().asFile.absolutePath
    )
}

tasks.matching { it.name != "minifyJsAssets" && (it.name.contains("Assets") || it.name.contains("Lint", ignoreCase = true)) }
    .configureEach { dependsOn(minifyJsAssets) }

android {
    sourceSets {
        getByName("main") {
            assets.directories.clear()
            assets.directories.add(layout.buildDirectory.dir("generated/assets/minified").get().asFile.absolutePath)
        }
    }

    namespace = "app.instagrambrowser"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.instagrambrowser"
        minSdk = 33
        targetSdk = 36
        // CI sets these from the release tag; local builds default to 1 / "1.0".
        versionCode = providers.environmentVariable("APP_VERSION_CODE").orNull?.toIntOrNull() ?: 1
        versionName = providers.environmentVariable("APP_VERSION_NAME").orElse("1.0.0").get()
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
        getByName("debug") {
            isDebuggable = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.activity:activity:1.10.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.2.0")
    implementation("androidx.datastore:datastore-preferences:1.1.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:5.3.2")
}
