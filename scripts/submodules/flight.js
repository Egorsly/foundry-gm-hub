// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "flight"  v1.2.2
//
//  Полёт токена (крылья / левитация): токен поднимается над землёй,
//  увеличивается, покачивается; под ним остаётся тень.
//
//  ПОЧЕМУ ЗДЕСЬ, А НЕ В МАКРОСЕ:
//  Подъём — это смещение token.mesh каждый кадр. Это чисто локальная
//  отрисовка: Foundry её никому не рассылает. Когда тикер жил в макросе,
//  полёт видел только нажавший. Теперь макрос пишет ФЛАГ на токен, а
//  этот подмодуль на КАЖДОМ клиенте (ГМ, игроки, после перезагрузки)
//  по флагу сам анимирует свой mesh.
//
//  Данные — флаг на токене:
//    flags["gm-hub"].flight = { active, by, at, cfg: {...} }
//
//  Эффекты Sequencer (тень, крылья) создаёт вызывающий клиент — они
//  и так рассылаются всем. Каждый клиент находит их у себя по имени
//  и двигает их контейнеры тем же кадром, что и mesh.
//
//  Использование:
//    const F = game.modules.get("gm-hub").api.lib("flight");
//    await F.toggle(token, { showWings: true, wing: "angel" });
//    await F.takeoff(token, cfg) / F.land(token)
//    F.isFlying(token)  // → boolean
//
//  v1.2.0 — ПРЫЖОК (виден всем, тот же принцип):
//    await F.jump(token, { x, y, dist, options, ...cfg })
//  Токен перемещается в (x, y) (левый верхний угол) обычным обновлением,
//  в том же обновлении — флаг flags["gm-hub"].jump = { at, ms, lift, scale, … }.
//  Каждый клиент по этому флагу ведёт mesh по дуге sin(π·t): вверх и
//  крупнее к середине, вниз к концу. Тень — эффект Sequencer (копия
//  спрайта), её сжимает и бледнит тот же тикер. options уходят в
//  update() (animation.duration ставится по длине прыжка) — так вызывающий
//  модуль может передать свои метки (bg3-hud считает перемещение).
//  Летящему токену дуга не рисуется — он и так в воздухе.
//
//  v1.1.0:
//  • аура (persist, летит вместе с токеном) и вспышка на взлёте —
//    cfg.aura / cfg.burst: список путей Sequencer, берётся первый
//    существующий;
//  • посадка по эффекту: ActiveEffect с flags["gm-hub"].flightLand = true
//    при удалении (истёк, снят вручную, DAE) сажает летящие токены
//    своего актора. Работает на клиенте активного ГМа.
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/flight |", ...a);
const ERR = (...a) => console.error("gm-hub/flight |", ...a);

const SCOPE = "gm-hub";
const KEY   = "flight";
const VER   = "1.2.2";

// Значения по умолчанию. Макрос может переопределить любое.
const DEFAULTS = {
  // крылья
  showWings: false,
  wing: "angel",           // bird, angel, devil
  version: "01",           // у bird есть 01 и 02
  hue: 0,
  wingSize: 1,
  speedMulti: 1,
  // полёт
  liftHeight: 0.7,         // клетки
  liftScale: 1.15,
  liftDuration: 1000,
  landDuration: 800,
  liftEase: "easeOutBack",
  hoverAmplitude: 0.08,    // клетки
  hoverDuration: 3000,
  // тень
  showShadow: true,
  shadowOpacity: 0.35,
  shadowOpacityLift: 0.18,
  shadowScale: 0.75,
  shadowPulse: 0.06,
  shadowBlur: 8,
  shadowBlurQuality: 2,
  // аура вокруг летящего (летит вместе с ним). null = нет
  aura: null,              // ["путь1", "путь2", …] — первый существующий
  auraScale: 1.6,
  auraOpacity: 0.8,
  auraAbove: false,        // true — поверх токена, false — под ним
  // вспышка в момент взлёта. null = нет
  burst: null,
  burstScale: 1.5,
  // технические
  fadeMs: 300,
};

