import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const RES_ANDROID_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
const MANIFEST_PATH = path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const DRAWABLE_DIR = path.join(RES_ANDROID_DIR, 'drawable');
const DRAWABLE_XHDPI_DIR = path.join(RES_ANDROID_DIR, 'drawable-xhdpi');
const DRAWABLE_XXHDPI_DIR = path.join(RES_ANDROID_DIR, 'drawable-xxhdpi');
const DRAWABLE_NODPI_DIR = path.join(RES_ANDROID_DIR, 'drawable-nodpi');
const VALUES_DIR = path.join(RES_ANDROID_DIR, 'values');

if (!fs.existsSync(MANIFEST_PATH)) {
  console.error('No se encontró AndroidManifest.xml. Ejecutá primero: npx cap add android');
  process.exit(1);
}

fs.mkdirSync(DRAWABLE_DIR, { recursive: true });
fs.mkdirSync(DRAWABLE_XHDPI_DIR, { recursive: true });
fs.mkdirSync(DRAWABLE_XXHDPI_DIR, { recursive: true });
fs.mkdirSync(DRAWABLE_NODPI_DIR, { recursive: true });
fs.mkdirSync(VALUES_DIR, { recursive: true });

// 1. Instalar el nuevo Banner HD 16:9 de SnowTV para el menú principal de Android TV / Google TV
const oldVectorBanner = path.join(DRAWABLE_DIR, 'tv_banner.xml');
if (fs.existsSync(oldVectorBanner)) {
  fs.unlinkSync(oldVectorBanner);
}

const banner640 = path.join(ROOT, 'resources', 'tv-banner-640x360.png');
const banner960 = path.join(ROOT, 'resources', 'tv-banner-960x540.png');

if (fs.existsSync(banner640)) {
  fs.copyFileSync(banner640, path.join(DRAWABLE_DIR, 'tv_banner.png'));
  fs.copyFileSync(banner640, path.join(DRAWABLE_XHDPI_DIR, 'tv_banner.png'));
}
if (fs.existsSync(banner960)) {
  fs.copyFileSync(banner960, path.join(DRAWABLE_XXHDPI_DIR, 'tv_banner.png'));
}

// 2. Configurar Splash Nativo impecable en negro puro (#000000) tanto en Android 9-11 como en Android 12/13/14+
const splashA12 = path.join(ROOT, 'resources', 'splash-android12.png');
const stylesXmlPath = path.join(VALUES_DIR, 'styles.xml');

if (fs.existsSync(splashA12)) {
  fs.copyFileSync(splashA12, path.join(DRAWABLE_NODPI_DIR, 'snowtv_splash_icon.png'));
}

if (fs.existsSync(stylesXmlPath)) {
  let stylesXml = fs.readFileSync(stylesXmlPath, 'utf-8');

  stylesXml = stylesXml.replace(
    /<style name="AppTheme\.NoActionBar"[\s\S]*?<\/style>/,
    `<style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:windowBackground">@android:color/black</item>
        <item name="android:statusBarColor">@android:color/black</item>
        <item name="android:navigationBarColor">@android:color/black</item>
    </style>`
  );

  const splashIconRef = fs.existsSync(splashA12)
    ? '@drawable/snowtv_splash_icon'
    : '@mipmap/ic_launcher';

  stylesXml = stylesXml.replace(
    /<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/,
    `<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="android:windowBackground">@android:color/black</item>
        <item name="windowSplashScreenBackground">@android:color/black</item>
        <item name="windowSplashScreenAnimatedIcon">${splashIconRef}</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>`
  );

  fs.writeFileSync(stylesXmlPath, stylesXml, 'utf-8');
}

// 3. Parchear AndroidManifest.xml para soportar Celular Android + Android TV + HTTP Wi-Fi local
let manifest = fs.readFileSync(MANIFEST_PATH, 'utf-8');

const tvFeatures = `
    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
    <uses-feature android:name="android.software.leanback" android:required="false" />
`;

if (!manifest.includes('android.software.leanback')) {
  manifest = manifest.replace('<application', `${tvFeatures}\n    <application`);
}

if (!manifest.includes('android:usesCleartextTraffic')) {
  manifest = manifest.replace(
    '<application',
    '<application\n        android:usesCleartextTraffic="true"\n        android:banner="@drawable/tv_banner"'
  );
} else if (!manifest.includes('android:banner=')) {
  manifest = manifest.replace('<application', '<application\n        android:banner="@drawable/tv_banner"');
}

if (!manifest.includes('android.intent.category.LEANBACK_LAUNCHER')) {
  manifest = manifest.replace(
    '<category android:name="android.intent.category.LAUNCHER" />',
    '<category android:name="android.intent.category.LAUNCHER" />\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />'
  );
}

fs.writeFileSync(MANIFEST_PATH, manifest, 'utf-8');

// 4. Configurar MainActivity.java para interceptar el botón físico "Atrás" del control remoto de Android TV y celular
const MAIN_ACTIVITY_PATH = path.join(
  ROOT,
  'android',
  'app',
  'src',
  'main',
  'java',
  'com',
  'snowtv',
  'app',
  'MainActivity.java'
);

if (!fs.existsSync(MAIN_ACTIVITY_PATH)) {
  console.error('No se encontró MainActivity.java en:', MAIN_ACTIVITY_PATH);
  process.exit(1);
}

const mainActivityJava = `package com.snowtv.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    finish();
                    return;
                }

                webView.evaluateJavascript(
                    "(function(){ try { return window.__SNOWTV_HANDLE_BACK__ ? Boolean(window.__SNOWTV_HANDLE_BACK__(true)) : false; } catch(e) { return false; } })()",
                    value -> {
                        if ("true".equals(value)) {
                            return;
                        }
                        finish();
                    }
                );
            }
        });
    }
}
`;

fs.writeFileSync(MAIN_ACTIVITY_PATH, mainActivityJava, 'utf-8');
console.log('✅ AndroidManifest.xml, Banner HD TV, Splash Negro Puro y botón Atrás configurados.');
