#!/usr/bin/env python3
"""
Genera los archivos JSON estáticos optimizados en site/data/ a partir de los
volcados originales en data/mapa_fosas/ y data/cuelgamuros/ (sin modificar los originales).
"""

import hashlib
import json
import os
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FOSAS_RAW = ROOT / "data" / "mapa_fosas" / "raw" / "tables"
CUELG_DIR = ROOT / "data" / "cuelgamuros"
SITE_DIR = ROOT / "site"
SITE_DATA = SITE_DIR / "data"
GRAVE_SHARDS = SITE_DATA / "graves_shards"
VICTIM_SHARDS = SITE_DATA / "victims_shards"
SITE_CUELG = SITE_DIR / "cuelgamuros"

NUM_SHARDS = 32


def load_table(name: str) -> list[dict]:
    path = FOSAS_RAW / f"{name}.json"
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def parse_json_list(val) -> list:
    if not val:
        return []
    if isinstance(val, list):
        return val
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return []
        try:
            parsed = json.loads(s)
            if isinstance(parsed, list):
                return parsed
            return [parsed]
        except Exception:
            if "|" in s:
                return [x.strip() for x in s.split("|") if x.strip()]
            return [s]
    return []


def parse_pipe_list(val) -> list[str]:
    if not val:
        return []
    if isinstance(val, list):
        return [str(x).strip() for x in val if str(x).strip()]
    s = str(val).strip()
    if not s:
        return []
    if s.startswith("["):
        try:
            arr = json.loads(s)
            if isinstance(arr, list):
                return [str(x).strip() for x in arr if str(x).strip()]
        except Exception:
            pass
    return [x.strip() for x in s.split("|") if x.strip()]


def extract_coords(row: dict) -> tuple[float | None, float | None]:
    # 1. Try georef JSON
    georef = row.get("georef")
    if georef:
        try:
            g = json.loads(georef) if isinstance(georef, str) else georef
            lat = g.get("lat")
            lon = g.get("lon")
            if lat not in (None, "") and lon not in (None, ""):
                lat_f, lon_f = float(lat), float(lon)
                if -90 <= lat_f <= 90 and -180 <= lon_f <= 180 and (lat_f != 0 or lon_f != 0):
                    return round(lat_f, 6), round(lon_f, 6)
        except Exception:
            pass

    # 2. Try location_geojson
    loc = row.get("location_geojson")
    if loc:
        try:
            layers = json.loads(loc) if isinstance(loc, str) else loc
            if isinstance(layers, dict):
                layers = [layers]
            for layer in layers:
                ld = layer.get("layer_data", layer)
                features = ld.get("features", [])
                for feat in features:
                    geom = feat.get("geometry") or {}
                    gtype = geom.get("type")
                    coords = geom.get("coordinates")
                    if gtype == "Point" and isinstance(coords, list) and len(coords) >= 2:
                        lon_f, lat_f = float(coords[0]), float(coords[1])
                        if -90 <= lat_f <= 90 and -180 <= lon_f <= 180:
                            return round(lat_f, 6), round(lon_f, 6)
                    elif gtype == "Polygon" and coords and coords[0]:
                        pts = coords[0]
                        lon_f = sum(float(p[0]) for p in pts) / len(pts)
                        lat_f = sum(float(p[1]) for p in pts) / len(pts)
                        return round(lat_f, 6), round(lon_f, 6)
                    elif gtype == "MultiPoint" and coords:
                        lon_f, lat_f = float(coords[0][0]), float(coords[0][1])
                        return round(lat_f, 6), round(lon_f, 6)
        except Exception:
            pass
    return None, None


def clean_date(val) -> str:
    if not val:
        return ""
    s = str(val).strip()
    if s.startswith("0000-00-00"):
        return ""
    if " 00:00:00" in s:
        s = s.replace(" 00:00:00", "")
    s = re.sub(r"-00-00$", "", s)
    s = re.sub(r"-00$", "", s)
    return s


def clean_str(val) -> str:
    if val is None:
        return ""
    s = str(val).strip()
    if s in ("[geo-n-1-1-data::data]", "0"):
        return ""
    return s