// Прыжок: дуга и тень. Макрос/модуль может переопределить любое.
const JUMP_DEFAULTS = {
  liftBase: 0.35,          // высота дуги при прыжке на 5 фт, клетки
  liftPer5ft: 0.1,         // + за каждые следующие 5 фт
  liftMax: 1.2,
  scaleBase: 1.12,         // увеличение на пике
  scalePer5ft: 0.025,
  scaleMax: 1.3,
  msPerFt: 40,             // длительность прыжка
  minMs: 550,
  maxMs: 1600,
  showShadow: true,
  shadowOpacity: 0.38,     // на земле
  shadowOpacityPeak: 0.16, // на пике
  shadowScalePeak: 0.7,    // размер на пике (доля от размера на земле)
  shadowBlur: 8,
  shadowBlurQuality: 2,
  fadeMs: 150,
  burst: null,             // пыль на толчке: список путей Sequencer, первый существующий
  landing: null,           // пыль на приземлении
  burstScale: 1.3,
};
const JKEY = "jump";

const GUARD_MS = 400;          // защита от двойного клика
const FX_LOOKUP_MS = 200;      // как часто искать ещё не пришедшие эффекты

// ══ Имена эффектов (по id токена — у двух гоблинов одинаковые имена) ══
const fxName = (tokenId, part) => `WingsFlight:${tokenId}:${part}`;
const legacyFxName = (doc) => `WingsFlight ${doc.name}`;   // имя из макроса v3

// ══ Плавность ═════════════════════════════════════════════
const EASE = {
  linear: t => t,
  easeInQuad: t => t * t,
  easeOutQuad: t => t * (2 - t),
  easeOutCubic: t => 1 - Math.pow(1 - t, 3),
  easeOutBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
};
const ease = (name, t) => (EASE[name] ?? EASE.easeOutCubic)(Math.max(0, Math.min(1, t)));

const alive = (fx) => !!(fx && fx.spriteContainer && !fx.spriteContainer.destroyed);

function readFlag(doc) {
  const f = doc?.flags?.[SCOPE]?.[KEY];
  return f && typeof f === "object" ? f : null;
}
const cfgOf = (flag) => ({ ...DEFAULTS, ...(flag?.cfg ?? {}) });

// ══════════════════════════════════════════════════════════
//  ЛОКАЛЬНАЯ АНИМАЦИЯ (выполняется на каждом клиенте)
// ══════════════════════════════════════════════════════════
const FLIGHT = new Map();      // tokenId -> state
let tickerFn = null;

function ensureTicker() {
  if (tickerFn || !canvas?.app?.ticker) return;
  tickerFn = () => { if (FLIGHT.size) tick(); if (JUMPS.size) tickJumps(); };
  // UTILITY (-50) ниже LOW (-25) у анимации перемещения Foundry —
  // наш кадр применяется последним, его никто не перезаписывает.
  canvas.app.ticker.add(tickerFn, null, PIXI.UPDATE_PRIORITY.UTILITY);
}

// Синхронизация "родных" значений без накопления смещения: если в mesh
// не то, что мы записали в прошлый кадр — значит Foundry пересчитал его
// (движение, смена размера, перерисовка), запоминаем новое как базу.
function applyMesh(st) {
  const tok = canvas.tokens?.get(st.id);
  const m = tok?.mesh;
  if (!m || m.destroyed) return false;

  if (Math.abs(m.position.y - st.lastY) > 0.01) st.naturalY = m.position.y;
  if (Math.abs(m.scale.x - st.lastSX) > 1e-4 || Math.abs(m.scale.y - st.lastSY) > 1e-4) {
    st.natSX = m.scale.x; st.natSY = m.scale.y;
  }

  m.position.y = st.naturalY - st.lift;
  m.scale.set(st.natSX * st.scale, st.natSY * st.scale);
  st.lastY = m.position.y; st.lastSX = m.scale.x; st.lastSY = m.scale.y;
  return true;
}

