#!/usr/bin/env python3
"""
Extractor completo, determinista y reanudable del Mapa Estatal de Fosas (MPTMD / Dédalo).

Descarga:
  1. Esquema completo (tables_info) de la base de datos `web_censo_victimas`.
  2. Todas las tablas en JSON paginado (con metadatos de captura y SHA-256).
  3. Todos los archivos multimedia/adjuntos (/dedalo/media/...) con manifiesto SHA-256.

Uso:
  python3 scripts/dump_mapa_fosas.py --skip-media   # Solo tablas JSON (rápido, para ver volúmenes)
  python3 scripts/dump_mapa_fosas.py                # Tablas JSON + descarga de todos los adjuntos
  python3 scripts/dump_mapa_fosas.py --media-only   # Solo adjuntos a partir de las tablas ya bajadas
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

API_BASE = "https://mptmd.render.es/mapaFosas/dedalo-api/json"
MEDIA_BASE = "https://dedalo.mptmd.es"
DB_NAME = "web_censo_victimas"
LANG = "lg-spa"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
    "Referer": "https://mptmd.render.es/mapaFosas/?embed=1",
    "Accept": "application/json",
}

MEDIA_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
    "Referer": "https://mptmd.render.es/mapaFosas/?embed=1",
}

MEDIA_PATH_RE = re.compile(r"/dedalo/media/[^\s\"'<>\\]+")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_json(url: str, retries: int = 4, timeout: int = 45) -> Any:
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers=HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace").lstrip("\ufeff").strip()
            data = json.loads(raw)
            # Dédalo a veces envuelve JSON serializado como string
            for _ in range(4):
                if isinstance(data, str):
                    try:
                        data = json.loads(data)
                    except json.JSONDecodeError:
                        break
                else:
                    break
            return data
        except Exception as e:
            last_err = e
            wait = min(2**attempt, 16)
            print(f"  [retry {attempt}/{retries}] {url[:100]} -> {e} (esperando {wait}s)", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError(f"Error tras {retries} intentos en {url}: {last_err}")


def fetch_tables_info(out_dir: Path) -> dict[str, list[str]]:
    url = f"{API_BASE}/tables_info?db_name={DB_NAME}&lang={LANG}"
    data = fetch_json(url)
    tables = data.get("result", data) if isinstance(data, dict) else data
    if not isinstance(tables, dict):
        raise RuntimeError(f"Formato inesperado en tables_info: {type(tables)}")

    out_path = out_dir / "raw" / "tables_info.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(tables, ensure_ascii=False, indent=2), encoding="utf-8")
    return tables


def dump_table(
    table: str,
    out_dir: Path,
    page_size: int = 500,
    delay: float = 0.15,
    force: bool = False,
) -> dict[str, Any]:
    table_path = out_dir / "raw" / "tables" / f"{table}.json"
    meta_path = out_dir / "raw" / "tables" / f"{table}.meta.json"
    table_path.parent.mkdir(parents=True, exist_ok=True)

    if table_path.exists() and meta_path.exists() and not force:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        print(f"[SKIP] {table}: ya descargada ({meta.get('row_count')} filas)")
        return meta

    all_rows: list[dict[str, Any]] = []
    seen_ids: set[Any] = set()
    offset = 0
    started_at = utc_now_iso()

    print(f"[DUMP] {table} (page_size={page_size})...", flush=True)
    while True:
        params = urllib.parse.urlencode(
            {
                "db_name": DB_NAME,
                "table": table,
                "lang": LANG,
                "limit": page_size,
                "offset": offset,
            }
        )
        url = f"{API_BASE}/records?{params}"
        resp = fetch_json(url)
        rows = resp.get("result", []) if isinstance(resp, dict) else resp
        if not isinstance(rows, list):
            print(f"  Aviso: respuesta no-lista en {table} offset={offset}: {str(rows)[:160]}", file=sys.stderr)
            break
        if not rows:
            break

        new_count = 0
        for row in rows:
            sid = row.get("section_id") if isinstance(row, dict) else None
            key = (sid, row.get("id")) if isinstance(row, dict) else None
            if sid is not None and key in seen_ids:
                continue
            if sid is not None:
                seen_ids.add(key)
            all_rows.append(row)
            new_count += 1

        print(f"  {table}: offset={offset} -> +{len(rows)} filas (total={len(all_rows)})", flush=True)

        if len(rows) < page_size or new_count == 0:
            break

        offset += page_size
        if delay > 0:
            time.sleep(delay)

    # Escritura atómica
    tmp_path = table_path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(all_rows, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(table_path)

    meta = {
        "table": table,
        "db_name": DB_NAME,
        "lang": LANG,
        "source_endpoint": f"{API_BASE}/records",
        "started_at_utc": started_at,
        "finished_at_utc": utc_now_iso(),
        "row_count": len(all_rows),
        "file_size_bytes": table_path.stat().st_size,
        "sha256": sha256_file(table_path),
    }
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[OK]   {table}: {len(all_rows)} filas ({meta['file_size_bytes'] / 1024:.1f} KB)")
    return meta


def collect_media_paths(out_dir: Path) -> list[str]:
    tables_dir = out_dir / "raw" / "tables"
    found: set[str] = set()
    for path in sorted(tables_dir.glob("*.json")):
        if path.name.endswith(".meta.json"):
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        # Desescapar barras invertidas de JSON (\/dedalo\/media\/...)
        unescaped = text.replace("\\/", "/")
        for match in MEDIA_PATH_RE.findall(unescaped):
            # Limpiar puntuación o comillas finales si las hubiera
            cleaned = match.rstrip(".,;)]}")
            found.add(cleaned)
    return sorted(found)


def download_one_media(
    rel_path: str,
    media_root: Path,
    retries: int = 3,
    timeout: int = 60,
) -> dict[str, Any]:
    url = f"{MEDIA_BASE}{rel_path}"
    local_rel = rel_path.lstrip("/")
    dest = media_root / local_rel
    dest.parent.mkdir(parents=True, exist_ok=True)

    if dest.exists() and dest.stat().st_size > 0:
        return {
            "rel_path": rel_path,
            "url": url,
            "local_path": str(dest),
            "status": "cached",
            "http_status": 200,
            "size_bytes": dest.stat().st_size,
            "sha256": sha256_file(dest),
            "captured_at_utc": utc_now_iso(),
        }

    last_err = None
    http_status = None
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers=MEDIA_HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                http_status = resp.status
                content_type = resp.headers.get("Content-Type", "")
                last_modified = resp.headers.get("Last-Modified", "")
                etag = resp.headers.get("ETag", "")
                tmp = dest.with_suffix(dest.suffix + ".part")
                h = hashlib.sha256()
                size = 0
                with tmp.open("wb") as f:
                    while True:
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        f.write(chunk)
                        h.update(chunk)
                        size += len(chunk)
                tmp.replace(dest)
                return {
                    "rel_path": rel_path,
                    "url": url,
                    "local_path": str(dest),
                    "status": "downloaded",
                    "http_status": http_status,
                    "content_type": content_type,
                    "last_modified": last_modified,
                    "etag": etag,
                    "size_bytes": size,
                    "sha256": h.hexdigest(),
                    "captured_at_utc": utc_now_iso(),
                }
        except urllib.error.HTTPError as e:
            http_status = e.code
            last_err = str(e)
            if e.code in (404, 410):
                break
            time.sleep(min(2**attempt, 10))
        except Exception as e:
            last_err = str(e)
            time.sleep(min(2**attempt, 10))

    return {
        "rel_path": rel_path,
        "url": url,
        "local_path": None,
        "status": "error",
        "http_status": http_status,
        "error": last_err,
        "captured_at_utc": utc_now_iso(),
    }


def download_all_media(out_dir: Path, workers: int = 4) -> None:
    media_paths = collect_media_paths(out_dir)
    print(f"\n[MEDIA] Encontradas {len(media_paths)} rutas únicas en /dedalo/media/...", flush=True)
    media_root = out_dir / "media"
    manifest_path = out_dir / "manifest_media.jsonl"

    ok = cached = err = 0
    total_bytes = 0
    results: list[dict[str, Any]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(download_one_media, p, media_root): p for p in media_paths}
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            rec = fut.result()
            results.append(rec)
            st = rec["status"]
            if st == "downloaded":
                ok += 1
                total_bytes += rec.get("size_bytes", 0)
            elif st == "cached":
                cached += 1
                total_bytes += rec.get("size_bytes", 0)
            else:
                err += 1
            if i % 50 == 0 or i == len(media_paths):
                print(
                    f"  [MEDIA {i}/{len(media_paths)}] ok={ok} cached={cached} err={err} ({total_bytes / (1024*1024):.1f} MB)",
                    flush=True,
                )

    results.sort(key=lambda r: r["rel_path"])
    with manifest_path.open("w", encoding="utf-8") as f:
        for rec in results:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    print(
        f"[MEDIA DONE] total={len(results)} ok={ok} cached={cached} err={err} "
        f"tamaño={total_bytes / (1024*1024):.1f} MB -> {manifest_path}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Volcado completo del Mapa Estatal de Fosas (Dédalo)")
    parser.add_argument("--out", default="data/mapa_fosas", help="Directorio de salida")
    parser.add_argument("--page-size", type=int, default=500, help="Filas por página en /json/records")
    parser.add_argument("--delay", type=float, default=0.15, help="Pausa entre páginas (segundos)")
    parser.add_argument("--workers", type=int, default=4, help="Hilos paralelos para descarga de media")
    parser.add_argument("--tables", nargs="*", help="Lista concreta de tablas (por defecto todas)")
    parser.add_argument("--skip-media", action="store_true", help="No descargar archivos de /dedalo/media/")
    parser.add_argument("--media-only", action="store_true", help="Solo descargar media desde tablas ya bajadas")
    parser.add_argument("--force", action="store_true", help="Re-descargar tablas aunque ya existan")
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    if not args.media_only:
        tables_info = fetch_tables_info(out_dir)
        target_tables = args.tables if args.tables else sorted(tables_info.keys())
        print(f"Tablas a descargar ({len(target_tables)}): {', '.join(target_tables)}\n", flush=True)

        summary = []
        for t in target_tables:
            meta = dump_table(t, out_dir, page_size=args.page_size, delay=args.delay, force=args.force)
            summary.append(meta)

        manifest = {
            "captured_at_utc": utc_now_iso(),
            "db_name": DB_NAME,
            "lang": LANG,
            "api_base": API_BASE,
            "media_base": MEDIA_BASE,
            "tables": summary,
        }
        (out_dir / "manifest_tables.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        media_paths = collect_media_paths(out_dir)
        by_ext: dict[str, int] = {}
        for p in media_paths:
            ext = Path(p).suffix.lower() or "(sin ext)"
            by_ext[ext] = by_ext.get(ext, 0) + 1
        print(f"\nRutas multimedia detectadas en las tablas: {len(media_paths)} -> {by_ext}")

    if not args.skip_media:
        download_all_media(out_dir, workers=args.workers)


if __name__ == "__main__":
    main()