def media_rel_path(dedalo_path: str) -> str:
    """Convierte '/dedalo/media/pdf/web/0/foo.pdf' en 'pdf/web/0/foo.pdf'."""
    p = dedalo_path.strip()
    if p.startswith("/dedalo/media/"):
        return p[len("/dedalo/media/"):]
    if p.startswith("dedalo/media/"):
        return p[len("dedalo/media/"):]
    return p.lstrip("/")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def link_or_copy(src: Path, dst: Path):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        if dst.stat().st_size == src.stat().st_size:
            return
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def build_mapa_fosas() -> dict:
    print("Cargando tablas de Mapa de Fosas...")
    graves = load_table("graves_map")
    victims = load_table("victims")
    interventions = {str(r["section_id"]): r for r in load_table("graves_map_Interventions")}
    other_codes = {str(r["section_id"]): r for r in load_table("graves_map_other_codes")}
    images = {str(r["section_id"]): r for r in load_table("image")}
    documents = {str(r["section_id"]): r for r in load_table("document")}
    audiovisuals = {str(r["section_id"]): r for r in load_table("audiovisual")}
    archives = {str(r["section_id"]): r for r in load_table("consultation_documentary_archive")}
    memory_places = load_table("memory_places")

    # Build quick victim lookup for embedding names inside grave dossiers
    victims_by_id = {}
    victims_index = []
    victim_shards = {i: {} for i in range(NUM_SHARDS)}

    print(f"Procesando {len(victims)} víctimas...")
    for v in victims:
        vid = str(v["section_id"])
        name = (v.get("name") or "").strip()
        surname = (v.get("surname") or "").strip()
        full_name = f"{name} {surname}".strip()
        nickname = (v.get("nickname") or "").strip()
        gender = (v.get("gender") or "").strip()
        bdate = clean_date(v.get("birthdate"))
        ddate = clean_date(v.get("dead_date"))
        bplace = (v.get("cut_birthplace") or v.get("birthplace_municipality") or v.get("birthplace") or "").strip()
        dplace = (v.get("cut_deadplace") or v.get("dead_place_municipality") or v.get("dead_place") or "").strip()
        prof = (v.get("profession") or "").strip()
        grave_ids = [str(g) for g in parse_json_list(v.get("graves_data"))]

        victims_by_id[vid] = {
            "id": vid,
            "n": full_name,
            "dd": ddate,
            "bp": bplace,
        }

        # Compact array for fast client-side search across all 71,136 rows:
        # [id, fullName, nickname, gender, birthDate, birthplace, deathDate, deathPlace, profession, graveIds]
        victims_index.append([
            vid,
            full_name,
            nickname,
            gender,
            bdate,
            bplace,
            ddate,
            dplace,
            prof,
            grave_ids,
        ])

        # Extra detail shard (only store non-empty extra fields)
        extra = {}
        for k_src, k_dst in [
            ("surname_single_maiden", "surname_maiden"),
            ("birthdate_end", "birthdate_end"),
            ("birthplace", "birthplace_full"),
            ("location", "residence"),
            ("dead_date_end", "dead_date_end"),
            ("dead_place", "dead_place_full"),
            ("date_of_burial", "date_of_burial"),
            ("biography", "biography"),
            ("observations", "observations"),
            ("typology", "typology"),
            ("ref_graves_code", "ref_graves_code"),
            ("ref_graves_name", "ref_graves_name"),
            ("ref_graves_municipality", "ref_graves_municipality"),
            ("ref_graves_province", "ref_graves_province"),
            ("ref_graves_community", "ref_graves_community"),
        ]:
            val = v.get(k_src)
            if k_src in ("birthdate_end", "dead_date_end", "date_of_burial"):
                val = clean_date(val)
            else:
                val = (str(val).strip() if val else "")
            if val:
                extra[k_dst] = val

        img_paths = parse_pipe_list(v.get("image"))
        if img_paths:
            extra["images"] = [media_rel_path(p) for p in img_paths]

        if extra:
            shard_id = int(v["section_id"]) % NUM_SHARDS
            victim_shards[shard_id][vid] = extra

    # Process graves
    print(f"Procesando {len(graves)} fosas...")
    graves_index = []
    grave_shards = {i: {} for i in range(NUM_SHARDS)}

    for g in graves:
        gid = str(g["section_id"])
        lat, lon = extract_coords(g)
        state = (g.get("state") or g.get("status") or "Sin especificar").strip()
        community = (g.get("community") or "").strip()
        province = (g.get("province") or "").strip()
        municipality = (g.get("municipality") or "").strip()
        code = (g.get("code") or "").strip()
        title = (g.get("title") or f"Fosa {code or gid}").strip()
        event_date = clean_date(g.get("event_date"))

        # Resolve images
        resolved_images = []
        seen_img = set()
        for img_id in parse_json_list(g.get("images_data")) + parse_json_list(g.get("identify_image_data")):
            rec = images.get(str(img_id))
            if rec and rec.get("image"):
                rel = media_rel_path(rec["image"])
                if rel not in seen_img:
                    seen_img.add(rel)
                    resolved_images.append({
                        "path": rel,
                        "title": (rec.get("title") or "").strip(),
                        "description": (rec.get("description") or "").strip(),
                        "photographer": (rec.get("photographer") or "").strip(),
                    })
        for p in parse_pipe_list(g.get("identify_image")) + parse_pipe_list(g.get("images")):
            rel = media_rel_path(p)
            if rel and rel not in seen_img:
                seen_img.add(rel)
                resolved_images.append({"path": rel, "title": "", "description": "", "photographer": ""})

        # Resolve PDFs
        resolved_pdfs = []
        seen_pdf = set()
        for doc_id in parse_json_list(g.get("pdf_documents_data")):
            rec = documents.get(str(doc_id))
            if rec and rec.get("document"):
                rel = media_rel_path(rec["document"])
                if rel not in seen_pdf:
                    seen_pdf.add(rel)
                    resolved_pdfs.append({
                        "path": rel,
                        "title": (rec.get("title") or Path(rel).name).strip(),
                        "description": (rec.get("description") or "").strip(),
                    })
        for p in parse_pipe_list(g.get("pdf_documents")):
            rel = media_rel_path(p)
            if rel and rel not in seen_pdf:
                seen_pdf.add(rel)
                resolved_pdfs.append({"path": rel, "title": Path(rel).name, "description": ""})

        # Resolve audiovisuals
        resolved_av = []
        for av_id in parse_json_list(g.get("audiovisual_data")):
            rec = audiovisuals.get(str(av_id))
            if rec:
                ext_urls = []
                for u in parse_json_list(rec.get("external_uri_data")):
                    if isinstance(u, dict) and u.get("iri"):
                        ext_urls.append({"url": u["iri"], "title": u.get("title") or ""})
                resolved_av.append({
                    "title": (rec.get("title") or "").strip(),
                    "summary": (rec.get("summary") or "").strip(),
                    "date": clean_date(rec.get("date")),
                    "duration": (rec.get("duration") or "").strip(),
                    "video": media_rel_path(rec["video"]) if rec.get("video") else "",
                    "external": ext_urls,
                })

        # Resolve interventions
        resolved_interventions = []
        for int_id in parse_json_list(g.get("ref_interventions_data")):
            rec = interventions.get(str(int_id))
            if rec:
                exh = parse_json_list(rec.get("exhumed_people_data"))
                pdf_p = media_rel_path(rec["archeological_memoria_pdf"]) if rec.get("archeological_memoria_pdf") else ""
                resolved_interventions.append({
                    "type": (rec.get("type") or "").strip(),
                    "date_start": clean_date(rec.get("date_start")),
                    "date_end": clean_date(rec.get("date_end")),
                    "exhumed_count": len(exh),
                    "memoria_pdf": pdf_p,
                })

        # Resolve other codes
        resolved_codes = []
        for cid in parse_json_list(g.get("other_code_data")):
            rec = other_codes.get(str(cid))
            if rec and rec.get("code"):
                resolved_codes.append({
                    "typology": (rec.get("typology") or "").strip(),
                    "entity": (rec.get("entity") or "").strip(),
                    "code": str(rec.get("code")).strip(),
                })

        # Resolve documentary archives
        resolved_archives = []
        for aid in parse_json_list(g.get("consultation_documentary_archive_data")):
            rec = archives.get(str(aid))
            if rec:
                resolved_archives.append({
                    "reference": (rec.get("documentary_reference") or "").strip(),
                    "entity": (rec.get("entity") or "").strip(),
                    "typology": (rec.get("typology") or "").strip(),
                    "description": (rec.get("description") or "").strip(),
                })

        # Linked documented deceased
        dec_ids = [str(x) for x in parse_json_list(g.get("documented_deceased"))]
        linked_victims = []
        for vid in dec_ids:
            if vid in victims_by_id:
                linked_victims.append(victims_by_id[vid])

        n_buried = g.get("n_buried")
        n_identified = g.get("n_identified")
        n_unidentified = g.get("n_unidentified")

        graves_index.append({
            "id": gid,
            "c": code,
            "t": title,
            "s": state,
            "cm": community,
            "pr": province,
            "mu": municipality,
            "lat": lat,
            "lon": lon,
            "nb": n_buried if n_buried not in (None, "") else None,
            "ni": n_identified if n_identified not in (None, "") else None,
            "dt": event_date,
            "hi": 1 if resolved_images else 0,
            "hp": 1 if resolved_pdfs else 0,
            "ha": 1 if resolved_av else 0,
            "hin": 1 if resolved_interventions else 0,
            "nv": len(linked_victims),
        })

        detail = {
            "id": gid,
            "code": code,
            "title": title,
            "state": state,
            "community": community,
            "province": province,
            "municipality": municipality,
            "lat": lat,
            "lon": lon,
            "event_date": event_date,
            "modification_date": clean_date(g.get("modification_date")),
            "n_buried": n_buried,
            "n_identified": n_identified,
            "n_unidentified": n_unidentified,
            "n_buried_remark": clean_str(g.get("n_buried_remark")),
            "type": clean_str(g.get("type")),
            "grave_category": clean_str(g.get("grave_category")),
            "grave_subcategory": clean_str(g.get("grave_subcategory")),
            "deposit_type": clean_str(g.get("deposit_type")),
            "property_type": clean_str(g.get("property_type")),
            "death_context": clean_str(g.get("death_context")),
            "buried_type": clean_str(g.get("buried_type")),
            "inside_cemetery": g.get("inside_cemetery"),
            "dignified": g.get("dignified"),
            "dignified_date": clean_date(g.get("dignified_date")),
            "emplacement": clean_str(g.get("emplacement")),
            "summary_context": clean_str(g.get("summary_local_historical_context")),
            "obs": clean_str(g.get("obs")),
            "source": clean_str(g.get("source")),
            "promoting_entity": clean_str(g.get("ref_promoting_entity_name")),
            "promoting_url": clean_str(g.get("ref_promoting_entity_url")),
            "reporting_entity": clean_str(g.get("ref_reporting_entity_name")),
            "other_codes": resolved_codes,
            "images": resolved_images,
            "pdfs": resolved_pdfs,
            "audiovisuals": resolved_av,
            "interventions": resolved_interventions,
            "archives": resolved_archives,
            "victims": linked_victims,
        }
        # Strip empty values to keep shard files small
        detail = {k: v for k, v in detail.items() if v not in ("", None, [], {})}

        shard_id = int(g["section_id"]) % NUM_SHARDS
        grave_shards[shard_id][gid] = detail

    # Process memory places
    print(f"Procesando {len(memory_places)} lugares de memoria...")
    mp_list = []
    for mp in memory_places:
        lat, lon = extract_coords(mp)
        imgs = []
        seen = set()
        for p in parse_pipe_list(mp.get("identify_image")) + parse_pipe_list(mp.get("images")):
            rel = media_rel_path(p)
            if rel and rel not in seen:
                seen.add(rel)
                imgs.append(rel)
        mp_list.append({
            "id": str(mp["section_id"]),
            "code": clean_str(mp.get("code")),
            "title": clean_str(mp.get("title")),
            "community": clean_str(mp.get("community")),
            "province": clean_str(mp.get("province")),
            "municipality": clean_str(mp.get("municipality")),
            "declaration_date": clean_date(mp.get("declaration_date")),
            "initiation_date": clean_date(mp.get("initiation_date")),
            "entity": clean_str(mp.get("entity")),
            "identification": clean_str(mp.get("identification")),
            "information": clean_str(mp.get("information")),
            "lat": lat,
            "lon": lon,
            "images": imgs,
        })

    # Write output files
    SITE_DATA.mkdir(parents=True, exist_ok=True)
    GRAVE_SHARDS.mkdir(parents=True, exist_ok=True)
    VICTIM_SHARDS.mkdir(parents=True, exist_ok=True)

    with open(SITE_DATA / "graves_index.json", "w", encoding="utf-8") as f:
        json.dump(graves_index, f, ensure_ascii=False, separators=(",", ":"))

    for sid, data in grave_shards.items():
        with open(GRAVE_SHARDS / f"{sid:02d}.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    with open(SITE_DATA / "victims_index.json", "w", encoding="utf-8") as f:
        json.dump(victims_index, f, ensure_ascii=False, separators=(",", ":"))

    for sid, data in victim_shards.items():
        with open(VICTIM_SHARDS / f"{sid:02d}.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    with open(SITE_DATA / "memory_places.json", "w", encoding="utf-8") as f:
        json.dump(mp_list, f, ensure_ascii=False, separators=(",", ":"))

    return {
        "graves_total": len(graves_index),
        "graves_geolocated": sum(1 for g in graves_index if g["lat"] is not None),
        "victims_total": len(victims_index),
        "memory_places_total": len(mp_list),
        "interventions_total": len(interventions),
        "documents_total": len(documents),
        "images_total": len(images),
        "audiovisuals_total": len(audiovisuals),
        "shards": NUM_SHARDS,
    }


def build_cuelgamuros() -> dict:
    print("Procesando archivo de Valle de Cuelgamuros...")
    wacz_src = CUELG_DIR / "collections" / "cuelgamuros" / "cuelgamuros.wacz"
    wacz_dst = SITE_CUELG / "cuelgamuros.wacz"
    link_or_copy(wacz_src, wacz_dst)

    pdfs_src_dir = CUELG_DIR / "external_pdfs"
    pdfs_dst_dir = SITE_CUELG / "pdfs"
    pdfs_meta = []
    pdf_titles = {
        "37316_Cuelgamuros.pdf": "Publicación / Dossier Valle de Cuelgamuros (MPTMD)",
        "20240709_CM_VALLE.pdf": "Acuerdo del Consejo de Ministros — Valle de Cuelgamuros (09/07/2024)",
        "20240714CUELGAMUROS.pdf": "Nota informativa — Valle de Cuelgamuros (14/07/2024)",
        "20250616_NP_IDENTIFICADOS_CUELGAMURS.pdf": "Nota de prensa — Víctimas identificadas en Cuelgamuros (16/06/2025)",
    }
    for p in sorted(pdfs_src_dir.glob("*.pdf")):
        dst = pdfs_dst_dir / p.name
        link_or_copy(p, dst)
        pdfs_meta.append({
            "filename": p.name,
            "title": pdf_titles.get(p.name, p.stem),
            "size_bytes": p.stat().st_size,
            "sha256": sha256_file(p),
            "path": f"cuelgamuros/pdfs/{p.name}",
        })

    # Catalog downloaded videos from .info.json
    videos_dir = CUELG_DIR / "external_videos"
    videos_catalog = []
    video_exts = {".mp4", ".mkv", ".webm", ".m4v", ".mov"}
    video_files_by_stem = {}
    for f in videos_dir.iterdir():
        if f.suffix.lower() in video_exts:
            video_files_by_stem[f.stem] = f

    for info_path in sorted(videos_dir.glob("*.info.json")):
        stem = info_path.name[:-len(".info.json")]
        vfile = video_files_by_stem.get(stem)
        if not vfile:
            continue
        try:
            with open(info_path, "r", encoding="utf-8") as f:
                info = json.load(f)
        except Exception:
            info = {}
        videos_catalog.append({
            "title": (info.get("title") or stem).strip(),
            "extractor": (info.get("extractor_key") or info.get("extractor") or "").strip(),
            "uploader": (info.get("uploader") or info.get("channel") or "").strip(),
            "duration": info.get("duration"),
            "upload_date": info.get("upload_date") or "",
            "webpage_url": info.get("webpage_url") or info.get("original_url") or "",
            "filename": vfile.name,
            "size_bytes": vfile.stat().st_size,
        })

    catalog = {
        "capture_date": "2026-12-12",
        "source_url": "https://elvalledecuelgamuros.gob.es/es",
        "wacz": {
            "path": "cuelgamuros/cuelgamuros.wacz",
            "size_bytes": wacz_src.stat().st_size,
            "sha256": "01f3df2cc9732cb072ddfd6c11339f5dc6519a21fd960ac4e5de3baf776d7e86",
            "pages_captured": 256,
            "pages_total": 257,
        },
        "pdfs": pdfs_meta,
        "videos": videos_catalog,
        "videos_total_bytes": sum(v["size_bytes"] for v in videos_catalog),
    }

    with open(SITE_DATA / "cuelgamuros_catalog.json", "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, separators=(",", ":"))

    return {
        "wacz_bytes": wacz_src.stat().st_size,
        "pdfs_count": len(pdfs_meta),
        "videos_count": len(videos_catalog),
        "videos_total_bytes": catalog["videos_total_bytes"],
    }


def main():
    fosas_stats = build_mapa_fosas()
    cuelg_stats = build_cuelgamuros()

    meta = {
        "generated_at": "2026-12-12",
        "capture_date": "2026-12-12",
        "source_institution": "Ministerio de Política Territorial y Memoria Democrática (Gobierno de España)",
        "mapa_fosas": fosas_stats,
        "cuelgamuros": cuelg_stats,
    }
    with open(SITE_DATA / "meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    print("\n=== Resumen de generación ===")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
