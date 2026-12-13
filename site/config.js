/**
 * Configuración del Archivo Digital de Memoria Democrática.
 *
 * Para despliegue autoalojado (VPS / servidor propio / local):
 *   - Deja MEDIA_BASE_URL = "./media" y CUELGAMUROS_VIDEOS_BASE_URL = "./cuelgamuros/videos"
 *
 * Para despliegue en GitHub Pages + almacenamiento externo (p. ej. Cloudflare R2 / S3):
 *   - Cambia MEDIA_BASE_URL a la URL pública del bucket donde subas data/mapa_fosas/media/
 *     (ejemplo: "https://media.tu-dominio.org/mapa-fosas")
 *   - Cambia CUELGAMUROS_VIDEOS_BASE_URL a la URL pública donde subas data/cuelgamuros/external_videos/
 *     (ejemplo: "https://media.tu-dominio.org/cuelgamuros-videos")
 */
window.ARCHIVE_CONFIG = {
  CAPTURE_DATE: "2026-12-12",
  SOURCE_NAME: "Ministerio de Política Territorial y Memoria Democrática (Gobierno de España)",
  MEDIA_BASE_URL: "./media",
  CUELGAMUROS_WACZ_URL: "./cuelgamuros/cuelgamuros.wacz",
  CUELGAMUROS_VIDEOS_BASE_URL: "./cuelgamuros/videos",
  SHARDS: 32,
};
