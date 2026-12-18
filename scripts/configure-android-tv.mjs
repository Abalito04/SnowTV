import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MANIFEST_PATH = path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const DRAWABLE_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'drawable');
const VALUES_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'values');

if (!fs.existsSync(MANIFEST_PATH)) {
  console.error('No se encontró AndroidManifest.xml. Ejecutá primero: npx cap add android');
  process.exit(1);
}

// 1. Crear banner horizontal vectorial 320x180 para Android TV / Google TV (Negro + Turquesa/Verde)
fs.mkdirSync(DRAWABLE_DIR, { recursive: true });
fs.mkdirSync(VALUES_DIR, { recursive: true });

const tvBannerXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="320dp"
    android:height="180dp"
    android:viewportWidth="320"
    android:viewportHeight="180">
    <path
        android:fillColor="#030506"
        android:pathData="M0,0h320v180h-320z" />
    <path
        android:fillColor="#081C20"
        android:pathData="M0,115 C90,85 210,145 320,95 L320,180 L0,180 Z" />
    <path
        android:fillColor="#00E5FF"
        android:pathData="M160,34 L165,34 L165,106 L160,106 Z" />
    <path
        android:fillColor="#00E676"
        android:pathData="M128,67 L197,67 L197,73 L128,73 Z" />
    <path
        android:strokeColor="#00F5D4"
        android:strokeWidth="5"
        android:strokeLineCap="round"
        android:pathData="M138,46 L187,94 M187,46 L138,94" />
    <path
        android:fillColor="#030506"
        android:strokeColor="#00E5FF"
        android:strokeWidth="4"
        android:pathData="M162.5,58 A12,12 0 1,1 162.49,58 Z" />
    <path
        android:fillColor="#00E676"
        android:pathData="M108,132 L212,132 L212,140 L108,140 Z" />
</vector>
`;

fs.writeFileSync(path.join(DRAWABLE_DIR, 'tv_banner.xml'), tvBannerXml, 'utf-8');

// 2. Parchear AndroidManifest.xml para soportar Celular Android + Android TV + HTTP Wi-Fi local
let manifest = fs.readFileSync(MANIFEST_PATH, 'utf-8');

// Agregar <uses-feature> para Android TV (touchscreen y leanback opcionales para que sirva en ambos!)
const tvFeatures = `
    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
    <uses-feature android:name="android.software.leanback" android:required="false" />
`;

if (!manifest.includes('android.software.leanback')) {
  manifest = manifest.replace('<application', `${tvFeatures}\n    <application`);
}

// Habilitar usesCleartextTraffic="true" y banner de Android TV en <application>
if (!manifest.includes('android:usesCleartextTraffic')) {
  manifest = manifest.replace(
    '<application',
    '<application\n        android:usesCleartextTraffic="true"\n        android:banner="@drawable/tv_banner"'
  );
} else if (!manifest.includes('android:banner=')) {
  manifest = manifest.replace('<application', '<application\n        android:banner="@drawable/tv_banner"');
}

// Agregar LEANBACK_LAUNCHER junto al LAUNCHER normal para que aparezca en el menú principal de Android TV
if (!manifest.includes('android.intent.category.LEANBACK_LAUNCHER')) {
  manifest = manifest.replace(
    '<category android:name="android.intent.category.LAUNCHER" />',
    '<category android:name="android.intent.category.LAUNCHER" />\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />'
  );
}

fs.writeFileSync(MANIFEST_PATH, manifest, 'utf-8');

// 3. Configurar MainActivity.java para interceptar el botón físico "Atrás" del control remoto de Android TV y celular
//    sin cerrar la app de golpe cuando el usuario solo quiere cerrar Subtítulos, el Reproductor o una Ficha.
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
console.log('✅ AndroidManifest.xml, MainActivity (botón Atrás TV) y banner configurados correctamente.');
