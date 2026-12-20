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

const isRenderWebOnly = Boolean(process.env.RENDER || process.env.VERCEL) && !process.env.GITHUB_ACTIONS;

try {
  console.log('🎨 Generando recursos gráficos HD de SnowTV...');

  // Recursos HD para el Favicon y la Pantalla de Carga Animada (Smart TV + Celular + Web)
  const ICON_SYMBOL_CROP = 'crop=iw*0.292:ih*0.292:iw*0.354:ih*0.308';
  const effectiveSplashSrc = splashSrc || iconSrc;

  runFfmpeg(
    iconSrc,
    `${ICON_SYMBOL_CROP},scale=180:180:force_original_aspect_ratio=decrease:flags=lanczos,pad=192:192:(ow-iw)/2:(oh-ih)/2:black`,
    path.join(PUBLIC_DIR, 'favicon.png')
  );

  runFfmpeg(
    effectiveSplashSrc,
    'crop=iw*0.58:ih*0.50,scale=1400:-2:flags=lanczos',
    path.join(PUBLIC_DIR, 'brand-splash.png')
  );

  // En Render solo se necesitan los 2 archivos web (tarda <0.3s y ahorra RAM); en GitHub Actions / PC genera todo el set Android APK
  if (!isRenderWebOnly) {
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

    runFfmpeg(
      iconSrc,
      'crop=iw*0.41:ih*0.41:iw*0.295:ih*0.298,scale=576:576:force_original_aspect_ratio=decrease:flags=lanczos,pad=864:864:(ow-iw)/2:(oh-ih)/2:black',
      path.join(RES_DIR, 'splash-android12.png')
    );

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

    runFfmpeg(
      effectiveSplashSrc,
      'crop=iw*0.60:ih*0.52,scale=1120:1120:force_original_aspect_ratio=decrease:flags=lanczos,pad=2732:2732:(ow-iw)/2:(oh-ih)/2:black',
      path.join(RES_DIR, 'splash.png')
    );
    fs.copyFileSync(path.join(RES_DIR, 'splash.png'), path.join(RES_DIR, 'splash-dark.png'));
  }

  console.log('✅ Recursos gráficos HD de SnowTV generados correctamente.');
} catch (err) {
  console.warn('⚠️ Aviso generando recursos gráficos (continuando build):', err?.message || err);
}
