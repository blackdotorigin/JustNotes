# JustNotes Native Android

This is a separate Android app built with Kotlin and Jetpack Compose. It talks to the existing JustNotes API; it does not embed or depend on the React/Capacitor UI.

## Open and run

1. Open `kotlin-app/` in Android Studio (JDK 17 and Android SDK 35).
2. Let Android Studio sync the Gradle project.
3. Run the `app` configuration on an emulator or Android device.
4. Sign in with a JustNotes account, or create one. The server URL defaults to the current hosted JustNotes API and can be changed on the sign-in screen.

For a local server running on the Android emulator, use `http://10.0.2.2:8080`. For physical devices and remote servers, use an HTTPS URL.

## First native release slice

- Native sign-in and account creation
- Persistent session and server URL
- Native notes list, create, read, and edit
- Compose screens using lazy lists and lifecycle-aware state collection

Video processing, attachments, AI settings, and offline note editing are not yet part of this initial slice.
