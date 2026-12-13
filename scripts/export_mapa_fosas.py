#!/usr/bin/env python3
"""
Genera exportaciones limpias y un informe resumen a partir del volcado JSON del Mapa de Fosas.
Ejecutable 100% offline.

Salidas en data/mapa_fosas/exports/:
  - csv/<table>.csv         (UTF-8 con BOM para abrir bien tildes en Excel)
  - fosas.geojson           (GeoJSON de graves_map listo para QGIS / MapLibre / Leaflet)
  - lugares_memoria.geojson (GeoJSON de memory_places)
  - mapa_fosas.sqlite       (SQLite con las 11 tablas completas)
  - RESUMEN.md              (Conteos, hashes y chequeo básico de correos/teléfonos)
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sqlite3
from pathlib import Path
from typing import Any

EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
PHONE_RE = re.compile(r"(?<!\d)(?:\+34[\s.-]?)?[6789]\d{2}[\s.-]?\d{3}[\s.-]?\d{3}(?!\d)")


def extract_coords(row: dict[str, Any]) -> tuple[float, float] | None:
    raw = row.get("location_geojson")
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            items = parsed if isinstance(parsed, list) else [parsed]
            for item in items:
                if not isinstance(item, dict):
                    continue
                layer = item.get("layer_data", item)
                if isinstance(layer, dict):
                    features = layer.get("features", [])
                    for feat in features:
                        geom = feat.get("geometry", {})
                        if geom.get("type") == "Point":
                            coords = geom.get("coordinates", [])
                            if len(coords) >= 2 and isinstance(coords[0], (int, float)) and isinstance(coords[1], (int, float)):
                                return float(coords[0]), float(coords[1])
        except Exception:
            pass
    georef = row.get("georef")
    if isinstance(georef, str) and "," in georef:
        parts = [p.strip() for p in georef.split(",")]
        if len(parts) >= 2:
            try:
                lat, lng = float(parts[0]), float(parts[1])
                if -90 <= lat <= 90 and -180 <= lng <= 180:
                    return lng, lat
            except ValueError:
                pass
    return None


def flatten_val(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def export_csv(table: str, rows: list[dict[str, Any]], csv_dir: Path) -> Path:
    csv_dir.mkdir(parents=True, exist_ok=True)
    out = csv_dir / f"{table}.csv"
    if not rows:
        out.write_text("", encoding="utf-8-sig")
        return out
    cols: list[str] = []
    seen: set[str] = set()
    for r in rows:
        for k in r.keys():
            if k not in seen:
                seen.add(k)
                cols.append(k)
    with out.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(cols)
        for r in rows:
            w.writerow([flatten_val(r.get(c)) for c in cols])
    return out


def export_geojson(rows: list[dict[str, Any]], out_path: Path) -> tuple[int, int]:
    features = []
    missing = 0
    for r in rows:
        coords = extract_coords(r)
        if not coords:
            missing += 1
            continue
        lng, lat = coords
        props = {k: v for k, v in r.items() if k != "location_geojson"}
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lng, lat]},
                "properties": props,
            }
        )
    fc = {"type": "FeatureCollection", "features": features}
    out_path.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    return len(features), missing


def export_sqlite(tables_data: dict[str, list[dict[str, Any]]], db_path: Path) -> None:
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(db_path)
    try:
        cur = conn.cursor()
        for table, rows in tables_data.items():
            if not rows:
                continue
            cols: list[str] = []
            seen: set[str] = set()
            for r in rows:
                for k in r.keys():
                    if k not in seen:
                        seen.add(k)
                        cols.append(k)
            col_defs = ", ".join(f'"{c}" TEXT' for c in cols)
            cur.execute(f'CREATE TABLE "{table}" ({col_defs})')
            placeholders = ", ".join("?" for _ in cols)
            col_names = ", ".join(f'"{c}"' for c in cols)
            cur.executemany(
                f'INSERT INTO "{table}" ({col_names}) VALUES ({placeholders})',
                ([flatten_val(r.get(c)) for c in cols] for r in rows),
            )
            if "section_id" in seen:
                cur.execute(f'CREATE INDEX "idx_{table}_section_id" ON "{table}" ("section_id")')
        conn.commit()
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Exportar volcado del Mapa de Fosas a CSV, GeoJSON y SQLite")
    parser.add_argument("--data", default="data/mapa_fosas", help="Directorio del volcado")
    args = parser.parse_args()

    data_dir = Path(args.data)
    tables_dir = data_dir / "raw" / "tables"
    exports_dir = data_dir / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)

    tables_data: dict[str, list[dict[str, Any]]] = {}
    emails_found: set[str] = set()
    phones_found: set[str] = set()

    for path in sorted(tables_dir.glob("*.json")):
        if path.name.endswith(".meta.json"):
            continue
        table = path.stem
        rows = json.loads(path.read_text(encoding="utf-8"))
        tables_data[table] = rows
        export_csv(table, rows, exports_dir / "csv")

        text = path.read_text(encoding="utf-8", errors="ignore")
        emails_found.update(EMAIL_RE.findall(text))
        phones_found.update(PHONE_RE.findall(text))

    fosas_geo = (0, 0)
    if "graves_map" in tables_data:
        fosas_geo = export_geojson(tables_data["graves_map"], exports_dir / "fosas.geojson")

    lugares_geo = (0, 0)
    if "memory_places" in tables_data:
        lugares_geo = export_geojson(tables_data["memory_places"], exports_dir / "lugares_memoria.geojson")

    export_sqlite(tables_data, exports_dir / "mapa_fosas.sqlite")

    # Leer manifiestos si existen
    manifest_tables = {}
    mt_path = data_dir / "manifest_tables.json"
    if mt_path.exists():
        manifest_tables = json.loads(mt_path.read_text(encoding="utf-8"))

    media_stats = {"total": 0, "ok": 0, "err": 0, "bytes": 0}
    mm_path = data_dir / "manifest_media.jsonl"
    if mm_path.exists():
        for line in mm_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            media_stats["total"] += 1
            if rec.get("status") in ("downloaded", "cached"):
                media_stats["ok"] += 1
                media_stats["bytes"] += rec.get("size_bytes", 0)
            else:
                media_stats["err"] += 1

    lines = [
        "# Resumen del volcado — Mapa Estatal de Fosas (MPTMD / Dédalo)",
        "",
        f"- **Fecha de captura (UTC):** `{manifest_tables.get('captured_at_utc', 'N/A')}`",
        f"- **Base de datos origen:** `{manifest_tables.get('db_name', 'web_censo_victimas')}` (`{manifest_tables.get('lang', 'lg-spa')}`)",
        "",
        "## Tablas descargadas",
        "",
        "| Tabla | Registros |",
        "| --- | ---: |",
    ]
    for t, rows in sorted(tables_data.items()):
        lines.append(f"| `{t}` | {len(rows):,} |")

    lines += [
        "",
        "## Exportaciones geográficas",
        f"- `exports/fosas.geojson`: **{fosas_geo[0]:,}** fosas geolocalizadas ({fosas_geo[1]:,} sin coordenadas).",
        f"- `exports/lugares_memoria.geojson`: **{lugares_geo[0]:,}** lugares geolocalizados ({lugares_geo[1]:,} sin coordenadas).",
        "- `exports/mapa_fosas.sqlite`: base de datos SQLite con todas las tablas indexadas por `section_id`.",
        "- `exports/csv/*.csv`: tablas en CSV (UTF-8 con BOM para Excel).",
        "",
        "## Archivos multimedia (/dedalo/media/)",
    ]
    if media_stats["total"]:
        lines.append(
            f"- **Descargados:** {media_stats['ok']:,} / {media_stats['total']:,} "
            f"(errores: {media_stats['err']:,}, tamaño total: {media_stats['bytes'] / (1024*1024):.1f} MB)"
        )
    else:
        lines.append("- Pendiente de descargar (ejecutar `python3 scripts/dump_mapa_fosas.py --media-only`).")

    lines += [
        "",
        "## Chequeo rápido de datos de contacto (RGPD / revisión antes de publicar)",
        f"- Correos electrónicos distintos detectados en las tablas: **{len(emails_found)}**",
        f"- Posibles teléfonos españoles detectados: **{len(phones_found)}**",
    ]

    summary_path = data_dir / "RESUMEN.md"
    summary_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Exportación completada -> {summary_path}")


if __name__ == "__main__":
    main()
