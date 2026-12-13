(() => {
  "use strict";

  const CFG = window.ARCHIVE_CONFIG || {
    CUELGAMUROS_WACZ_URL: "./cuelgamuros/cuelgamuros.wacz",
    CUELGAMUROS_VIDEOS_BASE_URL: "./cuelgamuros/videos",
  };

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

  let catalog = null;
  let videos = [];

  function fmtBytes(bytes) {
    if (!bytes) return "—";
    const units = ["B", "KB", "MB", "GB"];
    let v = bytes;
    let u = 0;
    while (v >= 1024 && u < units.length - 1) {
      v /= 1024;
      u++;
    }
    return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[u]}`;
  }

  function fmtDuration(sec) {
    if (!sec || isNaN(sec)) return "—";
    const s = Math.round(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }

  function videoUrl(filename) {
    const base = (CFG.CUELGAMUROS_VIDEOS_BASE_URL || "./cuelgamuros/videos").replace(/\/+$/, "");
    return `${base}/${encodeURIComponent(filename)}`;
  }

  function switchTab(tabName) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });
    document.querySelectorAll(".view-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `panel-${tabName}`);
    });
  }

  function mountReplay(targetUrl) {
    const stage = $("#replay-stage");
    const waczAbs = new URL(CFG.CUELGAMUROS_WACZ_URL || "./cuelgamuros/cuelgamuros.wacz", location.href).href;
    stage.innerHTML = "";
    const el = document.createElement("replay-web-page");
    el.setAttribute("source", waczAbs);
    el.setAttribute("url", targetUrl);
    el.setAttribute("replaybase", "./replay/");
    el.setAttribute("embed", "default");
    stage.appendChild(el);
  }

  function renderPdfs() {
    const grid = $("#pdfs-grid");
    grid.innerHTML = (catalog.pdfs || [])
      .map(
        (p) => `
        <article class="card">
          <div class="mono muted">${esc(p.filename)} · ${fmtBytes(p.size_bytes)}</div>
          <h3>${esc(p.title)}</h3>
          <div class="mono muted" style="font-size:11px; word-break:break-all;">SHA-256: ${esc(p.sha256)}</div>
          <div style="display:flex; gap:8px; margin-top:auto; padding-top:8px;">
            <a class="btn btn-sm btn-primary" href="${esc(p.path)}" target="_blank" rel="noopener">Abrir PDF ↗</a>
            <a class="btn btn-sm" href="${esc(p.path)}" download>Descargar</a>
          </div>
        </article>`
      )
      .join("");

    if (catalog.wacz) {
      $("#wacz-meta").textContent =
        `Archivo: ${catalog.wacz.path} | Tamaño: ${fmtBytes(catalog.wacz.size_bytes)} | ` +
        `Páginas: ${catalog.wacz.pages_captured}/${catalog.wacz.pages_total} | ` +
        `SHA-256: ${catalog.wacz.sha256}`;
    }
  }

  function renderVideos() {
    const q = norm($("#vid-query").value.trim());
    const terms = q ? q.split(/\s+/) : [];
    const src = $("#vid-source").value;

    const list = videos.filter((v) => {
      if (src && v.extractor !== src) return false;
      if (terms.length && !terms.every((t) => v._s.includes(t))) return false;
      return true;
    });

    $("#vid-count").textContent = `${list.length.toLocaleString("es-ES")} vídeos`;
    const tbody = $("#vid-tbody");
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No hay vídeos que coincidan.</td></tr>';
      return;
    }

    tbody.innerHTML = list
      .map(
        (v) => `
        <tr>
          <td>
            <strong>${esc(v.title)}</strong>
            ${v.uploader ? `<div class="muted" style="font-size:12px;">${esc(v.uploader)}</div>` : ""}
          </td>
          <td><span class="badge">${esc(v.extractor || "web")}</span></td>
          <td class="mono">${fmtDuration(v.duration)}</td>
          <td class="mono">${fmtBytes(v.size_bytes)}</td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <a class="btn btn-sm btn-primary" href="${esc(videoUrl(v.filename))}" target="_blank" rel="noopener">Ver copia local ↗</a>
              ${v.webpage_url ? `<a class="btn btn-sm" href="${esc(v.webpage_url)}" target="_blank" rel="noopener">Origen ↗</a>` : ""}
            </div>
          </td>
        </tr>`
      )
      .join("");
  }

  async function init() {
    const waczHref = CFG.CUELGAMUROS_WACZ_URL || "./cuelgamuros/cuelgamuros.wacz";
    $("#btn-dl-wacz").href = waczHref;

    mountReplay("https://elvalledecuelgamuros.gob.es/es");

    try {
      const res = await fetch("data/cuelgamuros_catalog.json");
      catalog = await res.json();
      $("#cnt-pdfs").textContent = (catalog.pdfs || []).length;
      $("#cnt-videos").textContent = (catalog.videos || []).length;
      $("#cuelg-status").textContent =
        `WACZ ${fmtBytes(catalog.wacz?.size_bytes)} · ${(catalog.videos || []).length} vídeos (${fmtBytes(catalog.videos_total_bytes)})`;

      renderPdfs();

      videos = (catalog.videos || []).map((v) => ({
        ...v,
        _s: norm(`${v.title} ${v.uploader} ${v.extractor}`),
      }));

      const sources = [...new Set(videos.map((v) => v.extractor).filter(Boolean))].sort();
      const sel = $("#vid-source");
      sources.forEach((s) => {
        const o = document.createElement("option");
        o.value = s;
        o.textContent = s;
        sel.appendChild(o);
      });
      renderVideos();
    } catch (err) {
      console.error(err);
      $("#cuelg-status").textContent = "Error al cargar el catálogo de Cuelgamuros.";
    }

    if (location.hash === "#documentos") switchTab("documentos");
    else if (location.hash === "#videos") switchTab("videos");
  }

  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.addEventListener("click", () => {
      switchTab(b.dataset.tab);
      history.replaceState(null, "", `#${b.dataset.tab}`);
    });
  });

  document.querySelectorAll(".rwp-jump").forEach((b) => {
    b.addEventListener("click", () => mountReplay(b.dataset.url));
  });

  $("#vid-query").addEventListener("input", renderVideos);
  $("#vid-source").addEventListener("change", renderVideos);

  init();
})();
