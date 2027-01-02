// ══════════════════════════════════════════════════════════
//  GM Hub — ЯДРО  v3.2.22
//  Foundry VTT v14
//
//  Единая точка входа для всех подмодулей + единое меню настроек.
//
//  КАК УСТРОЕНО:
//  • Ядро создаёт ОДИН socketlib-сокет на весь модуль.
//  • Подмодуль регистрирует себя: GMHub.register(def) — где def
//    описывает имя, GM-обработчики (gm) и локальный API (local).
//  • Любой вызов идёт через ядро:
//        const hub = game.modules.get("gm-hub").api;
//        await hub.invoke("lights.create", config);
//    Ядро само решает: если вызывающий — GM, обработчик выполняется
//    напрямую; если игрок — вызов уходит на активного GM через
//    executeAsGM. Макросу об этом думать не нужно.
//  • Подмодули автономны: ошибка в одном не мешает остальным.
//
//  НАСТРОЙКИ (v2):
//  В панели модулей Foundry у хаба ОДНА кнопка — «Открыть настройки
//  GM Hub». Она открывает общее окно со списком подмодулей, у каждого
//  свои кнопки-экраны. Подмодуль объявляет экраны так:
//
//      GMHub.registerConfig({
//        submodule: "wildshape",
//        label: "Дикая форма",
//        icon: "fas fa-paw",
//        screens: [
//          { key: "libraries", label: "Библиотеки форм", open: () => myDialog() },
//          { key: "rules", label: "Правила", fields: [ … ] },   // авто-форма
//        ],
//      });
//
//  Экран либо свой FormApplication (app), либо декларативный список
//  полей (fields) — форму по ним ядро рисует само:
//      { setting: "wildshape.autoRevert", type: "boolean",
//        label: "…", hint: "…", choices: {…} /* для select */ }
//
//  Окно настроек можно открыть тремя путями — если один не виден на
//  конкретной сборке, работают другие:
//    1) кнопка в панели «Настройки модулей»;
//    2) кнопка «GM Hub» на вкладке «Настройки» в сайдбаре;
//    3) game.modules.get("gm-hub").api.settings()   — из консоли/макроса.
//
//  ⚠ ВЕРСИЯ В module.json — ЭТО КЕШ-БАСТЕР.
//  Foundry подставляет её к адресам скриптов модуля. Не поднял версию —
//  браузер отдаст закешированные .js, и на сервере будет новый код, а в
//  игре старый. ПРАВИЛО: любая правка скриптов → новая version в
//  module.json (держим её равной версии ядра). Ядро при загрузке само
//  сравнивает обе версии и ругается, если они разошлись.
//
//  КАК ДОБАВИТЬ НОВЫЙ ПОДМОДУЛЬ:
//  1) scripts/submodules/имя.js → GMHub.register({...})
//  2) путь в "esmodules" в module.json
//  3) перезагрузить мир.
// ══════════════════════════════════════════════════════════

const MODULE_ID = "gm-hub";
const VERSION   = "3.2.22";
const LOG = (...a) => console.log(`${MODULE_ID} |`, ...a);
const ERR = (...a) => console.error(`${MODULE_ID} |`, ...a);

// ─── Глобальное состояние ядра ────────────────────────────
const Core = {
  socket: null,                 // socketlib socket
  submodules: new Map(),        // name -> def
  configs: new Map(),           // name -> config def (экраны настроек)
  pendingRegistrations: [],     // def-ы, пришедшие до готовности сокета
  ready: false,
};

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ ПОДМОДУЛЯ
//
//  def = {
//    name: "lights",
//    gm:    { create: async (cfg) => {...} },   // исполняется НА GM
//    local: { findByTag: (tag) => {...} },      // локально у вызывающего
//    onReady: () => {...}                       // опционально
//  }
// ══════════════════════════════════════════════════════════
function registerSubmodule(def) {
  try {
    if (!def?.name) return ERR("register: у подмодуля нет имени", def);
    if (Core.submodules.has(def.name))
      return ERR(`register: подмодуль "${def.name}" уже зарегистрирован`);

    Core.submodules.set(def.name, def);

    if (Core.socket && def.gm) {
      for (const [method, fn] of Object.entries(def.gm)) {
        Core.socket.register(`${def.name}.${method}`, wrapGMHandler(def.name, method, fn));
      }
      LOG(`подмодуль "${def.name}" зарегистрирован (GM-методы: ${Object.keys(def.gm).join(", ") || "—"}).`);
    } else if (def.gm) {
      Core.pendingRegistrations.push(def);
      LOG(`подмодуль "${def.name}" в очереди (ждём socketlib).`);
    } else {
      LOG(`подмодуль "${def.name}" зарегистрирован (только локальные методы).`);
    }
  } catch (e) {
    ERR(`ошибка регистрации подмодуля "${def?.name}":`, e);
  }
}

