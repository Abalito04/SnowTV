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

// Priorizar los nuevos diseños .jpeg sobre el viejo icon.jpg
const iconSrc = pickExisting(['icon.jpeg', 'icon.png', 'icon.jpg']);
const tvBannerSrc = pickExisting(['tv-banner.jpeg', 'tv-banner.png', 'tv-banner.jpg', 'splash.jpeg']);
const splashSrc = pickExisting(['splash.jpeg', 'splash.jpg', 'tv-banner.jpeg', 'icon.jpeg']);

if (!iconSrc) {
  console.log('ℹ️ No se encontró imagen base en resources/, omitiendo generación de íconos.');
  process.exit(0);
}

console.log('🎨 Generando íconos HD, Banner Android TV 16:9 y Splash universal de SnowTV...');

// 1. Íconos Android Adaptive + Legacy con zona segura (para que ningún celular recorte el copo ni el texto SnowTV)
runFfmpeg(
  iconSrc,
  'scale=780:780:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'icon-foreground.png')
);

runFfmpeg(
  iconSrc,
  'scale=1024:1024,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill',
  path.join(RES_DIR, 'icon-background.png')
);

runFfmpeg(
  iconSrc,
  'scale=920:920:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'icon-only.png')
);

runFfmpeg(
  iconSrc,
  'scale=820:820:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'icon.png')
);

// 2. Ícono especial para Splash nativo de Android 12/13/14 (encaja 100% dentro del círculo central de 192dp sin recortes)
runFfmpeg(
  iconSrc,
  'scale=680:680:force_original_aspect_ratio=decrease:flags=lanczos,pad=864:864:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'splash-android12.png')
);

// 3. Banner horizontal 16:9 real para el menú principal de Smart TV (Android TV / Google TV Leanback)
const effectiveBannerSrc = tvBannerSrc || splashSrc || iconSrc;
runFfmpeg(
  effectiveBannerSrc,
  'scale=640:360:force_original_aspect_ratio=increase:flags=lanczos,crop=640:360',
  path.join(RES_DIR, 'tv-banner-640x360.png')
);

runFfmpeg(
  effectiveBannerSrc,
  'scale=960:540:force_original_aspect_ratio=increase:flags=lanczos,crop=960:540',
  path.join(RES_DIR, 'tv-banner-960x540.png')
);

// 4. Pantalla de arranque nativa universal 2732x2732 (se ve entera sin deformar ni en celular vertical ni en Smart TV 16:9)
const effectiveSplashSrc = splashSrc || iconSrc;
runFfmpeg(
  effectiveSplashSrc,
  'scale=1040:1040:force_original_aspect_ratio=decrease:flags=lanczos,pad=2732:2732:(ow-iw)/2:(oh-ih)/2:black',
  path.join(RES_DIR, 'splash.png')
);
fs.copyFileSync(path.join(RES_DIR, 'splash.png'), path.join(RES_DIR, 'splash-dark.png'));

// 5. Recursos estáticos para el Favicon y la Pantalla de Carga Animada de la Web / Render
runFfmpeg(
  iconSrc,
  'scale=192:192:force_original_aspect_ratio=decrease:flags=lanczos,pad=192:192:(ow-iw)/2:(oh-ih)/2:black',
  path.join(PUBLIC_DIR, 'favicon.png')
);

runFfmpeg(
  effectiveSplashSrc,
  'scale=960:540:force_original_aspect_ratio=increase:flags=lanczos,crop=960:540',
  path.join(PUBLIC_DIR, 'brand-splash.png')
);

console.log('✅ Todos los recursos gráficos de SnowTV fueron generados con éxito.');
