#!/usr/bin/env node
// Configures the generated Capacitor Android project (mobile/android/) for OpenFish v0.6.0:
// 1. AndroidManifest.xml: INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS, VIBRATE, usesCleartextTraffic="true", networkSecurityConfig, adjustResize
// 2. res/xml/network_security_config.xml: allows cleartext HTTP for LAN sync (http://<pc-ip>:5210)
// 3. app/build.gradle: versionName "0.6.0", versionCode 9
// 4. Launcher & adaptive icons across mdpi..xxxhdpi from ../desktop/assets/icon.png
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MOBILE_DIR = resolve(__dirname, '..')
const REPO_DIR = resolve(MOBILE_DIR, '..')
const ANDROID_DIR = join(MOBILE_DIR, 'android')
const APP_MAIN = join(ANDROID_DIR, 'app', 'src', 'main')

const rootPkg = JSON.parse(readFileSync(join(REPO_DIR, 'package.json'), 'utf8'))
const APP_VERSION = String(rootPkg.version || '0.7.1').trim()
const APP_VERSION_CODE = 11

if (!existsSync(ANDROID_DIR)) {
  console.error('[prepare-android] android/ not found yet. Run `npx cap add android` in mobile/ first.')
  process.exit(1)
}

function patchNetworkSecurityConfig() {
  const xmlDir = join(APP_MAIN, 'res', 'xml')
  mkdirSync(xmlDir, { recursive: true })
  const xmlPath = join(xmlDir, 'network_security_config.xml')
  const content = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
</network-security-config>
`
  writeFileSync(xmlPath, content, 'utf8')
  console.log('[prepare-android] Wrote res/xml/network_security_config.xml (cleartext LAN HTTP enabled)')
}

function patchAndroidManifest() {
  const manifestPath = join(APP_MAIN, 'AndroidManifest.xml')
  if (!existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`)
  }
  let xml = readFileSync(manifestPath, 'utf8')

  // Ensure permissions
  for (const perm of [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.VIBRATE',
  ]) {
    if (!xml.includes(perm)) {
      xml = xml.replace(
        /<manifest\b[^>]*>/,
        m => `${m}\n    <uses-permission android:name="${perm}" />`,
      )
    }
  }

  // Ensure usesCleartextTraffic="true" and networkSecurityConfig on <application>
  xml = xml.replace(/<application\b([^>]*)>/, (full, attrs) => {
    let next = attrs
    if (/android:usesCleartextTraffic=/.test(next)) {
      next = next.replace(/android:usesCleartextTraffic="[^"]*"/, 'android:usesCleartextTraffic="true"')
    } else {
      next += '\n        android:usesCleartextTraffic="true"'
    }
    if (!/android:networkSecurityConfig=/.test(next)) {
      next += '\n        android:networkSecurityConfig="@xml/network_security_config"'
    }
    return `<application${next}>`
  })

  // Ensure windowSoftInputMode="adjustResize" on MainActivity for smooth keyboard viewport sizing
  xml = xml.replace(/<activity\b([^>]*MainActivity[^>]*)>/, (full, attrs) => {
    let next = attrs
    if (/android:windowSoftInputMode=/.test(next)) {
      next = next.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"')
    } else {
      next += '\n            android:windowSoftInputMode="adjustResize"'
    }
    return `<activity${next}>`
  })

  writeFileSync(manifestPath, xml, 'utf8')
  console.log('[prepare-android] Patched AndroidManifest.xml (INTERNET + POST_NOTIFICATIONS + VIBRATE + usesCleartextTraffic="true" + adjustResize)')
}

function patchBuildGradle() {
  const gradleCandidates = [
    join(ANDROID_DIR, 'app', 'build.gradle'),
    join(ANDROID_DIR, 'app', 'build.gradle.kts'),
  ]
  const gradlePath = gradleCandidates.find(existsSync)
  if (!gradlePath) return

  let src = readFileSync(gradlePath, 'utf8')
  src = src
    .replace(/versionCode\s*=?\s*\d+/, m => (m.includes('=') ? `versionCode = ${APP_VERSION_CODE}` : `versionCode ${APP_VERSION_CODE}`))
    .replace(/versionName\s*=?\s*["'][^"']*["']/, m => (m.includes('=') ? `versionName = "${APP_VERSION}"` : `versionName "${APP_VERSION}"`))
  writeFileSync(gradlePath, src, 'utf8')
  console.log(`[prepare-android] Updated ${gradlePath.endsWith('.kts') ? 'build.gradle.kts' : 'build.gradle'} -> v${APP_VERSION} (${APP_VERSION_CODE})`)
}