function wrapGMHandler(name, method, fn) {
  return async (...args) => {
    try { return await fn(...args); }
    catch (e) { ERR(`GM-обработчик ${name}.${method} упал:`, e); return null; }
  };
}

// ══════════════════════════════════════════════════════════
//  ВЫЗОВ: hub.invoke("подмодуль.метод", ...args)
// ══════════════════════════════════════════════════════════
async function invoke(path, ...args) {
  const [name, method] = String(path).split(".");
  const def = Core.submodules.get(name);
  if (!def) {
    notify("error", `GM Hub: подмодуль "${name}" не найден.`);
    return null;
  }

  if (def.local?.[method]) {
    try { return await def.local[method](...args); }
    catch (e) { ERR(`local ${path} упал:`, e); return null; }
  }

  if (def.gm?.[method]) {
    if (game.user.isGM) return wrapGMHandler(name, method, def.gm[method])(...args);
    if (!game.users.activeGM) {
      notify("error", "GM Hub: нет активного ГМ онлайн — запрос выполнить некому.");
      return null;
    }
    if (!Core.socket) { notify("error", "GM Hub: socketlib не готов."); return null; }
    try { return await Core.socket.executeAsGM(`${name}.${method}`, ...args); }
    catch (e) { ERR(`executeAsGM ${path} упал:`, e); return null; }
  }

  notify("error", `GM Hub: метод "${path}" не найден.`);
  return null;
}

// Сырой локальный API подмодуля — БЕЗ обёртки invoke(): синхронные функции
// остаются синхронными. Для библиотек вроде "kit":
//   const K = hub.lib("kit");  if (K.pickFile([...])) …
// gm-методов здесь нет — только def.local.
function lib(name) {
  return Core.submodules.get(name)?.local ?? null;
}

// Прямой доступ к API подмодуля: hub.mod("lights").create(...)
// ⚠ Каждый метод прокси асинхронный (идёт через invoke), даже local.
function mod(name) {
  const def = Core.submodules.get(name);
  if (!def) return null;
  const proxy = {};
  for (const m of Object.keys(def.gm ?? {}))    proxy[m] = (...a) => invoke(`${name}.${m}`, ...a);
  for (const m of Object.keys(def.local ?? {})) proxy[m] = (...a) => invoke(`${name}.${m}`, ...a);
  return proxy;
}

// ══════════════════════════════════════════════════════════
//  УВЕДОМЛЕНИЯ — общая настройка всего модуля
//
//  Подмодули и макросы не зовут ui.notifications напрямую, а идут
//  через GMHub.notify(): одним переключателем убираются всплывашки
//  со всего хаба. В консоль сообщение пишется ВСЕГДА.
// ══════════════════════════════════════════════════════════
const NOTIFY_KEY = "notifications";

function notifyLevel() {
  try { return game.settings.get(MODULE_ID, NOTIFY_KEY) ?? "all"; }
  catch { return "all"; }
}

function notify(type, message, opts = {}) {
  const t = ["info", "warn", "error"].includes(type) ? type : "info";
  const level = notifyLevel();
  const hidden = (level === "off") || (level === "errors" && t === "info");

  if (t === "error") ERR(message);
  else if (t === "warn") console.warn(`${MODULE_ID} |`, message);
  else LOG(message);

  if (hidden) return null;
  return ui.notifications?.[t]?.(message, opts) ?? null;
}

