import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");
const androidRoot = path.join(frontendRoot, "android");
const appJavaDir = path.join(
  androidRoot,
  "app",
  "src",
  "main",
  "java",
  "com",
  "justnotes",
  "app"
);

if (!fs.existsSync(androidRoot)) {
  console.error("Error: frontend/android does not exist. Run `npx cap add android` first.");
  process.exit(1);
}

// 1. Copy native Capacitor plugins into the generated Android project
fs.mkdirSync(appJavaDir, { recursive: true });
for (const pluginFile of ["DeviceRamPlugin.java", "LocalAiPlugin.java", "LlamaBridge.java"]) {
  const srcPlugin = path.join(frontendRoot, "android-native", pluginFile);
  const dstPlugin = path.join(appJavaDir, pluginFile);
  fs.copyFileSync(srcPlugin, dstPlugin);
  console.log(`Copied ${pluginFile} ->`, dstPlugin);
}

// 1a. Install the JustNotes launcher icons into the generated Android project.
const iconResources = [
  ["drawable", "ic_justnotes_foreground.xml"],
  ["mipmap-anydpi-v21", "ic_launcher.xml"],
  ["mipmap-anydpi-v26", "ic_launcher.xml"],
  ["values", "justnotes_icons.xml"]
];
for (const [resourceDir, resourceFile] of iconResources) {
  const srcResource = path.join(frontendRoot, "android-native", "res", resourceDir, resourceFile);
  const dstDir = path.join(androidRoot, "app", "src", "main", "res", resourceDir);
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(srcResource, path.join(dstDir, resourceFile));
}
console.log("Installed JustNotes Android launcher icons.");

// 1b. Copy C++ JNI llama.cpp bridge files (compiled automatically when llama.cpp source is present)
const appCppDir = path.join(androidRoot, "app", "src", "main", "cpp");
fs.mkdirSync(appCppDir, { recursive: true });
for (const cppFile of ["CMakeLists.txt", "llama_jni.cpp"]) {
  const srcCpp = path.join(frontendRoot, "android-native", "cpp", cppFile);
  const dstCpp = path.join(appCppDir, cppFile);
  fs.copyFileSync(srcCpp, dstCpp);
  console.log(`Copied cpp/${cppFile} ->`, dstCpp);
}

// 2. Register native plugins and enable display refresh-rate matching inside MainActivity.java (Capacitor 6)
const mainActivityPath = path.join(appJavaDir, "MainActivity.java");
if (fs.existsSync(mainActivityPath)) {
  let java = fs.readFileSync(mainActivityPath, "utf8");
  let javaChanged = false;

  const missing = ["DeviceRamPlugin.class", "LocalAiPlugin.class"].filter(
    (cls) => !java.includes(cls)
  );
  if (missing.length > 0) {
    if (!java.includes("import android.os.Bundle;")) {
      java = java.replace(
        "import com.getcapacitor.BridgeActivity;",
        "import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;"
      );
    }
    const registrations = missing.map((cls) => `registerPlugin(${cls});`).join("\n        ");
    if (java.includes("protected void onCreate(Bundle savedInstanceState)")) {
      java = java.replace(
        /super\.onCreate\(savedInstanceState\);/,
        `${registrations}\n        super.onCreate(savedInstanceState);`
      );
    } else {
      java = java.replace(
        /public class MainActivity extends BridgeActivity\s*\{\s*\}/,
        `public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        ${registrations}\n        super.onCreate(savedInstanceState);\n    }\n}`
      );
    }
    javaChanged = true;
    console.log("Patched MainActivity.java to register:", missing.join(", "));
  } else {
    console.log("MainActivity.java already registers all native plugins.");
  }

  // Match the device's highest supported display refresh rate (90Hz / 120Hz / 144Hz) at current resolution.
  if (!java.includes("enableMaxDisplayRefreshRate")) {
    const refreshImports = [
      "import android.os.Build;",
      "import android.view.Display;",
      "import android.view.Window;",
      "import android.view.WindowManager;"
    ].filter((imp) => !java.includes(imp));

    if (refreshImports.length > 0) {
      java = java.replace(
        "import com.getcapacitor.BridgeActivity;",
        `${refreshImports.join("\n")}\nimport com.getcapacitor.BridgeActivity;`
      );
    }

    if (java.includes("super.onCreate(savedInstanceState);")) {
      java = java.replace(
        "super.onCreate(savedInstanceState);",
        "super.onCreate(savedInstanceState);\n        enableMaxDisplayRefreshRate();"
      );
    }

    const refreshMethods = `
    @Override
    public void onResume() {
        super.onResume();
        enableMaxDisplayRefreshRate();
    }

    @SuppressWarnings("deprecation")
    private void enableMaxDisplayRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return;
        }
        Window window = getWindow();
        if (window == null) {
            return;
        }
        Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? getDisplay()
            : getWindowManager().getDefaultDisplay();
        if (display == null) {
            display = getWindowManager().getDefaultDisplay();
        }
        if (display == null) {
            return;
        }
        Display.Mode currentMode = display.getMode();
        Display.Mode bestMode = currentMode;
        for (Display.Mode mode : display.getSupportedModes()) {
            if (mode.getPhysicalWidth() == currentMode.getPhysicalWidth()
                && mode.getPhysicalHeight() == currentMode.getPhysicalHeight()
                && mode.getRefreshRate() > bestMode.getRefreshRate()) {
                bestMode = mode;
            }
        }
        WindowManager.LayoutParams params = window.getAttributes();
        boolean changed = false;
        if (params.preferredDisplayModeId != bestMode.getModeId()) {
            params.preferredDisplayModeId = bestMode.getModeId();
            changed = true;
        }
        if (Math.abs(params.preferredRefreshRate - bestMode.getRefreshRate()) > 0.5f) {
            params.preferredRefreshRate = bestMode.getRefreshRate();
            changed = true;
        }
        if (changed) {
            window.setAttributes(params);
        }
    }
`;

    const lastBrace = java.lastIndexOf("}");
    if (lastBrace !== -1) {
      java = `${java.slice(0, lastBrace)}${refreshMethods}}\n`;
      javaChanged = true;
      console.log("Patched MainActivity.java to match display refresh rate (up to 120Hz+).");
    }
  } else {
    console.log("MainActivity.java already enables max display refresh rate.");
  }

  if (javaChanged) {
    fs.writeFileSync(mainActivityPath, java, "utf8");
  }
} else {
  console.warn("Warning: MainActivity.java not found at", mainActivityPath);
}

