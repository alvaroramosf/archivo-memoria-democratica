# Archivo Digital de Memoria Democrática (Web Estática)

Esta carpeta (`site/`) contiene el gemelo digital 100 % estático del **Mapa Estatal de Fosas y Censo de Víctimas** y de **El Valle de Cuelgamuros**, generado a partir de los volcados originales en `data/`.

## Probar en local

Usa el servidor local incluido (soporta peticiones HTTP `Range`, necesarias para ReplayWeb.page / WACZ y vídeos):

```bash
python3 scripts/serve_site.py 8080
```

Abre `http://localhost:8080` en el navegador. Los enlaces simbólicos locales `site/media` y `site/cuelgamuros/videos` sirven automáticamente los 14 GB de adjuntos del Mapa de Fosas y los 41 GB de vídeos de Cuelgamuros sin duplicarlos en disco.

## Despliegue en servidor propio (VPS / Nginx / Caddy)

1. Copia `site/` (sin seguir los symlinks) a `/var/www/memoria-archivo/`.
2. Copia o monta `data/mapa_fosas/media/dedalo/media/` en `/var/www/memoria-archivo/media/`.
3. Copia o monta `data/cuelgamuros/external_videos/` en `/var/www/memoria-archivo/cuelgamuros/videos/`.
4. No necesitas tocar `config.js` (usa `./media` y `./cuelgamuros/videos` por defecto).

## Despliegue en GitHub Pages + almacenamiento externo (p. ej. Cloudflare R2)

Todo `site/` sin los symlinks `media/` ni `cuelgamuros/videos/` ocupa **~109 MB** (incluyendo el archivo navegable `cuelgamuros.wacz` de 42 MB y los 4 PDFs oficiales), por lo que cabe directamente en GitHub Pages:

1. Sube `data/mapa_fosas/media/dedalo/media/` y `data/cuelgamuros/external_videos/` a un bucket público (p. ej. Cloudflare R2, sin coste de egreso).
2. Edita `site/config.js` y cambia `MEDIA_BASE_URL` y `CUELGAMUROS_VIDEOS_BASE_URL` a las URLs públicas de tu bucket.
3. Publica `site/` en GitHub Pages (excluyendo `media` y `cuelgamuros/videos` en `.gitignore`).

## Regenerar los datos estáticos

Si se vuelve a ejecutar el volcado, regenera `site/data/` con:

```bash
python3 scripts/build_site_data.py
```
