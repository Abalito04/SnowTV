# ❄️ SnowTV

Plataforma estilo Netflix en negro profundo con turquesa y tonos verdes para **Smart TV**, **Celular Android** y **Web**, con soporte multi-audio MKV, subtítulos internos/externos `.srt` y compilación automática de **`.APK` universal** (Celular + Android TV).

## 🚀 Levantar el servidor en tu PC
1. Hacé doble clic en `INICIAR_APP.bat` (o corré `npm start` en la terminal).
2. Abrí en tu PC: `http://localhost:3001`
3. Abrí en tu TV/Celular (misma red Wi-Fi): la IP que muestra la consola (ej. `http://192.168.18.8:3001`).

## 📁 Organización de carpetas en `E:\`
- **Películas:** `E:\Peliculas\Anime\Pelicula.mkv`, `E:\Peliculas\Fantasía\...` (o carpetas por género directo en `E:\`).
- **Series:** `E:\Series\Nombre Serie\Temporada 1\S01E01.mkv`, `Temporada 2\...`.

## 📱 Cómo obtener `SnowTV-Celular-y-TV.apk` (Sin Android Studio)
1. Subí este proyecto a un repositorio en tu cuenta de **GitHub** (puede ser **privado**).
2. Entrá a la pestaña **Actions** de tu repo en GitHub → **Compilar SnowTV APK (Celular + Android TV)**.
3. Cuando termine (~2 minutos), bajá el archivo **`SnowTV-APK`** al final de la página y descomprimí `SnowTV-Celular-y-TV.apk`.
4. Instalalo en tu celular Android y/o en tu Android TV / Google TV (con pendrive o *Send Files to TV*).
5. Al abrir la app por primera vez, te pide la IP de tu servidor (ej. `192.168.18.8`) y queda conectada.