function patchLauncherBackground() {
  const valuesBgPath = join(APP_MAIN, 'res', 'values', 'ic_launcher_background.xml')
  mkdirSync(dirname(valuesBgPath), { recursive: true })
  writeFileSync(
    valuesBgPath,
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#7AB2F7</color>
</resources>
`,
    'utf8',
  )

  const drawableBgPath = join(APP_MAIN, 'res', 'drawable', 'ic_launcher_background.xml')
  mkdirSync(dirname(drawableBgPath), { recursive: true })
  writeFileSync(
    drawableBgPath,
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <gradient
        android:type="linear"
        android:angle="270"
        android:startColor="#A3CDFF"
        android:endColor="#609EF1" />
</shape>
`,
    'utf8',
  )

  // Point Android 8+ adaptive launcher icons to the gradient background + safe-zone padded foreground
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`
  const anydpiDir = join(APP_MAIN, 'res', 'mipmap-anydpi-v26')
  mkdirSync(anydpiDir, { recursive: true })
  writeFileSync(join(anydpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8')
  writeFileSync(join(anydpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8')

  // Remove unused default Capacitor foreground vector so no stale drawable lingers
  const staleFg = join(APP_MAIN, 'res', 'drawable-v24', 'ic_launcher_foreground.xml')
  if (existsSync(staleFg)) rmSync(staleFg, { force: true })
}

function hasSips() {
  try {
    execFileSync('sips', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function resizePng(srcPath, destPath, sizePx) {
  mkdirSync(dirname(destPath), { recursive: true })
  if (useSips) {
    try {
      execFileSync('sips', ['-s', 'format', 'png', '-z', String(sizePx), String(sizePx), srcPath, '--out', destPath], { stdio: 'ignore' })
      return
    } catch { /* fallback to direct copy */ }
  }
  copyFileSync(srcPath, destPath)
}

const useSips = hasSips()

function installAppIcons() {
  const adaptiveFg = join(MOBILE_DIR, 'assets', 'android-foreground-432.png')
  const legacyRound = join(MOBILE_DIR, 'assets', 'android-round-512.png')
  const webIcon512 = join(REPO_DIR, 'web', 'public', 'art', 'icons', 'icon-512.png')
  const desktopIcon = join(REPO_DIR, 'desktop', 'assets', 'icon.png')
  const maskable512 = join(REPO_DIR, 'web', 'public', 'art', 'icons', 'icon-maskable-512.png')

  const baseSrc = existsSync(webIcon512) ? webIcon512 : desktopIcon
  const roundSrc = existsSync(legacyRound) ? legacyRound : baseSrc
  const fgSrc = existsSync(adaptiveFg) ? adaptiveFg : (existsSync(maskable512) ? maskable512 : baseSrc)
  if (!existsSync(baseSrc)) {
    console.warn('[prepare-android] Warning: source icon not found, keeping default icons.')
    return
  }

  const densities = [
    { dir: 'mipmap-mdpi', launcher: 48, foreground: 108 },
    { dir: 'mipmap-hdpi', launcher: 72, foreground: 162 },
    { dir: 'mipmap-xhdpi', launcher: 96, foreground: 216 },
    { dir: 'mipmap-xxhdpi', launcher: 144, foreground: 324 },
    { dir: 'mipmap-xxxhdpi', launcher: 192, foreground: 432 },
  ]

  const resDir = join(APP_MAIN, 'res')
  for (const d of densities) {
    const targetDir = join(resDir, d.dir)
    mkdirSync(targetDir, { recursive: true })
    // Remove duplicate default .webp launcher icons if present so aapt2 never hits duplicate resource errors
    for (const file of readdirSync(targetDir)) {
      if (/^ic_launcher.*\.(webp|xml)$/i.test(file)) {
        rmSync(join(targetDir, file), { force: true })
      }
    }
    resizePng(baseSrc, join(targetDir, 'ic_launcher.png'), d.launcher)
    resizePng(roundSrc, join(targetDir, 'ic_launcher_round.png'), d.launcher)
    resizePng(fgSrc, join(targetDir, 'ic_launcher_foreground.png'), d.foreground)
  }
  patchLauncherBackground()
  console.log(`[prepare-android] Generated OpenFish whale adaptive icons across mdpi..xxxhdpi (fg: ${existsSync(adaptiveFg) ? 'padded-432' : 'fallback'}, resizer: ${useSips ? 'sips' : 'copy'})`)
}

function installMainActivity() {
  const src = join(MOBILE_DIR, 'android-src', 'MainActivity.java')
  if (!existsSync(src)) return
  const dest = join(APP_MAIN, 'java', 'app', 'openfish', 'android', 'MainActivity.java')
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
  console.log('[prepare-android] Installed MainActivity.java (OpenFishNative backup export/share bridge)')
}

patchNetworkSecurityConfig()
patchAndroidManifest()
patchBuildGradle()
installAppIcons()
installMainActivity()
console.log('[prepare-android] Android project ready for ./gradlew assembleDebug!')