// ══════════════════════════════════════════════════════════
//  РЕЕСТР ЭКРАНОВ НАСТРОЕК
// ══════════════════════════════════════════════════════════
function registerConfig(def) {
  try {
    if (!def?.submodule) return ERR("registerConfig: не указан submodule", def);
    Core.configs.set(def.submodule, {
      submodule: def.submodule,
      label: def.label ?? def.submodule,
      icon: def.icon ?? "fas fa-cube",
      hint: def.hint ?? "",
      order: Number(def.order ?? 100),
      screens: (def.screens ?? []).map((s, i) => ({
        key: s.key ?? `screen${i}`,
        label: s.label ?? `Экран ${i + 1}`,
        icon: s.icon ?? "fas fa-sliders-h",
        hint: s.hint ?? "",
        app: s.app ?? null,
        open: s.open ?? null,          // своя функция открытия (например Dialog)
        fields: s.fields ?? null,
        enabled: s.enabled ?? (() => true),
        badge: s.badge ?? null,          // () => "строка справа на кнопке"
      })),
    });
    LOG(`настройки подмодуля "${def.submodule}": ${def.screens?.length ?? 0} экран(ов).`);
  } catch (e) { ERR("registerConfig:", e); }
}

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Корень окна строим нативным парсером браузера, а не jQuery: так
// разметка не зависит от особенностей parseHTML, а this.form всегда
// настоящий <form>. Высоту окнам не задаём в процентах — контейнер
// Foundry не имеет определённой высоты, и flex-дети схлопываются в ноль.
function buildForm(innerHTML) {
  const form = document.createElement("form");
  form.setAttribute("autocomplete", "off");
  form.innerHTML = innerHTML;
  return form;
}

const safe = (fn, fallback = null) => {
  try { return fn(); } catch (e) { ERR(e); return fallback; }
};

// ══════════════════════════════════════════════════════════
//  ОКНО 1 — общее меню настроек хаба
// ══════════════════════════════════════════════════════════
class GMHubSettingsApp extends foundry.appv1.api.FormApplication {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "gm-hub-settings",
      title: `GM Hub — настройки (ядро v${VERSION})`,
      width: 620,
      height: "auto",
      classes: ["gm-hub", "gm-hub-settings"],
      closeOnSubmit: true,
      submitOnChange: false,
    });
  }

  // рисуем разметку сами — файл шаблона не нужен
  async _renderInner() {
    this.form = buildForm(this.buildHTML());
    return $(this.form);
  }

  buildHTML() {
    const configs = [...Core.configs.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, "ru"));

    const blocks = configs.map(cfg => {
      const buttons = cfg.screens.map(s => {
        const on = safe(() => !!s.enabled(), true);
        const badge = safe(() => s.badge?.() ?? "", "");
        return `
          <button type="button" class="gmhub-screen" data-sub="${esc(cfg.submodule)}" data-key="${esc(s.key)}"
                  ${on ? "" : "disabled"} title="${esc(s.hint)}"
                  style="display:flex;align-items:center;gap:8px;width:100%;margin:0 0 4px;text-align:left">
            <i class="${esc(s.icon)}" style="width:16px;text-align:center"></i>
            <span style="flex:1">${esc(s.label)}</span>
            ${badge ? `<span style="font-size:11px;opacity:.7">${esc(badge)}</span>` : ""}
          </button>`;
      }).join("");

      return `
        <fieldset style="border:1px solid var(--color-border-light-tertiary,#7a7971);border-radius:4px;
                         padding:8px 10px;margin:0 0 10px">
          <legend style="padding:0 6px;font-weight:700">
            <i class="${esc(cfg.icon)}"></i> ${esc(cfg.label)}
          </legend>
          ${cfg.hint ? `<p class="notes" style="margin:0 0 6px">${esc(cfg.hint)}</p>` : ""}
          ${buttons || `<p class="notes">Экранов настроек нет.</p>`}
        </fieldset>`;
    }).join("");

    const noConfigs = [...Core.submodules.keys()].filter(n => !Core.configs.has(n));

    return `
        <p class="notes" style="margin:0 0 8px">
          Ядро v${VERSION} · подмодулей загружено: <b>${Core.submodules.size}</b>.
          Настройки хранятся в текущем мире (<code>scope: "world"</code>).
        </p>

        ${blocks || `<p class="notes">Ни один подмодуль не объявил настроек.</p>`}

        <fieldset style="border:1px solid var(--color-border-light-tertiary,#7a7971);border-radius:4px;
                         padding:8px 10px;margin:0 0 10px">
          <legend style="padding:0 6px;font-weight:700"><i class="fas fa-bell"></i> Общее</legend>
          <div class="form-group">
            <label>Всплывающие уведомления</label>
            <div class="form-fields">
              <select name="notifications">
                ${Object.entries(NOTIFY_CHOICES).map(([v, l]) =>
                  `<option value="${v}" ${notifyLevel() === v ? "selected" : ""}>${esc(l)}</option>`).join("")}
              </select>
            </div>
            <p class="notes">Сообщения всех подмодулей и макросов хаба. Скрытые всё равно пишутся в консоль (F12).</p>
          </div>
        </fieldset>

        ${noConfigs.length ? `<p class="notes">Без экранов настроек: ${esc(noConfigs.join(", "))}.</p>` : ""}

        <footer class="sheet-footer flexrow" style="margin-top:6px">
          <button type="submit"><i class="fas fa-save"></i> Сохранить и закрыть</button>
        </footer>`;
  }

  activateListeners(html) {
    super.activateListeners(html);
    const root = html?.[0] ?? html;
    if (!root?.querySelectorAll) return;

    for (const btn of root.querySelectorAll("button.gmhub-screen")) {
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        const { sub, key } = ev.currentTarget.dataset;
        openScreen(sub, key);
      });
    }
  }

  async _updateObject(event, formData) {
    const v = formData?.notifications ?? this.form?.querySelector("select[name='notifications']")?.value;
    if (v && v !== notifyLevel()) await game.settings.set(MODULE_ID, NOTIFY_KEY, v);
  }
}