function restoreMesh(st) {
  try {
    const tok = canvas.tokens?.get(st.id);
    const m = tok?.mesh;
    if (m && !m.destroyed) {
      if (Number.isFinite(st.naturalY)) m.position.y = st.naturalY;
      if (Number.isFinite(st.natSX)) m.scale.set(st.natSX, st.natSY);
    }
    tok?.renderFlags?.set({ refreshPosition: true, refreshSize: true, refreshMesh: true });
  } catch (e) { ERR("restoreMesh:", e); }
}

function lookupFx(st, now) {
  if (now - st.lastLookup < FX_LOOKUP_MS) return;
  st.lastLookup = now;
  const tok = canvas.tokens?.get(st.id);
  if (!tok || typeof Sequencer === "undefined") return;
  try {
    if (st.cfg.showShadow && !alive(st.shadowFx))
      st.shadowFx = Sequencer.EffectManager.getEffects({ name: fxName(st.id, "shadow"), object: tok })[0] ?? null;
    if (st.cfg.showWings && !alive(st.wingsFx))
      st.wingsFx = Sequencer.EffectManager.getEffects({ name: fxName(st.id, "wings"), object: tok })[0] ?? null;
    if (st.cfg.aura && !alive(st.auraFx))
      st.auraFx = Sequencer.EffectManager.getEffects({ name: fxName(st.id, "aura"), object: tok })[0] ?? null;
  } catch (e) { /* эффекты могли ещё не прийти — попробуем на следующем круге */ }
}

function startLocal(doc, flag, { instant = false } = {}) {
  const tok = doc?.object;
  if (!tok?.mesh) return;
  ensureTicker();

  const now = performance.now();
  let st = FLIGHT.get(doc.id);

  // Повторный взлёт во время посадки — разворачиваемся из текущей высоты
  if (st) {
    st.cfg = cfgOf(flag);
    st.targetLift = st.cfg.liftHeight * canvas.grid.size;
    if (st.phase === "land" || st.phase === "done") {
      st.phase = "lift"; st.start = now;
      st.fromLift = st.lift; st.fromScale = st.scale;
    }
    return;
  }

  const cfg = cfgOf(flag);
  const m = tok.mesh;
  st = {
    id: doc.id,
    cfg,
    targetLift: cfg.liftHeight * canvas.grid.size,
    naturalY: m.position.y, lastY: -Infinity,
    natSX: m.scale.x, natSY: m.scale.y, lastSX: -Infinity, lastSY: -Infinity,
    phase: instant ? "hover" : "lift",
    start: now, hoverStart: now,
    fromLift: 0, fromScale: 1,
    lift: instant ? cfg.liftHeight * canvas.grid.size : 0,
    scale: instant ? cfg.liftScale : 1,
    hover: 0,
    errors: 0,
    shadowFx: null, wingsFx: null, auraFx: null, lastLookup: -Infinity,
  };
  FLIGHT.set(doc.id, st);
}

function landLocal(doc) {
  const st = FLIGHT.get(doc.id);
  if (!st || st.phase === "land" || st.phase === "done") return;
  st.phase = "land";
  st.start = performance.now();
  st.fromLift = st.lift;
  st.fromScale = st.scale;
}

// Посадка завершена. Эффекты гасит только тот клиент, кто сажал
// (flag.by), и только если за это время никто не взлетел снова —
// иначе погасим эффекты нового полёта.
function finishLocal(st) {
  // За время ожидания могли снова взлететь — тогда полёт уже не наш
  if (!st || FLIGHT.get(st.id) !== st || st.phase !== "done") return;
  const id = st.id;
  FLIGHT.delete(id);
  restoreMesh(st);

  const doc = canvas.scene?.tokens?.get(id);
  const flag = readFlag(doc);
  if (doc && flag && !flag.active && flag.by === game.user.id) endEffects(doc).catch(e => ERR("endEffects:", e));
}

function stopAllLocal() {
  for (const st of FLIGHT.values()) restoreMesh(st);
  FLIGHT.clear();
}

