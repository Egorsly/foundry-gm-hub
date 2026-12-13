// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "hiddenFrom"  v1.0.0
//
//  Персональная невидимость токена: существо пропадает с экрана
//  только у владельцев конкретных целей, остальные видят его
//  как обычно. ГМ видит полупрозрачным.
//
//  Данные — флаг на токене существа:
//    flags["gm-hub"].hiddenFrom = {
//      [targetTokenId]: { actorId, name, at, by }
//    }
//  Флаг пишет макрос (через tokens.updateToken), а этот подмодуль
//  на КАЖДОМ клиенте решает, рисовать токен или нет. Поэтому хуки
//  живут здесь, а не в макросе.
//
//  Как прячем: подменяем геттер Token#isVisible. Это корень —
//  от него зависят видимость меша, полоски, имя, ховер и таргет
//  (PIXI не хит-тестит невидимые объекты). Плюс чистим строку
//  в трекере боя.
//
//  Использование (локально, без сокета):
//    const HF = game.modules.get("gm-hub").api.lib("hiddenFrom");
//    HF.isHiddenFor(tokenDoc, user?)  // → boolean
//    HF.list(tokenDoc)                // → [{ tokenId, actorId, name }]
//
//  Подключение: добавить "scripts/submodules/hidden-from.js"
//  в esmodules module.json (после core.js).
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/hiddenFrom |", ...a);
const ERR = (...a) => console.error("gm-hub/hiddenFrom |", ...a);

const SCOPE = "gm-hub";
const KEY   = "hiddenFrom";

const CFG = {
  GM_ALPHA: 0.55,   // прозрачность спрятанного существа на экране ГМа
};

// ══ Логика ═════════════════════════════════════════════════

function entriesOf(doc) {
  const map = doc?.flags?.[SCOPE]?.[KEY];
  if (!map || typeof map !== "object") return null;
  return Object.keys(map).length ? map : null;
}

// Спрятан ли токен от пользователя: пользователь — владелец
// хотя бы одной цели из списка и НЕ владелец самого существа.
function isHiddenFor(doc, user = game.user) {
  try {
    if (!doc || !user || user.isGM) return false;
    const map = entriesOf(doc);
    if (!map) return false;
    if (doc.actor?.testUserPermission(user, "OWNER")) return false;

    for (const [tokenId, e] of Object.entries(map)) {
      if (!e) continue;
      // Токен цели на сцене (работает и для несвязанных) →
      // иначе мировой актор (цель ушла со сцены).
      const actor = doc.parent?.tokens?.get(tokenId)?.actor
                 ?? (e.actorId ? game.actors.get(e.actorId) : null);
      if (actor?.testUserPermission(user, "OWNER")) return true;
    }
    return false;
  } catch (e) {
    ERR("isHiddenFor:", e);
    return false;
  }
}

function list(doc) {
  const map = entriesOf(doc);
  if (!map) return [];
  return Object.entries(map).map(([tokenId, e]) => ({
    tokenId, actorId: e?.actorId ?? null, name: e?.name ?? "?",
  }));
}

// ══ Патч Token#isVisible ═══════════════════════════════════
// На setup: к этому моменту модули уже подменили objectClass на init.

Hooks.once("setup", () => {
  try {
    const cls = CONFIG.Token.objectClass;
    let proto = cls.prototype, desc = null;
    while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, "isVisible"))) {
      proto = Object.getPrototypeOf(proto);
    }
    if (!desc?.get) return ERR("не найден геттер Token#isVisible — патч не установлен");

    const original = desc.get;
    Object.defineProperty(cls.prototype, "isVisible", {
      configurable: true,
      get() {
        if (isHiddenFor(this.document)) return false;
        return original.call(this);
      },
    });
    LOG("патч isVisible установлен на", cls.name);
  } catch (e) {
    ERR("патч isVisible:", e);
  }
});

// ══ Хуки ═══════════════════════════════════════════════════

// Флаг изменился → перерисовать видимость у всех клиентов.
Hooks.on("updateToken", (doc, changes) => {
  if (!changes?.flags?.[SCOPE]) return;
  const tok = doc.object;
  if (tok) {
    tok.renderFlags.set({ refreshVisibility: true, refreshState: true });

    // Игроку нельзя держать таргет/контроль на том, чего он не видит.
    if (isHiddenFor(doc)) {
      if (game.user.targets.has(tok)) tok.setTarget(false, { releaseOthers: false, groupSelection: true });
      if (tok.controlled) tok.release();
    }
  }
  if (doc.inCombat) ui.combat?.render();
});

// Страховка поверх патча (если другой модуль переопределил isVisible
// после setup) + пометка для ГМа.
Hooks.on("refreshToken", (tok) => {
  if (game.user.isGM) {
    if (tok.mesh && entriesOf(tok.document)) {
      tok.mesh.alpha = Math.min(tok.mesh.alpha, CFG.GM_ALPHA);
    }
    return;
  }
  if (tok.visible && isHiddenFor(tok.document)) {
    tok.visible = false;
    if (tok.mesh) tok.mesh.visible = false;
  }
});

// Трекер боя: убрать строку существа у того, от кого оно спрятано.
Hooks.on("renderCombatTracker", (app, html) => {
  if (game.user.isGM) return;
  const root = html?.[0] ?? html;
  const combat = app.viewed;
  if (!combat || !root?.querySelectorAll) return;
  root.querySelectorAll("li.combatant[data-combatant-id]").forEach(li => {
    const c = combat.combatants.get(li.dataset.combatantId);
    if (c?.token && isHiddenFor(c.token)) li.remove();
  });
});

// ══ Регистрация ════════════════════════════════════════════

GMHub.register({
  name: "hiddenFrom",
  local: {
    version: () => "1.0.0",
    isHiddenFor: (doc, user) => isHiddenFor(doc, user),
    list: (doc) => list(doc),
  },
  onReady: () => LOG("готов."),
});