const NOTIFY_CHOICES = {
  all:    "Все — успех, предупреждения и ошибки",
  errors: "Только предупреждения и ошибки",
  off:    "Выключить полностью",
};

// ══════════════════════════════════════════════════════════
//  ОКНО 2 — авто-форма по описанию полей (screen.fields)
// ══════════════════════════════════════════════════════════
class GMHubFieldsApp extends foundry.appv1.api.FormApplication {
  constructor(screen, parentLabel, options = {}) {
    super({}, options);
    this.screen = screen;
    this.parentLabel = parentLabel;
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "gm-hub-fields",
      width: 620,
      height: "auto",
      classes: ["gm-hub", "gm-hub-fields"],
      closeOnSubmit: true,
      submitOnChange: false,
    });
  }

  get title() { return `${this.parentLabel} — ${this.screen.label}`; }

  value(f) {
    try { return game.settings.get(MODULE_ID, f.setting); }
    catch { return f.default ?? ""; }
  }

  async _renderInner() {
    const rows = (this.screen.fields ?? []).map((f, i) => {
      const v = this.value(f);
      const id = `gmhub-f${i}`;
      let input;
      if (f.type === "boolean") {
        input = `<input type="checkbox" id="${id}" data-i="${i}" ${v ? "checked" : ""}>`;
      } else if (f.type === "select") {
        input = `<select id="${id}" data-i="${i}">${
          Object.entries(f.choices ?? {}).map(([val, lab]) =>
            `<option value="${esc(val)}" ${String(v) === val ? "selected" : ""}>${esc(lab)}</option>`).join("")
        }</select>`;
      } else if (f.type === "number") {
        input = `<input type="number" id="${id}" data-i="${i}" value="${esc(v)}"
                   ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""}
                   ${f.step !== undefined ? `step="${f.step}"` : ""}>`;
      } else {
        input = `<input type="text" id="${id}" data-i="${i}" value="${esc(v)}">`;
      }
      return `
        <div class="form-group">
          <label for="${id}">${esc(f.label ?? f.setting)}</label>
          <div class="form-fields">${input}</div>
          ${f.hint ? `<p class="notes">${esc(f.hint)}</p>` : ""}
        </div>`;
    }).join("");

    this.form = buildForm(`
      ${this.screen.hint ? `<p class="notes" style="margin:0 0 8px">${esc(this.screen.hint)}</p>` : ""}
      ${rows || `<p class="notes">Полей нет.</p>`}
      <footer class="sheet-footer flexrow" style="margin-top:8px">
        <button type="submit"><i class="fas fa-save"></i> Сохранить</button>
      </footer>`);
    return $(this.form);
  }

  async _updateObject() {
    const fields = this.screen.fields ?? [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const el = this.form?.querySelector(`[data-i="${i}"]`);
      if (!el) continue;
      let v = f.type === "boolean" ? !!el.checked
            : f.type === "number"  ? Number(el.value)
            : el.value;
      if (f.type === "number" && !Number.isFinite(v)) v = f.default ?? 0;
      try {
        if (String(this.value(f)) !== String(v)) await game.settings.set(MODULE_ID, f.setting, v);
      } catch (e) { ERR(`не смог сохранить ${f.setting}:`, e); }
    }
    notify("info", `GM Hub: «${this.screen.label}» сохранено.`);
  }
}