function tick() {
  const now = performance.now();
  for (const st of [...FLIGHT.values()]) {
    try {
      const c = st.cfg;

      if (st.phase === "lift") {
        const t = (now - st.start) / c.liftDuration;
        if (t >= 1) {
          st.phase = "hover"; st.hoverStart = now;
          st.lift = st.targetLift; st.scale = c.liftScale;
        } else {
          const e = ease(c.liftEase, t);
          st.lift = st.fromLift + (st.targetLift - st.fromLift) * e;
          st.scale = st.fromScale + (c.liftScale - st.fromScale) * ease("easeOutQuad", t);
        }
      } else if (st.phase === "hover") {
        st.hover = Math.sin(((now - st.hoverStart) / (c.hoverDuration / c.speedMulti)) * Math.PI * 2);
        st.lift = st.targetLift + st.hover * c.hoverAmplitude * canvas.grid.size;
        st.scale = c.liftScale;
      } else if (st.phase === "land") {
        const t = (now - st.start) / c.landDuration;
        if (t >= 1) {
          st.phase = "done";
          setTimeout(() => finishLocal(st), 0);   // уборка ВНЕ тикера
          continue;
        }
        const e = ease("easeInQuad", t);
        st.lift = st.fromLift * (1 - e);
        st.scale = 1 + (st.fromScale - 1) * (1 - e);
        st.hover = 0;
      } else {
        continue;   // "done" — ждёт уборки
      }

      if (!applyMesh(st)) continue;   // токен перерисовывается — ждём следующий кадр

      lookupFx(st, now);

      for (const fx of [st.wingsFx, st.auraFx]) {
        if (!alive(fx)) continue;
        fx.spriteContainer.position.y = -st.lift;
        fx.spriteContainer.scale.set(st.scale);
      }
      if (alive(st.shadowFx)) {
        const k = st.targetLift > 0 ? Math.min(1, st.lift / st.targetLift) : 0;
        const pulse = 1 - st.hover * c.shadowPulse;
        st.shadowFx.spriteContainer.scale.set((1 + (c.shadowScale - 1) * k) * pulse);
        if (st.shadowFx.sprite && !st.shadowFx.sprite.destroyed)
          st.shadowFx.sprite.alpha = c.shadowOpacity + (c.shadowOpacityLift - c.shadowOpacity) * k;
      }
      st.errors = 0;
    } catch (e) {
      // Ошибка 60 раз в секунду = зависший клиент. Снимаем полёт после 3 подряд.
      if (++st.errors > 3) {
        ERR("полёт остановлен из-за ошибки:", e);
        st.phase = "done";
        setTimeout(() => finishLocal(st), 0);
      }
    }
  }
}

// ══ Прыжок: локальная дуга (на каждом клиенте) ══════════════
const JUMPS = new Map();       // tokenId -> state
const JUMP_LOOKUP_MS = 50;     // тень прыжка живёт недолго — ищем её чаще

function jumpArc(dist, c = JUMP_DEFAULTS) {
  const steps = Math.max(1, (Number(dist) || 5) / 5);
  return {
    ms: Math.round(Math.min(c.maxMs, Math.max(c.minMs, (Number(dist) || 5) * c.msPerFt))),
    lift: Math.min(c.liftMax, c.liftBase + (steps - 1) * c.liftPer5ft),
    scale: Math.min(c.scaleMax, c.scaleBase + (steps - 1) * c.scalePer5ft),
  };
}

