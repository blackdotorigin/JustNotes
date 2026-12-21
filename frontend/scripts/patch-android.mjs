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

// 1. Copy native DeviceRamPlugin.java into the Capacitor Android project
fs.mkdirSync(appJavaDir, { recursive: true });
const srcPlugin = path.join(frontendRoot, "android-native", "DeviceRamPlugin.java");
const dstPlugin = path.join(appJavaDir, "DeviceRamPlugin.java");
fs.copyFileSync(srcPlugin, dstPlugin);
console.log("Copied DeviceRamPlugin.java ->", dstPlugin);

// 2. Register DeviceRamPlugin inside MainActivity.java (Capacitor 6)
const mainActivityPath = path.join(appJavaDir, "MainActivity.java");
if (fs.existsSync(mainActivityPath)) {
  let java = fs.readFileSync(mainActivityPath, "utf8");
  if (!java.includes("DeviceRamPlugin.class")) {
    if (!java.includes("import android.os.Bundle;")) {
      java = java.replace(
        "import com.getcapacitor.BridgeActivity;",
        "import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;"
      );
    }
    if (java.includes("protected void onCreate(Bundle savedInstanceState)")) {
      java = java.replace(
        /super\.onCreate\(savedInstanceState\);/,
        "registerPlugin(DeviceRamPlugin.class);\n        super.onCreate(savedInstanceState);"
      );
    } else {
      java = java.replace(
        /public class MainActivity extends BridgeActivity\s*\{\s*\}/,
        `public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(DeviceRamPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n}`
      );
    }
    fs.writeFileSync(mainActivityPath, java, "utf8");
    console.log("Patched MainActivity.java to register DeviceRamPlugin.");
  } else {
    console.log("MainActivity.java already registers DeviceRamPlugin.");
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

  if (!manifest.includes("android.permission.INTERNET")) {
    manifest = manifest.replace(
      "</manifest>",
      '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>'
    );
    changed = true;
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
