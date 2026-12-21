import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.justnotes.app",
  appName: "JustNotes",
  webDir: "dist",
  server: {
    androidScheme: "https"
  },
  android: {
    backgroundColor: "#eff4ef",
    allowMixedContent: true
  }
};

export default config;