function startJumpLocal(doc, jf, why = "") {
  const tok = doc?.object;
  if (!jf) return false;
  if (!tok?.mesh) { LOG(`прыжок ${doc?.name}: токена нет на холсте — дуга пропущена`); return false; }
  if (FLIGHT.has(doc.id)) { LOG(`прыжок ${doc.name}: токен летит — дуга не нужна`); return false; }
  const prev = JUMPS.get(doc.id);
  if (prev && prev.at === jf.at) return true;           // этот прыжок уже идёт (хук + прямой вызов)
  ensureTicker();
  if (prev) restoreMesh(prev);
  const m = tok.mesh;
  JUMPS.set(doc.id, {
    id: doc.id,
    at: jf.at ?? null,
    start: performance.now(),
    ms: Math.max(100, Number(jf.ms) || JUMP_DEFAULTS.minMs),
    liftPx: (Number(jf.lift) || JUMP_DEFAULTS.liftBase) * canvas.grid.size,
    peakScale: Number(jf.scale) || JUMP_DEFAULTS.scaleBase,
    sh: jf.sh ?? null,
    lift: 0, scale: 1,
    naturalY: m.position.y, lastY: -Infinity,
    natSX: m.scale.x, natSY: m.scale.y, lastSX: -Infinity, lastSY: -Infinity,
    shadowFx: null, lastLookup: -Infinity,
    errors: 0,
  });
  LOG(`прыжок ${doc.name}: дуга ${Math.round(jf.ms)} мс, высота ${(+jf.lift).toFixed(2)} кл, ×${(+jf.scale).toFixed(2)}${why ? ` (${why})` : ""}`);
  return true;
}

function finishJump(st) {
  if (JUMPS.get(st.id) !== st) return;
  JUMPS.delete(st.id);
  restoreMesh(st);
}

function tickJumps() {
  const now = performance.now();
  for (const st of [...JUMPS.values()]) {
    try {
      const t = (now - st.start) / st.ms;
      if (t >= 1) {
        st.lift = 0; st.scale = 1;
        applyMesh(st);
        setTimeout(() => finishJump(st), 0);             // уборка ВНЕ тикера
        continue;
      }
      const arc = Math.sin(Math.PI * Math.max(0, t));    // 0 → 1 (середина) → 0
      st.lift = st.liftPx * arc;
      st.scale = 1 + (st.peakScale - 1) * arc;
      if (!applyMesh(st)) continue;

      if (st.sh && typeof Sequencer !== "undefined") {
        if (!alive(st.shadowFx) && now - st.lastLookup >= JUMP_LOOKUP_MS) {
          st.lastLookup = now;
          try {
            const tok = canvas.tokens?.get(st.id);
            st.shadowFx = tok ? (Sequencer.EffectManager.getEffects({ name: fxName(st.id, "jumpShadow"), object: tok })[0] ?? null) : null;
          } catch (e) { /* ещё не пришла */ }
        }
        if (alive(st.shadowFx)) {
          st.shadowFx.spriteContainer.scale.set(1 + (st.sh.k - 1) * arc);
          if (st.shadowFx.sprite && !st.shadowFx.sprite.destroyed)
            st.shadowFx.sprite.alpha = st.sh.o0 + (st.sh.o1 - st.sh.o0) * arc;
        }
      }
      st.errors = 0;
    } catch (e) {
      if (++st.errors > 3) { ERR("прыжок остановлен из-за ошибки:", e); setTimeout(() => finishJump(st), 0); }
    }
  }
}

// ══ Хуки (на каждом клиенте) ═══════════════════════════════

// Прыжок: флаг пришёл вместе с перемещением
Hooks.on("updateToken", (doc, changes) => {
  if (!foundry.utils.hasProperty(changes, `flags.${SCOPE}.${JKEY}`)) return;
  if (!("x" in changes) && !("y" in changes)) return;
  if (doc.parent !== canvas.scene) return;
  try { startJumpLocal(doc, doc.flags?.[SCOPE]?.[JKEY], "хук"); } catch (e) { ERR("прыжок:", e); }
});

Hooks.on("updateToken", (doc, changes) => {
  if (!foundry.utils.hasProperty(changes, `flags.${SCOPE}.${KEY}`) &&
      !foundry.utils.hasProperty(changes, `flags.${SCOPE}.-=${KEY}`)) return;
  if (doc.parent !== canvas.scene) return;
  const flag = readFlag(doc);
  if (flag?.active) startLocal(doc, flag);
  else landLocal(doc);
});

// Foundry пересчитывает mesh на каждом кадре перемещения — дописываем
// своё смещение сразу, иначе токен "садится" на время движения.
Hooks.on("refreshToken", (tok) => {
  const js = JUMPS.get(tok?.id);
  if (js) { try { applyMesh(js); } catch (e) { /* тикер разберётся */ } }
  const st = FLIGHT.get(tok?.id);
  if (!st) return;
  try { applyMesh(st); } catch (e) { /* тикер сам разберётся */ }
});