// ══════════════════════════════════════════════════════════
//  ОТКРЫТИЕ ОКОН
// ══════════════════════════════════════════════════════════
function openSettings() {
  if (!game.user.isGM) { notify("warn", "GM Hub: настройки доступны только ГМу."); return null; }
  const app = new GMHubSettingsApp();
  app.render(true);
  return app;
}

function openScreen(submodule, key) {
  const cfg = Core.configs.get(submodule);
  const screen = cfg?.screens.find(s => s.key === key);
  if (!screen) { notify("error", `GM Hub: экран "${submodule}.${key}" не найден.`); return null; }
  try {
    // 1) своя функция открытия — самый гибкий путь (Dialog, кастомное окно);
    // 2) свой класс FormApplication; 3) авто-форма ядра по описанию полей.
    if (screen.open) return screen.open();
    const app = screen.app ? new screen.app() : new GMHubFieldsApp(screen, cfg.label);
    app.render(true);
    return app;
  } catch (e) {
    ERR(`не смог открыть экран ${submodule}.${key}:`, e);
    notify("error", `GM Hub: окно «${screen.label}» не открылось, см. F12.`);
    return null;
  }
}

// ══════════════════════════════════════════════════════════
//  ИНИЦИАЛИЗАЦИЯ
// ══════════════════════════════════════════════════════════
function setupSocket() {
  if (Core.socket) return;
  if (typeof socketlib === "undefined") return;

  Core.socket = socketlib.registerModule(MODULE_ID);
  LOG("socketlib-сокет создан.");

  const pending = Core.pendingRegistrations.splice(0);
  for (const def of pending) {
    Core.submodules.delete(def.name);
    registerSubmodule(def);
  }
}

Hooks.once("socketlib.ready", setupSocket);
Hooks.once("init", setupSocket);

Hooks.once("init", () => {
  // API доступен уже на init: модуль, чей ready отработает раньше хаба,
  // не должен получить undefined.
  const m = game.modules.get(MODULE_ID);
  if (m) m.api = window.GMHub;

  // Единственная настройка ядра, видимая в панели напрямую.
  try {
    game.settings.register(MODULE_ID, NOTIFY_KEY, {
      scope: "world", config: false, type: String, default: "all", choices: NOTIFY_CHOICES,
    });
  } catch (e) { ERR("регистрация настройки уведомлений:", e); }

  // Единственная кнопка в панели «Настройки модулей».
  try {
    game.settings.registerMenu(MODULE_ID, "settingsMenu", {
      name: `GM Hub — настройки (v${VERSION})`,
      label: "Открыть настройки GM Hub",
      hint: "Общее окно: подмодули, их экраны настроек и уведомления.",
      icon: "fas fa-toolbox",
      type: GMHubSettingsApp,
      restricted: true,
    });
  } catch (e) { ERR("registerMenu не отработал:", e); }
});

