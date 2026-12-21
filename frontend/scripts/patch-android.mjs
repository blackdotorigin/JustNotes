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
for (const pluginFile of ["DeviceRamPlugin.java", "LocalAiPlugin.java"]) {
  const srcPlugin = path.join(frontendRoot, "android-native", pluginFile);
  const dstPlugin = path.join(appJavaDir, pluginFile);
  fs.copyFileSync(srcPlugin, dstPlugin);
  console.log(`Copied ${pluginFile} ->`, dstPlugin);
}

// 2. Register native plugins inside MainActivity.java (Capacitor 6)
const mainActivityPath = path.join(appJavaDir, "MainActivity.java");
if (fs.existsSync(mainActivityPath)) {
  let java = fs.readFileSync(mainActivityPath, "utf8");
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
    fs.writeFileSync(mainActivityPath, java, "utf8");
    console.log("Patched MainActivity.java to register:", missing.join(", "));
  } else {
    console.log("MainActivity.java already registers all native plugins.");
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