// Загрузка/смена сцены, перезагрузка страницы, поздний вход игрока:
// летящие токены сразу висят в воздухе.
Hooks.on("canvasReady", () => {
  stopAllLocal();
  ensureTicker();
  for (const tok of canvas.tokens.placeables) {
    const flag = readFlag(tok.document);
    if (flag?.active) startLocal(tok.document, flag, { instant: true });
  }
});

Hooks.on("canvasTearDown", () => { FLIGHT.clear(); JUMPS.clear(); });

// Посадка по эффекту: эффект-источник полёта снят/истёк → сажаем
// летящие токены его актора. Пишет только активный ГМ — без дублей.
Hooks.on("deleteActiveEffect", (effect) => {
  try {
    if (!effect?.flags?.[SCOPE]?.flightLand) return;
    if (game.users.activeGM?.id !== game.user.id) return;
    const actor = effect.parent;
    if (!(actor instanceof Actor)) return;
    for (const tok of actor.getActiveTokens(false, true)) {
      if (readFlag(tok.document)?.active) land(tok.document).catch(e => ERR("посадка по эффекту:", e));
    }
  } catch (e) { ERR("deleteActiveEffect:", e); }
});
Hooks.on("deleteToken", (doc) => { FLIGHT.delete(doc.id); JUMPS.delete(doc.id); });

// ══════════════════════════════════════════════════════════
//  API ДЛЯ МАКРОСА (выполняется у вызывающего)
// ══════════════════════════════════════════════════════════

async function endEffects(doc) {
  if (typeof Sequencer === "undefined") return;
  const tok = doc.object;
  if (!tok) return;
  for (const name of [fxName(doc.id, "shadow"), fxName(doc.id, "wings"), fxName(doc.id, "aura"), legacyFxName(doc)]) {
    if (Sequencer.EffectManager.getEffects({ name, object: tok }).length)
      await Sequencer.EffectManager.endEffects({ name, object: tok });
  }
}

// Первый существующий путь из списка (строка тоже подойдёт)
function pickFile(list) {
  if (!list || typeof Sequencer === "undefined") return null;
  for (const f of [].concat(list)) {
    try { if (f && Sequencer.Database.entryExists(f)) return f; } catch (e) { /* дальше */ }
  }
  return null;
}

async function playEffects(tok, c) {
  if (typeof Sequencer === "undefined") { GMHub.warn("Полёт: Sequencer не найден — только подъём токена."); return; }
  const auraFile = pickFile(c.aura);
  const burstFile = pickFile(c.burst);
  if (c.aura && !auraFile) GMHub.warn("Полёт: ни одной анимации ауры не найдено — аура пропущена.");
  if (!c.showShadow && !c.showWings && !auraFile && !burstFile) return;

  let seq = new Sequence();

  if (burstFile) {
    seq = seq.effect()
      .file(burstFile)
      .atLocation(tok)
      .scaleToObject(c.burstScale)
      .zIndex(1);
  }

  if (c.showShadow) {
    let sh = seq.effect()
      .name(fxName(tok.id, "shadow"))
      .copySprite(tok)
      .attachTo(tok, { bindAlpha: false })
      .scaleToObject(0.8, { considerTokenScale: true })
      .belowTokens()
      .zIndex(0.01)
      .persist()
      .fadeIn(c.fadeMs).fadeOut(c.fadeMs).extraEndDuration(c.fadeMs)
      .filter("ColorMatrix", { brightness: 0 })
      .opacity(c.shadowOpacity);
    if (c.shadowBlur > 0) sh = sh.filter("Blur", { blurX: 5, blurY: c.shadowBlur, quality: c.shadowBlurQuality });
    seq = sh;
  }

  if (c.showWings) {
    const custom = `eskie.wings.${c.wing}.${c.version}`;
    const file = Sequencer.Database.entryExists(custom) ? custom : (c.wing === "devil"
      ? "blfx.ability.wings1.fly.loop.burning.color1" : "blfx.ability.wings1.fly.loop.color1");
    if (!Sequencer.Database.entryExists(file)) {
      GMHub.warn(`Полёт: нет анимации «${file}» — крылья пропущены.`);
    } else {
      let wg = seq.effect()
        .name(fxName(tok.id, "wings"))
        .file(file)
        .attachTo(tok, { bindAlpha: false })
        .scaleToObject(3 * c.wingSize)
        .belowTokens()
        .zIndex(0.1)
        .persist()
        .fadeIn(c.fadeMs).fadeOut(c.fadeMs).extraEndDuration(c.fadeMs)
        .playbackRate(c.speedMulti);
      if (c.hue !== 0) wg = wg.filter("ColorMatrix", { hue: c.hue });
      seq = wg;
    }
  }

  if (auraFile) {
    let au = seq.effect()
      .name(fxName(tok.id, "aura"))
      .file(auraFile)
      .attachTo(tok, { bindAlpha: false })
      .scaleToObject(c.auraScale)
      .persist()
      .fadeIn(c.fadeMs).fadeOut(c.fadeMs).extraEndDuration(c.fadeMs)
      .opacity(c.auraOpacity);
    au = c.auraAbove ? au.zIndex(2) : au.belowTokens().zIndex(0.05);
    seq = au;
  }

  await seq.play();
}

