# OpenFish Android (`mobile/`)

Capacitor 7 Android project for **OpenFish**, supporting **Dual Mode** (`standalone` on-device + `lan` Wi-Fi sync with PC) and **4 languages** (`简体中文` · `繁體中文` · `English` · `日本語`).

## Build Debug APK

```bash
# 1. Build the web frontend from repo root
npm run build -w web

# 2. Install Capacitor dependencies & initialize Android project
cd mobile
npm install
npx cap add android
npx cap sync android
node scripts/prepare-android.mjs

# 3. Assemble APK
cd android
./gradlew assembleDebug
# Output: mobile/android/app/build/outputs/apk/debug/app-debug.apk
```
