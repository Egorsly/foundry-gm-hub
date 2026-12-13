// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "images"  v1.0.0
//
//  Поиск картинок в интернете + сохранение их в ассеты мира.
//
//  ЗАЧЕМ ЭТО ВООБЩЕ НУЖНО (главное, что стоит понять):
//  Браузерный клиент Foundry НЕ может просто так взять картинку
//  с чужого домена и подсунуть её в texture.src — упрётся в CORS,
//  а сохранить файл на сервер имеет право только пользователь
//  с правом FILES_UPLOAD (обычно — ГМ). Поэтому:
//
//    1) ПОИСК идёт в Wikimedia Commons API — единственный крупный
//       бесплатный источник картинок, который отдаёт JSON с
//       заголовком Access-Control-Allow-Origin: * (параметр
//       &origin=*). Ключа не нужно. Ищет отлично по существам,
//       животным, растениям, предметам — то, что и нужно Полиморфу.
//
//    2) СКАЧИВАНИЕ файла выполняется на КЛИЕНТЕ ГМА (через роутинг
//       ядра), потому что upload.wikimedia.org тоже отдаёт CORS-*,
//       а foundry.applications.apps.FilePicker.implementation.upload требует прав ГМа. Файл ложится в
//       папку ассетов мира и дальше является обычной локальной
//       текстурой — никаких проблем с отображением у игроков.
//
//  Провайдеры вынесены в PROVIDERS — можно добавить свой
//  (Pexels/Unsplash/Openverse) c ключом в настройках, не трогая
//  остальной код.
//
//  Использование:
//    const hub = game.modules.get("gm-hub").api;
//    const I = hub.mod("images");
//
//    const hits = await I.search("волк", { limit: 12 });
//    // → [{ title, thumb, url, width, height, mime, credit, license }]
//
//    const path = await I.saveToWorld(hits[0].url, "wolf");
//    // → "worlds/<world>/gm-hub-images/wolf-1712345678.jpg"
//
//    const res = await I.pick("волк");   // диалог-галерея, вернёт hit
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG  = (...a) => console.log("gm-hub/images |", ...a);
const WARN = (...a) => console.warn("gm-hub/images |", ...a);

// Куда складываем скачанное. Внутри мира → едет вместе с миром.
const STORE_DIR = () => `worlds/${game.world.id}/gm-hub-images`;

// Максимальная ширина скачиваемого файла (px). Токену больше не надо,
// а качать 8000px-панораму ради токена — грех.
const MAX_WIDTH = 512;

// ══════════════════════════════════════════════════════════
//  ПРОВАЙДЕРЫ ПОИСКА
// ══════════════════════════════════════════════════════════

const PROVIDERS = {
  // ── Wikimedia Commons — основной, без ключа, CORS открыт ──
  wikimedia: {
    label: "Wikimedia Commons",
    needsKey: false,
    search: async (query, limit) => {
      const params = new URLSearchParams({
        action: "query",
        format: "json",
        origin: "*",                    // ← без этого CORS зарубит
        generator: "search",
        gsrsearch: `${query} filetype:bitmap`,
        gsrnamespace: "6",              // File:
        gsrlimit: String(limit),
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: "200",              // готовый thumbnail
        iiextmetadatafilter: "LicenseShortName|Artist",
      });
      const url = `https://commons.wikimedia.org/w/api.php?${params}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Wikimedia HTTP ${res.status}`);
      const data = await res.json();
      const pages = data?.query?.pages;
      if (!pages) return [];

      return Object.values(pages)
        .map(p => {
          const ii = p.imageinfo?.[0];
          if (!ii) return null;
          if (!/^image\/(jpeg|png|webp)$/.test(ii.mime ?? "")) return null; // SVG/TIFF мимо
          const meta = ii.extmetadata ?? {};
          // Просим у Wikimedia уменьшенную копию нужной ширины —
          // сервер сам отдаст готовый thumbnail, качать оригинал не нужно.
          const scaled = ii.width > MAX_WIDTH
            ? ii.thumburl?.replace(/\/200px-/, `/${MAX_WIDTH}px-`) ?? ii.url
            : ii.url;
          return {
            title:  (p.title ?? "").replace(/^File:/, ""),
            thumb:  ii.thumburl ?? ii.url,
            url:    scaled,
            width:  Math.min(ii.width, MAX_WIDTH),
            height: ii.height,
            mime:   ii.mime,
            credit: (meta.Artist?.value ?? "").replace(/<[^>]+>/g, "").trim(),
            license: meta.LicenseShortName?.value ?? "",
          };
        })
        .filter(Boolean);
    },
  },

  // ── Openverse — агрегатор CC-контента, ключ не обязателен ──
  //    Полезен, когда в Commons по слову только карты и гербы.
  openverse: {
    label: "Openverse (CC)",
    needsKey: false,
    search: async (query, limit) => {
      const params = new URLSearchParams({
        q: query,
        page_size: String(limit),
        license_type: "all",
      });
      const url = `https://api.openverse.org/v1/images/?${params}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Openverse HTTP ${res.status}`);
      const data = await res.json();
      return (data?.results ?? []).map(r => ({
        title:   r.title ?? r.id,
        thumb:   r.thumbnail ?? r.url,
        url:     r.url,
        width:   r.width ?? MAX_WIDTH,
        height:  r.height ?? MAX_WIDTH,
        mime:    `image/${(r.filetype ?? "jpg").replace("jpg", "jpeg")}`,
        credit:  r.creator ?? "",
        license: (r.license ?? "").toUpperCase(),
      }));
    },
  },
};