// Запись на токен: владелец пишет сам, иначе — через ГМа (tokens.updateToken).
async function writeToken(doc, changes) {
  if (doc.isOwner) return doc.update(changes, { animate: false });
  return GMHub.mod("tokens")?.updateToken(doc.uuid, changes);
}

function guard(doc) {
  const k = `__gmhubFlight_${doc.uuid}`;
  const now = Date.now();
  if (window[k] && now - window[k] < GUARD_MS) return false;
  window[k] = now;
  return true;
}

async function takeoff(token, cfg = {}) {
  const doc = token?.document ?? token;
  const tok = doc?.object;
  if (!tok) return GMHub.warn("Полёт: токен не найден на сцене.");
  const c = { ...DEFAULTS, ...cfg };

  await endEffects(doc);          // хвосты прошлого полёта / посадки
  await playEffects(tok, c);

  const changes = {
    [`flags.${SCOPE}.${KEY}`]: { active: true, by: game.user.id, at: Date.now(), cfg: c },
  };
  if (doc.rotation) changes.rotation = 0;
  await writeToken(doc, changes);
  return "takeoff";
}

async function land(token) {
  const doc = token?.document ?? token;
  const flag = readFlag(doc);
  if (!flag?.active) return null;
  await writeToken(doc, {
    [`flags.${SCOPE}.${KEY}`]: { active: false, by: game.user.id, at: Date.now(), cfg: flag.cfg ?? {} },
  });
  return "land";
}

async function toggle(token, cfg = {}) {
  const doc = token?.document ?? token;
  if (!doc) return GMHub.warn("Полёт: выберите токен.");
  if (!guard(doc)) return null;
  try {
    return readFlag(doc)?.active ? await land(doc) : await takeoff(doc, cfg);
  } catch (e) {
    ERR("toggle:", e);
    GMHub.error("Полёт: ошибка, см. консоль (F12).");
    return null;
  }
}

// Аварийный сброс: снять флаг и эффекты без анимации посадки.
async function reset(token) {
  const doc = token?.document ?? token;
  if (!doc) return;
  await endEffects(doc);
  await writeToken(doc, { [`flags.${SCOPE}.-=${KEY}`]: null });
  const st = FLIGHT.get(doc.id);
  if (st) { FLIGHT.delete(doc.id); restoreMesh(st); }
}

// ══ Прыжок: API ════════════════════════════════════════════