// Дубль-путь: кнопка на вкладке «Настройки» в сайдбаре. Не зависит от
// того, как отрисовалась панель настроек модулей.
Hooks.on("renderSettings", (app, html) => {
  try {
    if (!game.user.isGM) return;
    const root = html?.[0] ?? html;
    if (!root?.querySelector) return;
    if (root.querySelector(".gmhub-sidebar-button")) return;

    const btn = document.createElement("button");
    btn.className = "gmhub-sidebar-button";
    btn.type = "button";
    btn.innerHTML = `<i class="fas fa-toolbox"></i> GM Hub (v${VERSION})`;
    btn.addEventListener("click", () => openSettings());

    const host = root.querySelector("#settings-game")
              ?? root.querySelector("#settings-documentation")
              ?? root.querySelector("section, div");
    host?.appendChild(btn);
  } catch (e) { ERR("кнопка в сайдбаре:", e); }
});

Hooks.once("ready", () => {
  setupSocket();
  Core.ready = true;

  for (const def of Core.submodules.values()) {
    try { def.onReady?.(); }
    catch (e) { ERR(`onReady подмодуля "${def.name}" упал:`, e); }
  }

  const m = game.modules.get(MODULE_ID);
  if (m) m.api = window.GMHub;

  // Foundry подставляет к скриптам модуля версию из module.json. Пока она
  // не меняется, браузер отдаёт закешированные .js — на диске новый код,
  // в игре старый. Ловим расхождение и говорим об этом прямо.
  // Всплывашку НЕ показываем: версия манифеста поднимается при правке любого
  // подмодуля, и забытый VERSION ядра превращал это в ложную тревогу на
  // каждой загрузке. Строка в консоли — для отладки кеша.
  const manifest = game.modules.get(MODULE_ID)?.version ?? null;
  if (manifest && manifest !== VERSION) {
    console.warn(`${MODULE_ID} | скрипт ядра v${VERSION}, module.json v${manifest}. ` +
      "Если правки не видны в игре — поднимите version в module.json и Ctrl+Shift+R.");
  }

  LOG(`готов, ядро v${VERSION} (module.json v${manifest ?? "?"}). ` +
      `Подмодули: [${[...Core.submodules.keys()].join(", ")}]. ` +
      `Экранов настроек: ${[...Core.configs.values()].reduce((n, c) => n + c.screens.length, 0)}. ` +
      `API: game.modules.get("${MODULE_ID}").api`);

  // ГМу — видимое подтверждение, какая версия реально загрузилась.
  if (game.user.isGM) {
    notify("info", `GM Hub v${VERSION} готов · подмодулей ${Core.submodules.size}. ` +
                   `Настройки: кнопка «GM Hub» на вкладке «Настройки».`);
  }
});

// ─── Глобальный объект ────────────────────────────────────
window.GMHub = {
  MODULE_ID,
  VERSION,
  register: registerSubmodule,
  registerConfig,
  invoke,
  mod,
  lib,
  list: () => [...Core.submodules.keys()],
  configs: () => [...Core.configs.values()].map(c => ({
    submodule: c.submodule, label: c.label, screens: c.screens.map(s => s.key),
  })),
  settings: openSettings,
  openScreen,
  getSocket: () => Core.socket,
  get ready() { return Core.ready; },

  notify,
  info:  (m, o) => notify("info", m, o),
  warn:  (m, o) => notify("warn", m, o),
  error: (m, o) => notify("error", m, o),
  get notifications() { return notifyLevel(); },

  // для подмодулей, которым нужна авто-форма из своего кода
  FieldsApp: GMHubFieldsApp,
};

export default window.GMHub;

/* ─────────────────────────────────────────────────────────
   ШАБЛОН НОВОГО ПОДМОДУЛЯ (scripts/submodules/example.js):

   import GMHub from "../core.js";

   Hooks.once("init", () => {
     game.settings.register("gm-hub", "example.flag", {
       scope: "world", config: false, type: Boolean, default: true,
     });
   });

   GMHub.register({
     name: "example",
     gm:    { doSomething: async (payload) => "ok" },
     local: { checkSomething: (x) => !!x },
     onReady: () => console.log("example | готов"),
   });

   GMHub.registerConfig({
     submodule: "example",
     label: "Пример",
     icon: "fas fa-flask",
     screens: [
       { key: "main", label: "Основное", fields: [
         { setting: "example.flag", type: "boolean", label: "Флажок", hint: "…" },
       ]},
     ],
   });
───────────────────────────────────────────────────────── */
