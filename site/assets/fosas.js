(() => {
  "use strict";

  const CFG = window.ARCHIVE_CONFIG || {
    MEDIA_BASE_URL: "./media",
    SHARDS: 32,
  };

  const state = {
    graves: [],
    gravesById: new Map(),
    filteredGraves: [],
    sidebarLimit: 150,
    selectedGraveId: null,
    memoryPlaces: [],
    memoryPlacesById: new Map(),
    victims: null,
    victimsLoaded: false,
    victimsLoading: false,
    filteredVictims: [],
    victimPage: 0,
    victimPageSize: 50,
    graveShardCache: new Map(),
    victimShardCache: new Map(),
    map: null,
    graveCluster: null,
    mpLayer: null,
  };

  // ---- Utilities ----
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const norm = (s) =>
    String(s ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

  const fmtNum = (n) => Number(n).toLocaleString("es-ES");

  function mediaUrl(relPath) {
    if (!relPath) return "";
    if (/^https?:\/\//i.test(relPath)) return relPath;
    const base = (CFG.MEDIA_BASE_URL || "./media").replace(/\/+$/, "");
    const clean = relPath.replace(/^\/+/, "");
    return `${base}/${clean}`;
  }

  function stateColor(st) {
    const s = (st || "").toLowerCase();
    if (s.includes("cuelgamuros")) return "#6d4c9c";
    if (s.includes("exhumada total") || s === "dignificada") return "#1d6f5f";
    if (s.includes("exhumada parcial") || s.includes("prospectada")) return "#d97706";
    if (s.includes("no exhumada")) return "#c0392b";
    return "#64748b";
  }

  function debounce(fn, ms = 180) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function sanitizeHtml(html) {
    if (!html) return "";
    const tmp = document.createElement("div");
    tmp.innerHTML = html;
    tmp
      .querySelectorAll("script, iframe, object, embed, style, link, meta, form, input, button, svg, math, base")
      .forEach((el) => el.remove());
    tmp.querySelectorAll("*").forEach((el) => {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const val = (attr.value || "").trim().toLowerCase();
        if (name.startsWith("on") || name === "style" || name === "srcdoc") {
          el.removeAttribute(attr.name);
        } else if (
          (name === "href" || name === "src" || name === "action") &&
          /^(javascript|vbscript|data):/i.test(val)
        ) {
          el.removeAttribute(attr.name);
        }
      }
      if (el.tagName === "A") {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    });
    return tmp.innerHTML;
  }

  // ---- Tabs ----
  function switchTab(tabName) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });
    document.querySelectorAll(".view-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `panel-${tabName}`);
    });
    const mobBtn = $("#btn-mobile-filters");
    if (mobBtn) mobBtn.style.display = tabName === "mapa" ? "" : "none";
    if (tabName === "mapa" && state.map) {
      setTimeout(() => state.map.invalidateSize(), 60);
    }
    if (tabName === "victimas" && !state.victimsLoaded && !state.victimsLoading) {
      loadVictimsIndex();
    }
  }

  // ---- Map initialization ----
  function initMap() {
    state.map = L.map("map", {
      center: [40.2, -3.7],
      zoom: 6,
      preferCanvas: true,
    });

    const osmLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    });

    const ignBaseLayer = L.tileLayer(
      "https://www.ign.es/wmts/ign-base?layer=IGNBaseTodo&style=default&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}",
      {
        attribution: "&copy; Instituto Geográfico Nacional (IGN España)",
        maxZoom: 19,
      }
    );

    const ignPnoaLayer = L.tileLayer(
      "https://www.ign.es/wmts/pnoa-ma?layer=OI.OrthoimageCoverage&style=default&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}",
      {
        attribution: "&copy; PNOA — Instituto Geográfico Nacional (IGN España)",
        maxZoom: 19,
      }
    );

    osmLayer.addTo(state.map);

    L.control
      .layers(
        {
          "OpenStreetMap": osmLayer,
          "IGN España (Mapa base)": ignBaseLayer,
          "IGN PNOA (Satélite)": ignPnoaLayer,
        },
        null,
        { position: "topright" }
      )
      .addTo(state.map);

    state.graveCluster = L.markerClusterGroup({
      chunkedLoading: true,
      chunkInterval: 100,
      maxClusterRadius: 48,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
    });
    state.map.addLayer(state.graveCluster);

    state.mpLayer = L.layerGroup().addTo(state.map);
  }

  function makeDotIcon(color, isSquare = false) {
    return L.divIcon({
      className: "",
      iconSize: [12, 12],
      iconAnchor: [6, 6],
      html: `<span style="display:block;width:12px;height:12px;background:${color};border:2px solid #fff;border-radius:${isSquare ? "3px" : "50%"};box-shadow:0 1px 3px rgba(0,0,0,0.35);"></span>`,
    });
  }

  const iconCache = new Map();
  function getDotIcon(color, isSquare = false) {
    const key = `${color}_${isSquare}`;
    if (!iconCache.has(key)) {
      iconCache.set(key, makeDotIcon(color, isSquare));
    }
    return iconCache.get(key);
  }

  // ---- Load graves & memory places ----
  async function initData() {
    try {
      const [gravesRes, mpRes] = await Promise.all([
        fetch("data/graves_index.json"),
        fetch("data/memory_places.json"),
      ]);
      state.graves = await gravesRes.json();
      state.memoryPlaces = await mpRes.json();

      for (const g of state.graves) {
        g._search = norm(`${g.t} ${g.c} ${g.mu} ${g.pr} ${g.cm}`);
        state.gravesById.set(g.id, g);
      }
      for (const mp of state.memoryPlaces) {
        mp._search = norm(`${mp.title} ${mp.code} ${mp.municipality} ${mp.province} ${mp.community}`);
        state.memoryPlacesById.set(mp.id, mp);
      }

      $("#cnt-mapa").textContent = fmtNum(state.graves.length);
      $("#cnt-lugares").textContent = fmtNum(state.memoryPlaces.length);
      $("#status-msg").textContent = `${fmtNum(state.graves.length)} fosas cargadas`;

      populateFilterOptions();
      renderMemoryPlacesLayer();
      renderMemoryPlacesGrid();
      applyGraveFilters(false);
      handleHash();
    } catch (err) {
      console.error(err);
      $("#status-msg").textContent = "Error al cargar los datos. Comprueba que sirves la carpeta site/ vía HTTP.";
    }
  }

  function populateFilterOptions() {
    const comms = [...new Set(state.graves.map((g) => g.cm).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, "es")
    );
    const states = [...new Set(state.graves.map((g) => g.s).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, "es")
    );

    const cmSel = $("#f-community");
    comms.forEach((c) => {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = c;
      cmSel.appendChild(o);
    });

    const stSel = $("#f-state");
    states.forEach((s) => {
      const o = document.createElement("option");
      o.value = s;
      o.textContent = s;
      stSel.appendChild(o);
    });

    updateProvinceOptions();
  }

  function updateProvinceOptions() {
    const cm = $("#f-community").value;
    const prSel = $("#f-province");
    const prev = prSel.value;
    prSel.innerHTML = '<option value="">Todas</option>';
    const provs = [
      ...new Set(
        state.graves
          .filter((g) => !cm || g.cm === cm)
          .map((g) => g.pr)
          .filter(Boolean)
      ),
    ].sort((a, b) => a.localeCompare(b, "es"));
    provs.forEach((p) => {
      const o = document.createElement("option");
      o.value = p;
      o.textContent = p;
      prSel.appendChild(o);
    });
    if (provs.includes(prev)) prSel.value = prev;
  }

  function applyGraveFilters(fitBounds = false) {
    const q = norm($("#f-query").value.trim());
    const terms = q ? q.split(/\s+/) : [];
    const cm = $("#f-community").value;
    const pr = $("#f-province").value;
    const st = $("#f-state").value;
    const onlyPdf = $("#f-pdf").checked;
    const onlyImg = $("#f-img").checked;
    const onlyAv = $("#f-av").checked;
    const onlyInt = $("#f-int").checked;

    const out = [];
    for (const g of state.graves) {
      if (cm && g.cm !== cm) continue;
      if (pr && g.pr !== pr) continue;
      if (st && g.s !== st) continue;
      if (onlyPdf && !g.hp) continue;
      if (onlyImg && !g.hi) continue;
      if (onlyAv && !g.ha) continue;
      if (onlyInt && !g.hin) continue;
      if (terms.length && !terms.every((t) => g._search.includes(t))) continue;
      out.push(g);
    }

    state.filteredGraves = out;
    state.sidebarLimit = 150;
    $("#sidebar-count").textContent = `${fmtNum(out.length)} fosas`;
    renderSidebarList();
    renderGraveMarkers(fitBounds);
  }

  function renderGraveMarkers(fitBounds = false) {
    state.graveCluster.clearLayers();
    const markers = [];
    const bounds = [];
    for (const g of state.filteredGraves) {
      if (g.lat == null || g.lon == null) continue;
      const m = L.marker([g.lat, g.lon], {
        icon: getDotIcon(stateColor(g.s)),
      });
      m.bindTooltip(
        `<strong>${esc(g.t)}</strong><br>${esc(g.mu || g.pr || "")} · ${esc(g.s)}`,
        { direction: "top", offset: [0, -6] }
      );
      m.on("click", () => openGraveDetail(g.id));
      markers.push(m);
      if (fitBounds) bounds.push([g.lat, g.lon]);
    }
    state.graveCluster.addLayers(markers);
    if (fitBounds && bounds.length) {
      state.map.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 });
    }
  }

  function renderMemoryPlacesLayer() {
    state.mpLayer.clearLayers();
    if (!$("#f-mp").checked) return;
    for (const mp of state.memoryPlaces) {
      if (mp.lat == null || mp.lon == null) continue;
      const m = L.marker([mp.lat, mp.lon], {
        icon: getDotIcon("#1d3557", true),
        zIndexOffset: 200,
      });
      m.bindTooltip(
        `<strong>Lugar de Memoria:</strong> ${esc(mp.title)}<br>${esc(mp.municipality || mp.province || "")}`,
        { direction: "top", offset: [0, -6] }
      );
      m.on("click", () => openMemoryPlaceModal(mp));
      state.mpLayer.addLayer(m);
    }
  }

  function renderSidebarList() {
    const list = $("#sidebar-list");
    const slice = state.filteredGraves.slice(0, state.sidebarLimit);
    if (!slice.length) {
      list.innerHTML = '<div class="empty-state">No hay fosas que coincidan con los filtros.</div>';
      return;
    }

    const html = slice
      .map((g) => {
        const sel = g.id === state.selectedGraveId ? "selected" : "";
        const col = stateColor(g.s);
        return `
          <div class="grave-item ${sel}" data-gid="${esc(g.id)}">
            <div class="grave-item-title">
              <span>${esc(g.t)}</span>
              <span class="mono muted">${esc(g.c)}</span>
            </div>
            <div class="grave-item-meta">
              <span>${esc([g.mu, g.pr].filter(Boolean).join(", "))}</span>
              ${g.nb ? `<span>· ${esc(g.nb)} est.</span>` : ""}
            </div>
            <div class="grave-badges">
              <span class="badge"><span class="badge-dot" style="background:${col}"></span>${esc(g.s)}</span>
              ${g.hp ? '<span class="badge badge-pdf">PDF</span>' : ""}
              ${g.hi ? '<span class="badge badge-img">Fotos</span>' : ""}
              ${g.ha ? '<span class="badge badge-av">Vídeo</span>' : ""}
              ${g.nv ? `<span class="badge badge-vic">${g.nv} víct.</span>` : ""}
            </div>
          </div>`;
      })
      .join("");

    const more =
      state.filteredGraves.length > state.sidebarLimit
        ? `<div style="padding:10px;text-align:center;"><button class="btn btn-sm" id="btn-more-graves">Mostrar más (${fmtNum(
            state.filteredGraves.length - state.sidebarLimit
          )} restantes)</button></div>`
        : "";

    list.innerHTML = html + more;

    list.querySelectorAll(".grave-item").forEach((el) => {
      el.addEventListener("click", () => {
        const gid = el.dataset.gid;
        const g = state.gravesById.get(gid);
        $(".sidebar")?.classList.remove("mobile-open");
        if (g && g.lat != null && g.lon != null) {
          state.map.setView([g.lat, g.lon], Math.max(state.map.getZoom(), 13));
        }
        openGraveDetail(gid);
      });
    });

    const moreBtn = $("#btn-more-graves");
    if (moreBtn) {
      moreBtn.addEventListener("click", () => {
        state.sidebarLimit += 200;
        renderSidebarList();
      });
    }
  }

  // ---- Grave detail drawer ----
  async function getGraveDetail(gid) {
    const sid = String(Number(gid) % CFG.SHARDS).padStart(2, "0");
    if (!state.graveShardCache.has(sid)) {
      const res = await fetch(`data/graves_shards/${sid}.json`);
      const data = await res.json();
      state.graveShardCache.set(sid, data);
    }
    return state.graveShardCache.get(sid)[gid];
  }

  async function openGraveDetail(gid) {
    state.selectedGraveId = gid;
    document.querySelectorAll(".grave-item.selected").forEach((el) => el.classList.remove("selected"));
    const item = document.querySelector(`.grave-item[data-gid="${gid}"]`);
    if (item) item.classList.add("selected");

    const drawer = $("#detail-drawer");
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    $("#drawer-body").innerHTML = '<div class="empty-state">Cargando ficha completa…</div>';

    if (location.hash !== `#fosa=${gid}`) {
      history.replaceState(null, "", `#fosa=${gid}`);
    }

    const d = await getGraveDetail(gid);
    if (!d) {
      $("#drawer-body").innerHTML = '<div class="empty-state">No se encontró el detalle de esta fosa.</div>';
      return;
    }

    $("#drawer-kicker").textContent = `Código ${d.code || "—"} · ID ${d.id}`;
    $("#drawer-title").textContent = d.title || `Fosa ${d.code || d.id}`;
    const col = stateColor(d.state);
    $("#drawer-badges").innerHTML = `
      <span class="badge"><span class="badge-dot" style="background:${col}"></span>${esc(d.state || "Sin especificar")}</span>
      ${d.type ? `<span class="badge">${esc(d.type)}</span>` : ""}
      ${d.grave_category ? `<span class="badge">${esc(d.grave_category)}</span>` : ""}
    `;

    const sections = [];

    // 1. Ubicación y cifras
    const kvs = [
      ["Municipio", d.municipality],
      ["Provincia", d.province],
      ["Comunidad Autónoma", d.community],
      ["Fecha del suceso", d.event_date],
      ["Personas enterradas (est.)", d.n_buried],
      ["Identificadas", d.n_identified],
      ["No identificadas", d.n_unidentified],
      ["Subcategoría", d.grave_subcategory],
      ["Tipo de depósito", d.deposit_type],
      ["Propiedad del terreno", d.property_type],
      ["Contexto de muerte", d.death_context],
      ["Tipo de enterramiento", d.buried_type],
      ["Fecha dignificación", d.dignified_date],
      ["Última modificación", d.modification_date],
    ].filter(([, v]) => v !== undefined && v !== null && v !== "");

    let coordsHtml = "";
    if (d.lat != null && d.lon != null) {
      coordsHtml = `
        <div style="margin-top:10px; font-size:12.5px; display:flex; gap:12px; align-items:center; flex-wrap:wrap;">
          <span class="mono muted">${d.lat}, ${d.lon}</span>
          <a href="https://www.openstreetmap.org/?mlat=${d.lat}&mlon=${d.lon}#map=16/${d.lat}/${d.lon}" target="_blank" rel="noopener">Abrir en OpenStreetMap ↗</a>
        </div>`;
    }

    sections.push(`
      <div class="detail-section">
        <h3>Datos generales</h3>
        <div class="kv-grid">
          ${kvs.map(([k, v]) => `<div class="kv-item"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("")}
        </div>
        ${d.n_buried_remark ? `<p class="prose-block" style="margin-top:10px;"><strong>Nota sobre cifra:</strong> ${esc(d.n_buried_remark)}</p>` : ""}
        ${coordsHtml}
      </div>
    `);

    // 2. Contexto histórico / observaciones / emplazamiento
    if (d.summary_context || d.obs || d.emplacement) {
      sections.push(`
        <div class="detail-section">
          <h3>Contexto histórico y observaciones</h3>
          ${d.emplacement ? `<p class="prose-block"><strong>Emplazamiento:</strong> ${esc(d.emplacement)}</p>` : ""}
          ${d.summary_context ? `<div class="prose-block">${sanitizeHtml(d.summary_context)}</div>` : ""}
          ${d.obs ? `<div class="prose-block" style="margin-top:8px;"><strong>Observaciones:</strong> ${sanitizeHtml(d.obs)}</div>` : ""}
        </div>
      `);
    }

    // 3. Víctimas documentadas
    if (d.victims && d.victims.length) {
      sections.push(`
        <div class="detail-section">
          <h3>Víctimas documentadas (${fmtNum(d.victims.length)})</h3>
          ${d.victims.length > 8 ? '<input class="input" id="drawer-vic-filter" type="search" placeholder="Filtrar víctimas de esta fosa…" style="margin-bottom:8px;">' : ""}
          <div class="victim-chip-list" id="drawer-vic-list">
            ${d.victims
              .map(
                (v) => `
                <div class="victim-row-mini" data-vid="${esc(v.id)}" data-vsearch="${esc(norm(v.n + " " + v.bp))}">
                  <span><strong>${esc(v.n || "Sin nombre")}</strong>${v.bp ? ` <span class="muted">· ${esc(v.bp)}</span>` : ""}</span>
                  <span class="mono muted">${esc(v.dd || "")}</span>
                </div>`
              )
              .join("")}
          </div>
        </div>
      `);
    }

    // 4. Documentos PDF
    if (d.pdfs && d.pdfs.length) {
      sections.push(`
        <div class="detail-section">
          <h3>Documentos PDF (${d.pdfs.length})</h3>
          <div class="doc-list">
            ${d.pdfs
              .map(
                (p) => `
                <div class="doc-card">
                  <div>
                    <strong>${esc(p.title)}</strong>
                    ${p.description ? `<div class="muted" style="font-size:12px;">${esc(p.description)}</div>` : ""}
                  </div>
                  <a class="btn btn-sm" href="${esc(mediaUrl(p.path))}" target="_blank" rel="noopener">Abrir PDF ↗</a>
                </div>`
              )
              .join("")}
          </div>
        </div>
      `);
    }

    // 5. Intervenciones arqueológicas
    if (d.interventions && d.interventions.length) {
      sections.push(`
        <div class="detail-section">
          <h3>Intervenciones arqueológicas (${d.interventions.length})</h3>
          <div class="doc-list">
            ${d.interventions
              .map(
                (it) => `
                <div class="doc-card">
                  <div>
                    <strong>${esc(it.type || "Intervención")}</strong>
                    <div class="muted" style="font-size:12px;">
                      ${esc([it.date_start, it.date_end].filter(Boolean).join(" → "))}
                      ${it.exhumed_count ? ` · ${fmtNum(it.exhumed_count)} individuos exhumados` : ""}
                    </div>
                  </div>
                  ${it.memoria_pdf ? `<a class="btn btn-sm" href="${esc(mediaUrl(it.memoria_pdf))}" target="_blank" rel="noopener">Memoria PDF ↗</a>` : ""}
                </div>`
              )
              .join("")}
          </div>
        </div>
      `);
    }

    // 6. Imágenes
    if (d.images && d.images.length) {
      sections.push(`
        <div class="detail-section">
          <h3>Fotografías (${d.images.length})</h3>
          <div class="img-grid">
            ${d.images
              .map(
                (img) => `
                <a class="img-thumb" href="${esc(mediaUrl(img.path))}" target="_blank" rel="noopener" title="${esc(img.title || img.description || "Ver imagen")}">
                  <img src="${esc(mediaUrl(img.path))}" alt="${esc(img.title || "Fotografía de fosa")}" loading="lazy">
                  <div class="cap">${esc(img.title || img.photographer || "Ver imagen")}</div>
                </a>`
              )
              .join("")}
          </div>
        </div>
      `);
    }

    // 7. Audiovisuales
    if (d.audiovisuals && d.audiovisuals.length) {
      sections.push(`
        <div class="detail-section">
          <h3>Audiovisuales (${d.audiovisuals.length})</h3>
          <div class="doc-list">
            ${d.audiovisuals
              .map(
                (av) => `
                <div class="doc-card" style="flex-direction:column;">
                  <div>
                    <strong>${esc(av.title || "Audiovisual")}</strong>
                    ${av.date ? `<span class="mono muted"> · ${esc(av.date)}</span>` : ""}
                    ${av.summary ? `<div class="muted" style="font-size:12.5px; margin-top:4px;">${esc(av.summary)}</div>` : ""}
                  </div>
                  <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:6px;">
                    ${av.video ? `<a class="btn btn-sm" href="${esc(mediaUrl(av.video))}" target="_blank" rel="noopener">Ver vídeo local ↗</a>` : ""}
                    ${(av.external || [])
                      .map((u) => `<a class="btn btn-sm" href="${esc(u.url)}" target="_blank" rel="noopener">Enlace externo ↗</a>`)
                      .join("")}
                  </div>
                </div>`
              )
              .join("")}
          </div>
        </div>
      `);
    }

    // 8. Fuentes, entidades, otros códigos y archivos
    if (d.source || d.promoting_entity || d.reporting_entity || (d.other_codes && d.other_codes.length) || (d.archives && d.archives.length)) {
      sections.push(`
        <div class="detail-section">
          <h3>Fuentes y entidades</h3>
          ${d.promoting_entity ? `<p style="font-size:13px; margin:0 0 6px;"><strong>Entidad promotora:</strong> ${esc(d.promoting_entity)} ${d.promoting_url ? `(<a href="${esc(d.promoting_url)}" target="_blank" rel="noopener">web ↗</a>)` : ""}</p>` : ""}
          ${d.reporting_entity ? `<p style="font-size:13px; margin:0 0 6px;"><strong>Entidad informante:</strong> ${esc(d.reporting_entity)}</p>` : ""}
          ${d.other_codes && d.other_codes.length ? `<p style="font-size:13px; margin:0 0 8px;"><strong>Otros códigos:</strong> ${d.other_codes.map((c) => `${esc(c.code)} (${esc(c.typology || c.entity || "otro")})`).join(" · ")}</p>` : ""}
          ${d.archives && d.archives.length ? `<div style="margin-bottom:8px;"><strong>Archivos consultados:</strong><ul style="margin:4px 0 0; padding-left:18px; font-size:13px;">${d.archives.map((a) => `<li>${esc([a.entity, a.reference, a.description].filter(Boolean).join(" — "))}</li>`).join("")}</ul></div>` : ""}
          ${d.source ? `<div class="prose-block" style="font-size:12.5px; color:var(--ink-muted); margin-top:8px;"><strong>Fuentes:</strong>\n${esc(d.source)}</div>` : ""}
        </div>
      `);
    }

    $("#drawer-body").innerHTML = sections.join("");

    // Bind victim clicks & mini-filter inside drawer
    $("#drawer-body").querySelectorAll(".victim-row-mini").forEach((el) => {
      el.addEventListener("click", () => openVictimModal(el.dataset.vid));
    });
    const vf = $("#drawer-vic-filter");
    if (vf) {
      vf.addEventListener("input", () => {
        const q = norm(vf.value.trim());
        $("#drawer-vic-list").querySelectorAll(".victim-row-mini").forEach((el) => {
          el.style.display = !q || el.dataset.vsearch.includes(q) ? "" : "none";
        });
      });
    }
  }

  function closeDrawer() {
    $("#detail-drawer").classList.remove("open");
    $("#detail-drawer").setAttribute("aria-hidden", "true");
    state.selectedGraveId = null;
    document.querySelectorAll(".grave-item.selected").forEach((el) => el.classList.remove("selected"));
  }

  // ---- Victims tab ----
  async function loadVictimsIndex() {
    state.victimsLoading = true;
    $("#v-tbody").innerHTML = '<tr><td colspan="6" class="empty-state">Cargando 71.136 registros del censo de víctimas…</td></tr>';
    try {
      const res = await fetch("data/victims_index.json");
      const raw = await res.json();
      // Pre-compute normalized search string
      state.victims = raw.map((r) => ({
        id: r[0],
        name: r[1],
        nick: r[2],
        gender: r[3],
        bdate: r[4],
        bplace: r[5],
        ddate: r[6],
        dplace: r[7],
        prof: r[8],
        graves: r[9] || [],
        _s: norm(`${r[1]} ${r[2]} ${r[5]} ${r[7]} ${r[8]}`),
      }));
      state.victimsLoaded = true;
      $("#cnt-victimas").textContent = fmtNum(state.victims.length);
      applyVictimFilters();
    } catch (err) {
      console.error(err);
      $("#v-tbody").innerHTML = '<tr><td colspan="6" class="empty-state">Error al cargar el censo de víctimas.</td></tr>';
    } finally {
      state.victimsLoading = false;
    }
  }

  function applyVictimFilters() {
    if (!state.victims) return;
    const q = norm($("#v-query").value.trim());
    const terms = q ? q.split(/\s+/) : [];
    const gender = $("#v-gender").value;
    const hasGrave = $("#v-has-grave").checked;

    const out = [];
    for (const v of state.victims) {
      if (gender && v.gender !== gender) continue;
      if (hasGrave && !v.graves.length) continue;
      if (terms.length && !terms.every((t) => v._s.includes(t))) continue;
      out.push(v);
    }
    state.filteredVictims = out;
    state.victimPage = 0;
    $("#v-count").textContent = `${fmtNum(out.length)} víctimas`;
    renderVictimsTable();
  }

  function renderVictimsTable() {
    const start = state.victimPage * state.victimPageSize;
    const end = Math.min(start + state.victimPageSize, state.filteredVictims.length);
    const slice = state.filteredVictims.slice(start, end);

    const tbody = $("#v-tbody");
    if (!slice.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No se encontraron víctimas con ese criterio.</td></tr>';
    } else {
      tbody.innerHTML = slice
        .map(
          (v) => `
          <tr class="clickable" data-vid="${esc(v.id)}">
            <td><strong>${esc(v.name || "Sin nombre")}</strong>${v.nick ? ` <span class="muted">(${esc(v.nick)})</span>` : ""}</td>
            <td>${esc(v.gender || "—")}</td>
            <td>${esc([v.bdate, v.bplace].filter(Boolean).join(" · ") || "—")}</td>
            <td>${esc([v.ddate, v.dplace].filter(Boolean).join(" · ") || "—")}</td>
            <td>${esc(v.prof || "—")}</td>
            <td>${v.graves.length ? `<span class="badge badge-vic">${v.graves.length} fosa${v.graves.length > 1 ? "s" : ""}</span>` : '<span class="muted">—</span>'}</td>
          </tr>`
        )
        .join("");

      tbody.querySelectorAll("tr[data-vid]").forEach((tr) => {
        tr.addEventListener("click", () => openVictimModal(tr.dataset.vid));
      });
    }

    const totalPages = Math.max(1, Math.ceil(state.filteredVictims.length / state.victimPageSize));
    $("#v-page-info").textContent = `Mostrando ${slice.length ? fmtNum(start + 1) : 0}–${fmtNum(end)} de ${fmtNum(
      state.filteredVictims.length
    )} (página ${state.victimPage + 1} de ${fmtNum(totalPages)})`;
    $("#v-prev").disabled = state.victimPage <= 0;
    $("#v-next").disabled = state.victimPage >= totalPages - 1;
  }

  // ---- Victim Detail Modal ----
  async function getVictimExtra(vid) {
    const sid = String(Number(vid) % CFG.SHARDS).padStart(2, "0");
    if (!state.victimShardCache.has(sid)) {
      const res = await fetch(`data/victims_shards/${sid}.json`);
      const data = await res.json();
      state.victimShardCache.set(sid, data);
    }
    return state.victimShardCache.get(sid)[vid] || {};
  }

  async function openVictimModal(vid) {
    openModal("Ficha de víctima", `ID ${vid}`, '<div class="empty-state">Cargando datos…</div>');
    const extra = await getVictimExtra(vid);
    let base = null;
    if (state.victims) {
      base = state.victims.find((v) => v.id === vid);
    }

    const title = base?.name || `Víctima #${vid}`;
    $("#modal-title").textContent = title;
    $("#modal-kicker").textContent = `Censo de Víctimas · ID ${vid}${base?.nick ? ` · "${base.nick}"` : ""}`;

    const kvs = [
      ["Sexo", base?.gender],
      ["Profesión", base?.prof],
      ["Fecha de nacimiento", [base?.bdate, extra.birthdate_end].filter(Boolean).join(" – ")],
      ["Lugar de nacimiento", extra.birthplace_full || base?.bplace],
      ["Residencia", extra.residence],
      ["Fecha de fallecimiento", [base?.ddate, extra.dead_date_end].filter(Boolean).join(" – ")],
      ["Lugar de fallecimiento", extra.dead_place_full || base?.dplace],
      ["Fecha de inhumación", extra.date_of_burial],
      ["Tipología", extra.typology],
    ].filter(([, v]) => v);

    let html = `
      <div class="detail-section">
        <div class="kv-grid">
          ${kvs.map(([k, v]) => `<div class="kv-item"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("")}
        </div>
      </div>
    `;

    if (extra.images && extra.images.length) {
      html += `
        <div class="detail-section">
          <h3>Fotografía</h3>
          <div class="img-grid">
            ${extra.images
              .map(
                (p) => `<a class="img-thumb" href="${esc(mediaUrl(p))}" target="_blank" rel="noopener"><img src="${esc(mediaUrl(p))}" alt="Retrato"></a>`
              )
              .join("")}
          </div>
        </div>`;
    }

    if (extra.biography) {
      html += `<div class="detail-section"><h3>Biografía</h3><div class="prose-block">${sanitizeHtml(extra.biography)}</div></div>`;
    }
    if (extra.observations) {
      html += `<div class="detail-section"><h3>Observaciones</h3><div class="prose-block">${sanitizeHtml(extra.observations)}</div></div>`;
    }

    const gids = base?.graves || [];
    if (gids.length) {
      html += `
        <div class="detail-section">
          <h3>Fosas vinculadas</h3>
          <div class="doc-list">
            ${gids
              .map((gid) => {
                const g = state.gravesById.get(gid);
                const label = g ? `${g.t} (${[g.mu, g.pr].filter(Boolean).join(", ")})` : `Fosa #${gid}`;
                return `
                  <div class="doc-card">
                    <span><strong>${esc(label)}</strong></span>
                    <button class="btn btn-sm btn-primary jump-grave" data-gid="${esc(gid)}">Ver en el mapa</button>
                  </div>`;
              })
              .join("")}
          </div>
        </div>`;
    }

    $("#modal-body").innerHTML = html;
    $("#modal-body").querySelectorAll(".jump-grave").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = btn.dataset.gid;
        closeModal();
        switchTab("mapa");
        const g = state.gravesById.get(gid);
        if (g && g.lat != null && g.lon != null) {
          state.map.setView([g.lat, g.lon], 13);
        }
        openGraveDetail(gid);
      });
    });
  }

  // ---- Memory Places tab & modal ----
  function renderMemoryPlacesGrid() {
    const q = norm($("#mp-query").value.trim());
    const list = q ? state.memoryPlaces.filter((m) => m._search.includes(q)) : state.memoryPlaces;
    $("#mp-count").textContent = `${fmtNum(list.length)} lugares de memoria`;

    const grid = $("#mp-grid");
    grid.innerHTML = list
      .map(
        (mp) => `
        <article class="card">
          <div class="mono muted">${esc(mp.code || `ID ${mp.id}`)}${mp.declaration_date ? ` · Declarado ${esc(mp.declaration_date)}` : ""}</div>
          <h3>${esc(mp.title)}</h3>
          <div class="meta">${esc([mp.municipality, mp.province, mp.community].filter(Boolean).join(" · "))}</div>
          <p class="muted" style="font-size:13px; margin:0; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden;">
            ${esc(mp.identification || "")}
          </p>
          <div style="display:flex; gap:8px; margin-top:auto; padding-top:8px;">
            <button class="btn btn-sm btn-primary mp-open" data-mpid="${esc(mp.id)}">Ver ficha</button>
            ${mp.lat != null ? `<button class="btn btn-sm mp-map" data-mpid="${esc(mp.id)}">Ubicar en mapa</button>` : ""}
          </div>
        </article>`
      )
      .join("");

    grid.querySelectorAll(".mp-open").forEach((b) => {
      b.addEventListener("click", () => openMemoryPlaceModal(state.memoryPlacesById.get(b.dataset.mpid)));
    });
    grid.querySelectorAll(".mp-map").forEach((b) => {
      b.addEventListener("click", () => {
        const mp = state.memoryPlacesById.get(b.dataset.mpid);
        $("#f-mp").checked = true;
        renderMemoryPlacesLayer();
        switchTab("mapa");
        state.map.setView([mp.lat, mp.lon], 14);
        openMemoryPlaceModal(mp);
      });
    });
  }

  function openMemoryPlaceModal(mp) {
    if (!mp) return;
    let html = `
      <div class="detail-section">
        <div class="kv-grid">
          <div class="kv-item"><span class="k">Municipio</span><span class="v">${esc(mp.municipality || "—")}</span></div>
          <div class="kv-item"><span class="k">Provincia</span><span class="v">${esc(mp.province || "—")}</span></div>
          <div class="kv-item"><span class="k">Comunidad</span><span class="v">${esc(mp.community || "—")}</span></div>
          <div class="kv-item"><span class="k">Declaración</span><span class="v">${esc(mp.declaration_date || "—")}</span></div>
          <div class="kv-item"><span class="k">Incoación</span><span class="v">${esc(mp.initiation_date || "—")}</span></div>
          <div class="kv-item"><span class="k">Entidad</span><span class="v">${esc(mp.entity || "—")}</span></div>
        </div>
      </div>
    `;
    if (mp.identification) {
      html += `<div class="detail-section"><h3>Identificación histórica</h3><div class="prose-block">${sanitizeHtml(mp.identification)}</div></div>`;
    }
    if (mp.information) {
      html += `<div class="detail-section"><h3>Información jurídica y administrativa</h3><div class="prose-block">${sanitizeHtml(mp.information)}</div></div>`;
    }
    if (mp.images && mp.images.length) {
      html += `
        <div class="detail-section">
          <h3>Fotografías (${mp.images.length})</h3>
          <div class="img-grid">
            ${mp.images
              .map(
                (p) => `<a class="img-thumb" href="${esc(mediaUrl(p))}" target="_blank" rel="noopener"><img src="${esc(mediaUrl(p))}" alt="Lugar de Memoria" loading="lazy"></a>`
              )
              .join("")}
          </div>
        </div>`;
    }
    openModal(mp.title, `Lugar de Memoria Democrática · ${mp.code || mp.id}`, html);
  }

  // ---- Generic Modal ----
  function openModal(title, kicker, bodyHtml) {
    $("#modal-title").textContent = title;
    $("#modal-kicker").textContent = kicker;
    $("#modal-body").innerHTML = bodyHtml;
    $("#modal-backdrop").classList.add("open");
  }
  function closeModal() {
    $("#modal-backdrop").classList.remove("open");
  }

  // ---- Hash routing ----
  function handleHash() {
    const h = location.hash;
    if (h === "#victimas") {
      switchTab("victimas");
    } else if (h === "#lugares") {
      switchTab("lugares");
    } else if (h.startsWith("#fosa=")) {
      const gid = h.slice("#fosa=".length);
      const g = state.gravesById.get(gid);
      if (g) {
        switchTab("mapa");
        if (g.lat != null && g.lon != null) {
          state.map.setView([g.lat, g.lon], 13);
        }
        openGraveDetail(gid);
      }
    }
  }

  // ---- Events ----
  function bindEvents() {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.addEventListener("click", () => {
        switchTab(b.dataset.tab);
        if (b.dataset.tab === "victimas") history.replaceState(null, "", "#victimas");
        else if (b.dataset.tab === "lugares") history.replaceState(null, "", "#lugares");
        else history.replaceState(null, "", "#mapa");
      });
    });

    $("#f-query").addEventListener("input", debounce(() => applyGraveFilters(false), 180));
    $("#f-community").addEventListener("change", () => {
      updateProvinceOptions();
      applyGraveFilters(true);
    });
    $("#f-province").addEventListener("change", () => applyGraveFilters(true));
    $("#f-state").addEventListener("change", () => applyGraveFilters(false));
    ["#f-pdf", "#f-img", "#f-av", "#f-int"].forEach((s) => {
      $(s).addEventListener("change", () => applyGraveFilters(false));
    });
    $("#f-mp").addEventListener("change", renderMemoryPlacesLayer);

    $("#f-reset").addEventListener("click", () => {
      $("#f-query").value = "";
      $("#f-community").value = "";
      updateProvinceOptions();
      $("#f-province").value = "";
      $("#f-state").value = "";
      ["#f-pdf", "#f-img", "#f-av", "#f-int"].forEach((s) => ($(s).checked = false));
      applyGraveFilters(false);
      state.map.setView([40.2, -3.7], 6);
    });
    $("#f-fit").addEventListener("click", () => {
      $(".sidebar")?.classList.remove("mobile-open");
      renderGraveMarkers(true);
    });
    $("#btn-mobile-filters")?.addEventListener("click", () => {
      $(".sidebar")?.classList.toggle("mobile-open");
    });
    $("#btn-mobile-close-filters")?.addEventListener("click", () => {
      $(".sidebar")?.classList.remove("mobile-open");
    });
    $("#drawer-close").addEventListener("click", closeDrawer);

    $("#v-query").addEventListener("input", debounce(applyVictimFilters, 180));
    $("#v-gender").addEventListener("change", applyVictimFilters);
    $("#v-has-grave").addEventListener("change", applyVictimFilters);
    $("#v-prev").addEventListener("click", () => {
      if (state.victimPage > 0) {
        state.victimPage--;
        renderVictimsTable();
      }
    });
    $("#v-next").addEventListener("click", () => {
      state.victimPage++;
      renderVictimsTable();
    });

    $("#mp-query").addEventListener("input", debounce(renderMemoryPlacesGrid, 150));

    $("#modal-close").addEventListener("click", closeModal);
    $("#modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("#modal-backdrop")) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if ($("#modal-backdrop").classList.contains("open")) closeModal();
        else closeDrawer();
      }
    });
  }

  // ---- Boot ----
  initMap();
  bindEvents();
  initData();
})();