// 3. Patch AndroidManifest.xml (largeHeap for local inference + optional local LAN API)
const manifestPath = path.join(androidRoot, "app", "src", "main", "AndroidManifest.xml");
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, "utf8");
  let changed = false;

  if (!manifest.includes('android:usesCleartextTraffic=')) {
    manifest = manifest.replace(
      "<application",
      '<application\n        android:usesCleartextTraffic="true"'
    );
    changed = true;
  }

  if (!manifest.includes('android:largeHeap=')) {
    manifest = manifest.replace(
      "<application",
      '<application\n        android:largeHeap="true"'
    );
    changed = true;
  }

  if (!manifest.includes('android:hardwareAccelerated=')) {
    manifest = manifest.replace(
      "<application",
      '<application\n        android:hardwareAccelerated="true"'
    );
    changed = true;
  }

  if (!manifest.includes("android.permission.INTERNET")) {
    manifest = manifest.replace(
      "</manifest>",
      '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>'
    );
    changed = true;
  }

  if (!manifest.includes("android.permission.RECORD_AUDIO")) {
    manifest = manifest.replace(
      "</manifest>",
      '    <uses-permission android:name="android.permission.RECORD_AUDIO" />\n</manifest>'
    );
    changed = true;
  }

  if (!manifest.includes("android.permission.WAKE_LOCK")) {
    manifest = manifest.replace(
      "</manifest>",
      '    <uses-permission android:name="android.permission.WAKE_LOCK" />\n</manifest>'
    );
    changed = true;
  }

  for (const [attribute, value] of [
    ["android:icon", "@mipmap/ic_launcher"],
    ["android:roundIcon", "@mipmap/ic_launcher_round"]
  ]) {
    const attributePattern = new RegExp(`(${attribute}=")[^"]*(")`);
    const updatedManifest = attributePattern.test(manifest)
      ? manifest.replace(attributePattern, `$1${value}$2`)
      : manifest.replace(
          /<application\b([^>]*)>/,
          `<application$1 ${attribute}="${value}">`
        );
    if (updatedManifest !== manifest) changed = true;
    manifest = updatedManifest;
  }

  if (changed) {
    fs.writeFileSync(manifestPath, manifest, "utf8");
    console.log("Patched AndroidManifest.xml.");
  } else {
    console.log("AndroidManifest.xml already patched.");
  }
} else {
  console.warn("Warning: AndroidManifest.xml not found at", manifestPath);
}

// 4b. Bump Capacitor variables.gradle minSdkVersion from 22 -> 24 (required for posix_madvise in llama.cpp)
const variablesGradlePath = path.join(androidRoot, "variables.gradle");
if (fs.existsSync(variablesGradlePath)) {
  let vars = fs.readFileSync(variablesGradlePath, "utf8");
  const updated = vars.replace(/minSdkVersion\s*=\s*(?:1\d|2[0-3])\b/, "minSdkVersion = 24");
  if (updated !== vars) {
    fs.writeFileSync(variablesGradlePath, updated, "utf8");
    console.log("Bumped minSdkVersion to 24 in android/variables.gradle.");
  }
}

// 4. Enable CMake NDK build in app/build.gradle ONLY when llama.cpp source is present
const appGradlePath = path.join(androidRoot, "app", "build.gradle");
const llamaCmake = path.join(appCppDir, "llama.cpp", "CMakeLists.txt");
if (fs.existsSync(appGradlePath) && fs.existsSync(llamaCmake)) {
  let gradle = fs.readFileSync(appGradlePath, "utf8");
  if (!gradle.includes("src/main/cpp/CMakeLists.txt")) {
    const cmakeBlock = `
    externalNativeBuild {
        cmake {
            path file("src/main/cpp/CMakeLists.txt")
            version "3.22.1"
        }
    }
    ndkVersion "26.1.10909125"
`;
    const ndkBlock = `
        ndk {
            abiFilters "arm64-v8a"
        }
        externalNativeBuild {
            cmake {
                cppFlags "-std=c++17 -O3"
                arguments "-DANDROID_STL=c++_shared", "-DANDROID_PLATFORM=android-24", "-DCMAKE_BUILD_TYPE=Release"
            }
        }
`;
    gradle = gradle.replace(/defaultConfig\s*\{/, (m) => `${m}${ndkBlock}`);
    gradle = gradle.replace(/android\s*\{/, (m) => `${m}${cmakeBlock}`);
    fs.writeFileSync(appGradlePath, gradle, "utf8");
    console.log("Patched app/build.gradle to compile native llama.cpp (arm64-v8a).");
  } else {
    console.log("app/build.gradle already configured for native llama.cpp.");
  }
} else {
  console.log("Skipped CMake patch (llama.cpp source not present).");
}