function playJumpEffects(tok, c) {
  if (typeof Sequencer === "undefined") return;
  try {
    const burstFile = pickFile(c.burst);
    let seq = new Sequence();
    let any = false;
    if (burstFile) {
      seq = seq.effect().file(burstFile).atLocation(tok).scaleToObject(c.burstScale).belowTokens();
      any = true;
    }
    if (c.showShadow) {
      let sh = seq.effect()
        .name(fxName(tok.id, "jumpShadow"))
        .copySprite(tok)
        .attachTo(tok, { bindAlpha: false })
        .scaleToObject(0.8, { considerTokenScale: true })
        .belowTokens()
        .zIndex(0.01)
        .duration(c._ms + c.fadeMs)
        .fadeIn(Math.round(c.fadeMs / 2)).fadeOut(c.fadeMs)
        .filter("ColorMatrix", { brightness: 0 })
        .opacity(c.shadowOpacity);
      if (c.shadowBlur > 0) sh = sh.filter("Blur", { blurX: 5, blurY: c.shadowBlur, quality: c.shadowBlurQuality });
      seq = sh;
      any = true;
    }
    if (any) seq.play();
  } catch (e) { ERR("прыжок: эффекты", e); }
}

function measureJump(doc, x, y) {
  try {
    const g = canvas.grid;
    const w = doc.width * (g.sizeX ?? g.size), h = doc.height * (g.sizeY ?? g.size);
    const a = { x: doc.x + w / 2, y: doc.y + h / 2 }, b = { x: x + w / 2, y: y + h / 2 };
    return Number(g.measurePath([a, b])?.distance) || 5;
  } catch (e) { return 5; }
}

/**
 * Прыжок: переместить токен в (x, y) по дуге, видно всем.
 * dist — футы (для высоты/длительности; по умолчанию меряется по сетке).
 * options — в update() (свои метки вызывающего). → { ms, lift, scale } | null
 */
async function jump(token, { x, y, dist = null, options = {}, ...cfg } = {}) {
  const doc = token?.document ?? token;
  if (!doc || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const c = { ...JUMP_DEFAULTS, ...cfg };
  const arc = jumpArc(dist ?? measureJump(doc, x, y), c);
  c._ms = arc.ms;
  const tok = doc.object;
  if (tok) playJumpEffects(tok, c);

  const changes = {
    x, y,
    [`flags.${SCOPE}.${JKEY}`]: {
      at: Date.now(), by: game.user.id, ...arc,
      sh: c.showShadow ? { o0: c.shadowOpacity, o1: c.shadowOpacityPeak, k: c.shadowScalePeak } : null,
    },
  };
  const opts = { ...options, animation: { ...(options.animation ?? {}), duration: arc.ms } };
  const flagData = changes[`flags.${SCOPE}.${JKEY}`];
  if (doc.isOwner) await doc.update(changes, opts);
  else await GMHub.mod("tokens")?.updateToken(doc.uuid, changes, opts);
  // У себя — не только по хуку: если хук по какой-то причине не сработал,
  // дуга всё равно пойдёт (повтор по тому же «at» отсекается).
  try { startJumpLocal(doc, flagData, "прямой вызов"); } catch (e) { ERR("прыжок:", e); }

  const landFile = pickFile(c.landing);
  if (landFile && tok) setTimeout(() => {
    try { new Sequence().effect().file(landFile).atLocation(tok).scaleToObject(c.burstScale).belowTokens().play(); } catch (e) { /* пыль не главное */ }
  }, arc.ms);
  return arc;
}

// ══ Регистрация ════════════════════════════════════════════

GMHub.register({
  name: "flight",
  local: {
    version: () => VER,
    defaults: () => ({ ...DEFAULTS }),
    toggle, takeoff, land, reset,
    isFlying: (token) => !!readFlag(token?.document ?? token)?.active,
    jump,
    // Проверка отрисовки без перемещения — только у себя: F.testJump(_token, 15)
    testJump: (token, dist = 15) => {
      const doc = token?.document ?? token;
      return startJumpLocal(doc, { ...jumpArc(dist, JUMP_DEFAULTS), at: Date.now() }, "тест");
    },
    jumpArc: (dist, cfg = {}) => jumpArc(dist, { ...JUMP_DEFAULTS, ...cfg }),
    jumpDefaults: () => ({ ...JUMP_DEFAULTS }),
  },
  onReady: () => LOG(`готов v${VER}.`),
});
