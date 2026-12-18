import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const RES_DIR = path.join(ROOT, 'resources');
const PUBLIC_DIR = path.join(ROOT, 'public');

fs.mkdirSync(RES_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

function pickExisting(candidates) {
  for (const name of candidates) {
    const full = path.join(RES_DIR, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function runFfmpeg(inputPath, vfFilter, outputPath) {
  execFileSync(
    ffmpegPath,
    ['-y', '-i', inputPath, '-vf', vfFilter, '-frames:v', '1', outputPath],
    { stdio: 'ignore' }
  );
}

const iconSrc = pickExisting(['icon.jpeg', 'icon.png', 'icon.jpg']);
const tvBannerSrc = pickExisting(['tv-banner.jpeg', 'tv-banner.png', 'tv-banner.jpg', 'splash.jpeg']);
const splashSrc = pickExisting(['splash.jpeg', 'splash.jpg', 'tv-banner.jpeg', 'icon.jpeg']);

if (!iconSrc) {
  console.log('ℹ️ No se encontró imagen base en resources/, omitiendo generación de íconos.');
  process.exit(0);
}

console.log('🎨 Generando íconos HD, Banner Android TV 16:9 y Splash grande sin márgenes muertos...');

// 1. Ícono del Celular (Adaptive + Legacy) y Favicon:
//    Enfocamos directo el copo de cristal 3D con el botón Play central de icon.jpeg (sin el texto de abajo,
//    ya que Android escribe "SnowTV" debajo del ícono), logrando que el símbolo se vea 3x más grande y súper nítido.
const ICON_SYMBOL_CROP = 'crop=iw*0.292:ih*0.292:iw*0.354:ih*0.308';

runFfmpeg(
  iconSrc,
  `${ICON_SYMBOL_CROP},scale=660:660:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black`,
  path.join(RES_DIR, 'icon-foreground.png')
);

runFfmpeg(
  iconSrc,
  'scale=1024:1024,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill',
  path.join(RES_DIR, 'icon-background.png')
);

runFfmpeg(
  iconSrc,
  `${ICON_SYMBOL_CROP},scale=880:880:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black`,
  path.join(RES_DIR, 'icon-only.png')
);

runFfmpeg(
  iconSrc,
  `${ICON_SYMBOL_CROP},scale=720:720:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black`,
  path.join(RES_DIR, 'icon.png')
);

// 2. Splash nativo Android 12/13/14+: recorte exacto al borde del logo completo para llenar al 100% el círculo central de arranque
runFfmpeg(
  iconSrc,
  'crop=iw*0.41:ih*0.41:iw*0.295:ih*0.298,scale=576:576:force_original_aspect_ratio=decrease:flags=lanczos,pad=864:864:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'splash-android12.png')
);

// 3. Banner horizontal 16:9 en Alta Definición para el menú principal de Smart TV (Android TV / Google TV)
const effectiveBannerSrc = tvBannerSrc || splashSrc || iconSrc;
runFfmpeg(
  effectiveBannerSrc,
  'scale=640:360:force_original_aspect_ratio=increase:flags=lanczos,crop=640:360',
  path.join(RES_DIR, 'tv-banner-640x360.png')
);

runFfmpeg(
  effectiveBannerSrc,
  'scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720',
  path.join(RES_DIR, 'tv-banner-960x540.png')
);

// 4. Splash nativo universal 2732x2732: quitamos primero el marco negro vacío de splash.jpeg (crop=iw*0.60:ih*0.52)
//    y lo escalamos a 1120px reales de logo para que se vea GRANDE y nítido en TV y Celular sin cortar letras.
const effectiveSplashSrc = splashSrc || iconSrc;
runFfmpeg(
  effectiveSplashSrc,
  'crop=iw*0.60:ih*0.52,scale=1120:1120:force_original_aspect_ratio=decrease:flags=lanczos,pad=2732:2732:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'splash.png')
);
fs.copyFileSync(path.join(RES_DIR, 'splash.png'), path.join(RES_DIR, 'splash-dark.png'));

// 5. Recursos HD para el Favicon y la Pantalla de Carga Animada (Smart TV + Celular + Web)
runFfmpeg(
  iconSrc,
  `${ICON_SYMBOL_CROP},scale=180:180:force_original_aspect_ratio=decrease:flags=lanczos,pad=192:192:(ow-iw)/2:(oh-ih)/2:black`,
  path.join(PUBLIC_DIR, 'favicon.png')
);

// Recortamos el borde negro vacío de splash.jpeg y exportamos en 1400px PNG sin compresión para máxima nitidez en TV 4K/1080p y Celular
runFfmpeg(
  effectiveSplashSrc,
  'crop=iw*0.58:ih*0.50,scale=1400:-2:flags=lanczos',
  path.join(PUBLIC_DIR, 'brand-splash.png')
);

console.log('✅ Recursos gráficos HD de SnowTV optimizados a tamaño completo.');
