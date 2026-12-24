/* PDF 줄이기 안드로이드 앱
 *
 * 웹앱(pdf/)을 APK 안에 그대로 넣고 WebView 로 띄운다. 압축은 폰 안에서만 하고, 인터넷은 앱 업데이트 확인에만 쓴다.
 * 웹 파일은 빌드할 때마다 build/web 으로 복사해서 assets 로 쓴다 (android/ 자신과 시험은 빼고).
 */
plugins {
    id("com.android.application")
}

// 깃허브 액션이 빌드할 때마다 1씩 오른다. 앱 버전(versionCode·versionName)에 쓰고,
// 워크플로가 릴리스에 올리는 version.json 도 같은 번호를 쓴다 (앱 안 업데이트 버튼이 이걸로 새 버전을 안다)
val appBuild = 1 + (System.getenv("GITHUB_RUN_NUMBER") ?: "0").toInt()

val copyWeb by tasks.registering(Sync::class) {
    from(rootDir.parentFile) {
        exclude("android/**", "tools/**", "test/**", "README.md")
    }
    into(layout.buildDirectory.dir("web"))
}

android {
    namespace = "io.github.gititit11.pdfshrink"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.gititit11.pdfshrink"
        minSdk = 24
        // 35 로 올리면 안드로이드 15 가 화면을 상태 표시줄 밑까지 늘려서 위쪽이 가려진다
        targetSdk = 34
        versionCode = appBuild
        versionName = "1.0.$appBuild"
    }

    signingConfigs {
        // 서명 키를 저장소에 고정해 둔다. 빌드할 때마다 키가 바뀌면 새 버전을 덮어 설치할 수 없다
        getByName("debug") {
            storeFile = file("pdf-debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("web"))

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.13.1") // FileProvider (공유, 앱 업데이트 설치)
}