// ══════════════════════════════════════════════════════════
//  ВСПОМОГАТЕЛЬНОЕ
// ══════════════════════════════════════════════════════════

function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "image";
}

function extFromMime(mime, fallbackUrl = "") {
  if (/png/.test(mime)) return "png";
  if (/webp/.test(mime)) return "webp";
  if (/jpe?g/.test(mime)) return "jpg";
  const m = fallbackUrl.match(/\.(png|jpe?g|webp)(\?|$)/i);
  return m ? m[1].toLowerCase().replace("jpeg", "jpg") : "jpg";
}

// Рекурсивно создаём папку хранения (foundry.applications.apps.FilePicker.implementation.createDirectory
// ругается, если родителя нет, — поэтому идём по сегментам).
async function ensureDir(path) {
  const parts = path.split("/");
  let cur = "";
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    try { await foundry.applications.apps.FilePicker.implementation.createDirectory("data", cur); }
    catch (e) { /* уже существует — это норма */ }
  }
}

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ ПОДМОДУЛЯ
// ══════════════════════════════════════════════════════════

GMHub.register({
  name: "images",

  gm: {
    // Скачать картинку по URL и положить в ассеты мира.
    // Исполняется на ГМе (нужны права FILES_UPLOAD).
    // → строка-путь или null
    saveToWorld: async (srcUrl, nameHint = "image") => {
      try {
        const dir = STORE_DIR();
        await ensureDir(dir);

        const res = await fetch(srcUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status} при скачивании ${srcUrl}`);
        const blob = await res.blob();

        const ext  = extFromMime(blob.type, srcUrl);
        const name = `${slugify(nameHint)}-${Date.now()}.${ext}`;
        const file = new File([blob], name, { type: blob.type || "image/jpeg" });

        const up = await foundry.applications.apps.FilePicker.implementation.upload("data", dir, file, {}, { notify: false });
        const path = up?.path ?? `${dir}/${name}`;
        LOG(`сохранено → ${path}`);
        return path;
      } catch (e) {
        console.error("gm-hub/images | saveToWorld провалился:", e);
        return null;
      }
    },

    // Удалить ранее сохранённый файл нельзя (Foundry не даёт API
    // удаления файлов) — поэтому просто чистим по расписанию вручную.
    // Метод-заглушка оставлен для симметрии/будущего.
    listStored: async () => {
      try {
        const r = await foundry.applications.apps.FilePicker.implementation.browse("data", STORE_DIR());
        return r.files ?? [];
      } catch { return []; }
    },
  },

  local: {
    // Поиск. Локально: fetch к внешнему API умеет любой клиент.
    // provider: "wikimedia" | "openverse" | "auto"
    search: async (query, { limit = 12, provider = "auto" } = {}) => {
      const q = String(query ?? "").trim();
      if (!q) return [];

      const order = provider === "auto"
        ? ["wikimedia", "openverse"]
        : [provider];

      for (const key of order) {
        const p = PROVIDERS[key];
        if (!p) continue;
        try {
          const hits = await p.search(q, limit);
          if (hits.length) {
            LOG(`«${q}» → ${hits.length} рез. (${p.label})`);
            return hits.map(h => ({ ...h, provider: p.label }));
          }
          LOG(`«${q}» → пусто у ${p.label}, пробуем следующий`);
        } catch (e) {
          WARN(`провайдер ${key} упал:`, e.message);
        }
      }
      return [];
    },

    providers: () => Object.entries(PROVIDERS)
      .map(([k, v]) => ({ key: k, label: v.label })),

    // Диалог-галерея: ищет и даёт выбрать картинку кликом.
    // → выбранный hit или null
    pick: async (initialQuery = "", { limit = 12 } = {}) => {
      const I = GMHub.mod("images");

      const renderGrid = (hits) => {
        if (!hits.length) {
          return `<p style="opacity:.7;text-align:center;padding:12px">
                    Ничего не найдено. Попробуйте другое слово
                    (часто помогает английское: «wolf», «bear»).
                  </p>`;
        }
        return `<div class="ghi-grid" style="
                  display:grid;grid-template-columns:repeat(4,1fr);
                  gap:6px;max-height:340px;overflow-y:auto;padding:4px;">
          ${hits.map((h, i) => `
            <div class="ghi-cell" data-idx="${i}" title="${h.title}\n${h.license}"
                 style="cursor:pointer;border:2px solid transparent;border-radius:4px;
                        background:rgba(0,0,0,.15);padding:2px;">
              <img src="${h.thumb}" style="width:100%;height:80px;object-fit:cover;
                        border-radius:3px;display:block;" />
              <div style="font-size:9px;line-height:1.1;padding:2px;
                          max-height:22px;overflow:hidden;opacity:.75">${h.title}</div>
            </div>`).join("")}
        </div>`;
      };

      let hits = initialQuery ? await I.search(initialQuery, { limit }) : [];
      let chosen = null;

      return await new Promise(resolve => {
        const dlg = new foundry.appv1.api.Dialog({
          title: "Поиск картинки",
          content: `
            <div class="form-group" style="display:flex;gap:4px;">
              <input id="ghi-q" type="text" value="${initialQuery}"
                     placeholder="слово для поиска" style="flex:1">
              <button type="button" id="ghi-go" style="width:auto;flex:0 0 auto;">
                <i class="fas fa-search"></i></button>
            </div>
            <div id="ghi-results">${renderGrid(hits)}</div>
            <p id="ghi-sel" style="font-size:11px;opacity:.8;margin:4px 0 0">
              Ничего не выбрано</p>
          `,
          buttons: {
            ok: {
              icon: '<i class="fas fa-check"></i>',
              label: "Выбрать",
              callback: () => resolve(chosen),
            },
            cancel: {
              icon: '<i class="fas fa-times"></i>',
              label: "Отмена",
              callback: () => resolve(null),
            },
          },
          default: "ok",
          close: () => resolve(chosen),
          render: (html) => {
            const bindCells = () => {
              html.find(".ghi-cell").off("click").on("click", ev => {
                const idx = Number(ev.currentTarget.dataset.idx);
                chosen = hits[idx] ?? null;
                html.find(".ghi-cell").css("border-color", "transparent");
                $(ev.currentTarget).css("border-color", "#8a2be2");
                html.find("#ghi-sel").text(
                  chosen ? `Выбрано: ${chosen.title} — ${chosen.license || "лиц. не указана"}`
                         : "Ничего не выбрано");
              });
            };
            bindCells();

            const doSearch = async () => {
              const q = html.find("#ghi-q").val();
              html.find("#ghi-results").html(
                `<p style="text-align:center;padding:16px;opacity:.7">Ищу…</p>`);
              hits = await I.search(q, { limit });
              chosen = null;
              html.find("#ghi-sel").text("Ничего не выбрано");
              html.find("#ghi-results").html(renderGrid(hits));
              bindCells();
            };

            html.find("#ghi-go").on("click", doSearch);
            html.find("#ghi-q").on("keydown", ev => {
              if (ev.key === "Enter") { ev.preventDefault(); doSearch(); }
            });
          },
        }, { width: 520 });
        dlg.render(true);
      });
    },
  },

  onReady: () => LOG("готов (провайдеры: " +
    Object.values(PROVIDERS).map(p => p.label).join(", ") + ")"),
});
