// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "areas"  v1.9.2
//  Слежение за токенами внутри шаблонов заклинаний, пока шаблон живёт.
//
//  Движок общий, заклинания — декларативные определения (см. DEFS).
//  Живёт на клиенте ГМа. Игрок кастует → предмет ставит шаблон →
//  дальше всё само, ГМ максимум жмёт «применить урон» на карточке.
//
//  СОБЫТИЯ, которые умеет движок (каждое — опционально в определении):
//   enter     — токен вошёл в область (первый раз за ход, если oncePerTurn)
//   exit      — токен вышел
//   turnStart — токен начал ход внутри
//   turnEnd   — токен закончил ход внутри
//   effects   — эффекты, висящие ПОКА токен внутри (снимаются при выходе)
//   light     — источник света/тьмы поверх шаблона
//   anim      — persist-анимация Sequencer (первый найденный путь)
//   durationRounds — снос шаблона по таймеру
//
//  АУРЫ (1.5):
//   attach: true      — шаблон привязан к токену-якорю (кастеру) и ездит
//                       за ним. Анимация тоже цепляется к токену.
//                       Якорь удалён со сцены — шаблон снимается.
//   hideTemplate:true — шаблона на экране нет вообще: hidden (для игроков)
//                       плюс у ГМа гасятся круг, заливка, подпись и
//                       подсветка клеток сетки (см. applyVisibility).
//                       Видна только анимация. Показать круг обратно для
//                       отладки: hub.mod("areas").reveal(templateId).
//   sharedTurn: true  — enter и turnStart делят одно срабатывание на
//                       ход: начал ход внутри → повторный вход в этот же
//                       ход урона не даёт (формулировка «входит впервые
//                       за ход или начинает там ход»).
//   Исключения: список tokenId во флаге шаблона (exclude). Исключённые
//   и сам якорь не получают ни урона, ни эффектов «пока внутри».
//
//  НОВОЕ В 1.6 — ЧЕЙ ХОД, ТОТ И ВХОДИТ (RAW):
//   selfMoveOnly: true у события enter — вход засчитывается, только
//   когда двигался САМ токен. Аура, наехавшая на стоящее существо,
//   урона не даёт: по правилам 2014 существо получает урон, когда оно
//   входит в область впервые за свой ход или начинает там ход, а
//   перемещение кастера — это не движение цели. Эффекты «пока внутри»
//   (замедление) при этом вешаются как обычно — они не событие.
//   Без флага поведение прежнее: любой способ оказаться внутри = вход.
//
//  ПАРАМЕТРЫ КАСТА ПРЯМО В ШАБЛОНЕ (без гонки с configure):
//   Макрос создаёт шаблон с flags.world.areaInit = {
//     def, casterUuid, anchor, exclude, over, dc, label, anim, animScale }
//   — ГМ-хук активирует область сразу с этими параметрами.
//   Игроку без права создавать шаблоны: hub.mod("areas").place({sceneId, data}).
//
//  Все сообщения подмодуля — ПРИВАТНЫЕ для ГМа (whisper GM).
//
//  СПАСБРОСКИ (1.7) — движок их НЕ катит сам. На событие со спасброском
//  ГМу приходит карточка: портрет и имя существа, что произошло, DC — и
//  три кнопки: «Обычный», «Помеха», «Преимущество». По клику карточка
//  превращается в результат, внизу — кнопка «Нанести урон N» (1.8):
//  бьёт прямо по актору цели, выделять токен не нужно, сопротивления
//  считает dnd5e. Событие без спасброска приходит сразу с этой кнопкой.
//  Всё нужное лежит во флагах сообщения, поэтому кнопки живы и после F5.
//  Вернуть автобросок: MANUAL_SAVE = false ниже, либо autoSave: true
//  в определении или в конкретном событии.
//
//  Движение: preUpdateToken запоминает позицию ДО, updateToken берёт
//  позицию ПОСЛЕ из changed/документа. Placeable в эти хуки не смотрим:
//  он анимируется и отдаёт старые координаты.
//
//  «Пока внутри» эффекты держит reconcileEffects: сверка всех эффектов
//  токена со всеми активными областями разом.
//
//  Формат события урона:
//   { damage: "2d6", type: "cold" }                                 — без спасброска
//   { save: "dex", damage: "2d6", type: "acid", onSave: "none" }   — провал → урон
//   { save: "dex", damage: "8d6", type: "fire", onSave: "half" }   — успех → половина
//   { save: "con", label: "..." }                                    — только спасбросок
//   + full: true  — считать только если токен ПОЛНОСТЬЮ внутри
//   + condition: (tpl, token) => boolean — произвольный фильтр
//   + selfMoveOnly: true (только для enter) — засчитывать вход лишь
//     при движении самого токена, не при движении области
//
//  Опознание шаблона: flags.world.areaInit.def → flags.dnd5e.origin →
//  предмет (match по подстроке имени или flags.world.area = <id>).
//
//  Апкаст / переопределения: hub.mod("areas").configure({ templateId,
//  sceneId, over, dc, label, exclude }).
//
//  Состояние — во флагах шаблона (flags.world.area), F5 у ГМа не страшен.
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

// режим MULTIPLY у ActiveEffect (CONST.ACTIVE_EFFECT_MODES.MULTIPLY)
const halfSpeed = ["walk", "fly", "swim", "climb", "burrow"].map(k => ({
  key: `system.attributes.movement.${k}`, type: "multiply", value: "0.5"
}));

const DEFS = [
  {
    id: "hadar",
    match: ["хадар", "hadar"],
    durationRounds: 10,
    light: { negative: true, priority: 10, color: "#000000", alpha: 0.5 },
    anim: ["jb2a.darkness.black", "jb2a.energy_field.02.below.purple", "jb2a.fog_cloud.02.white"],
    color: "#2a0b3d",
    effects: [{
      full: true,
      data: { name: "Ослеплён (Голод Хадара)", img: "icons/magic/perception/eye-ringed-glow-angry-red.webp", statuses: ["blinded"] }
    }],
    turnStart: { damage: "2d6", type: "cold", label: "Голод Хадара — стужа пустоты" },
    turnEnd:   { save: "dex", damage: "2d6", type: "acid", onSave: "none", label: "Голод Хадара — щупальца" },
    intro: "Полностью внутри — слепы (снимается при выходе). Пересечённая местность — вручную"
  },
  {
    id: "daggers",
    match: ["облако кинжалов", "cloud of daggers"],
    durationRounds: 10,
    anim: ["jb2a.cloud_of_daggers.daggers.blue", "jb2a.cloud_of_daggers.daggers.purple"],
    color: "#3a4a8a",
    enter:     { damage: "4d4", type: "slashing", label: "Облако кинжалов" },
    turnStart: { damage: "4d4", type: "slashing", label: "Облако кинжалов" }
  },
  {
    // Духовные стражи — аура 15 фт вокруг кастера (PHB 2014).
    // Тип урона, кубы апкаста, исключения и анимацию задаёт макрос
    // через areaInit; здесь — значения по умолчанию.
    id: "spirit_guardians",
    match: ["духовные стражи", "spirit guardians"],
    attach: true,
    hideTemplate: true,
    sharedTurn: true,
    durationRounds: 100,                       // 10 минут
    anim: ["jb2a.spirit_guardians.dark_blue.no_ring", "jb2a.spirit_guardians.dark_blue.spirits",
           "jb2a.spirit_guardians.blue.no_ring", "jb2a.spirit_guardians.blue.spirits"],
    animScale: 2.0,                            // в радиусах: 2 = ровно по кругу
    animOpacity: 0.9,
    color: "#3a5a9a",
    effects: [{
      data: {
        name: "Духовные стражи — скорость ×½",
        img: "icons/magic/holy/angel-winged-humanoid-blue.webp",
        system: { changes: halfSpeed }
      }
    }],
    enter:     { save: "wis", damage: "3d8", type: "radiant", onSave: "half", selfMoveOnly: true, label: "Духовные стражи" },
    turnStart: { save: "wis", damage: "3d8", type: "radiant", onSave: "half", label: "Духовные стражи" },
    intro: "Аура движется вместе с заклинателем. Скорость существ внутри уменьшена вдвое"
  }
];

const VERSION = "1.9.2";
const F    = "area";
const INIT = "areaInit";
const SAVEQ = "areaSave";     // флаг карточки «брось спасбросок»
const PFX  = "gm-hub/areas |";

// Спасбросок по кнопке (ГМ сам выбирает обычный / помеха / преимущество).
// false — движок снова катит сам. Точечно: autoSave: true в определении
// или в конкретном событии.
const MANUAL_SAVE = true;
const DEBUG = false;          // true — подробный лог хода/входов в консоль ГМа
const log  = (...a) => { if (DEBUG) console.log(PFX, ...a); };
const warn = (...a) => console.warn(PFX, ...a);
const err  = (...a) => console.error(PFX, ...a);
async function safe(label, p) { try { return await p; } catch (e) { err(`${label}:`, e); return null; } }

const registry      = new Map(DEFS.map(d => [d.id, d]));
const insideMap     = new Map();   // templateId → Set(tokenId)
const hitThisTurn   = new Map();   // templateId → Set(tokenId)  (enter oncePerTurn / sharedTurn)
const lastCombatant = new Map();   // combatId → combatantId
const lastKey       = new Map();   // combatId → "round:turn"
const moveFrom      = new Map();   // tokenId → позиция ДО обновления (из preUpdateToken)
const resolving     = new Set();   // messageId — чтобы двойной клик не бросил дважды
const activating    = new Map();   // templateId → Promise активации (хук и configure не дублируют друг друга)

// ══════════════════════════════════════════════════════════
//  ГЕОМЕТРИЯ
// ══════════════════════════════════════════════════════════
const gridPx   = () => canvas.scene.grid.size;
const gridDist = () => canvas.scene.grid.distance || 5;

// Идентификатор области совпадает с UUID-сегментом Region.
// Движок использует футы, а геометрия сцены хранится в пикселях.
function asArea(region) {
  if (!region) return null;
  const shape = region.shapes?.[0];
  if (!shape) return null;
  const scene = region.parent;
  const scale = scene.grid.size / scene.grid.distance;
  const bounds = region.object?.bounds;
  const circle = shape.type === "circle";
  return {
    id: region.id, parent: scene, region,
    get flags() { return region.flags; },
    get hidden() { return region.hidden; },
    get x() { return circle ? region.shapes[0].x : bounds?.center?.x ?? shape.x; },
    get y() { return circle ? region.shapes[0].y : bounds?.center?.y ?? shape.y; },
    get distance() { return (circle ? region.shapes[0].radius : Math.max(bounds?.width ?? 0, bounds?.height ?? 0) / 2) / scale; },
    t: shape.type,
    setFlag: (...args) => region.setFlag(...args),
    delete: () => region.delete(),
    update: ({ x, y, ...changes }) => {
      if (x != null || y != null) {
        if (!circle || region.shapes.length !== 1) throw Error("Для ауры нужен один круг");
        const [current] = region.toObject().shapes;
        changes.shapes = [{ ...current, x: x ?? current.x, y: y ?? current.y }];
      }
      return region.update(changes);
    }
  };
}

function circleRegion(scene, data) {
  if (data.t !== "circle" || ![data.x, data.y, data.distance].every(Number.isFinite) || data.distance <= 0)
    throw Error("Ожидался круг с центром и положительным радиусом");
  return {
    name: data.flags?.world?.areaInit?.def ?? "Область",
    color: data.fillColor ?? "#8855aa", flags: data.flags ?? {},
    shapes: [{ type: "circle", x: data.x, y: data.y, radius: data.distance * scene.grid.size / scene.grid.distance }],
    displayMeasurements: true, hidden: !!data.hidden
  };
}

function pointInside(tpl, x, y, elevation) {
  return tpl.region.testPoint({ x, y, elevation });
}

// pos — явные координаты ПОСЛЕ обновления (см. шапку).
function tokenPoints(t, pos = null) {
  const d = t.document ?? t, g = gridPx();
  const x = pos?.x ?? d.x, y = pos?.y ?? d.y;
  const w = Math.max(1, Math.round(pos?.width  ?? d.width));
  const h = Math.max(1, Math.round(pos?.height ?? d.height));
  const pts = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) pts.push({ x: x + (i + 0.5) * g, y: y + (j + 0.5) * g });
  return pts;
}

function inArea(tpl, t, full = false, pos = null) {
  const hits = tokenPoints(t, pos).map(p => pointInside(tpl, p.x, p.y, pos?.elevation ?? (t.document ?? t).elevation ?? 0));
  return full ? hits.every(Boolean) : hits.some(Boolean);
}

const posFrom = (doc, changed = {}) => ({
  x: changed.x ?? doc.x, y: changed.y ?? doc.y, elevation: changed.elevation ?? doc.elevation,
  width: changed.width ?? doc.width, height: changed.height ?? doc.height
});

// центр токена (документа) в пикселях; pos — позиция после обновления
function tokenCenter(doc, pos = null) {
  const g = gridPx();
  return {
    x: (pos?.x ?? doc.x) + (pos?.width  ?? doc.width)  * g / 2,
    y: (pos?.y ?? doc.y) + (pos?.height ?? doc.height) * g / 2
  };
}

// ══════════════════════════════════════════════════════════
//  ОПОЗНАНИЕ
// ══════════════════════════════════════════════════════════
const state = (tpl) => tpl.flags?.world?.[F] ?? null;
const initOf = (tpl) => tpl.flags?.world?.[INIT] ?? null;
const defOf = (tpl) => registry.get(state(tpl)?.def) ?? null;
const abilLabel = (k) => CONFIG.DND5E.abilities[k]?.label ?? k;
const dmgLabel  = (k) => CONFIG.DND5E.damageTypes?.[k]?.label ?? k;

// исключённые из области: список exclude + сам якорь ауры
function isExcluded(tpl, t) {
  const st = state(tpl);
  if (!st || !t) return false;
  const id = t.id ?? t.document?.id;
  return id === st.anchor || (st.exclude ?? []).includes(id);
}

// событие с учётом переопределений конкретного каста (апкаст и т. п.)
function evOf(tpl, def, kind) {
  const base = def?.[kind], over = state(tpl)?.over?.[kind];
  if (!base && !over) return null;
  return { ...(base ?? {}), ...(over ?? {}) };
}
function summary(tpl, def) {
  const st = state(tpl);
  const parts = [];
  const fmt = (ev, when) => {
    if (!ev) return;
    let s = `${when}: `;
    if (ev.save) s += `спасбросок ${abilLabel(ev.save)} DC ${st.dc}` + (ev.damage ? `, ${(ev.onSave ?? "none") === "half" ? "успех — половина от" : "провал —"} <b>${ev.damage}</b> ${dmgLabel(ev.type)}` : "");
    else if (ev.damage) s += `<b>${ev.damage}</b> ${dmgLabel(ev.type)}`;
    parts.push(s);
  };
  const enterEv = evOf(tpl, def, "enter");
  const shared = def.sharedTurn && enterEv && evOf(tpl, def, "turnStart");
  if (shared) fmt(evOf(tpl, def, "turnStart"),
    enterEv.selfMoveOnly ? "Существо само входит впервые за ход или начинает ход внутри"
                         : "Вход впервые за ход или начало хода внутри");
  else {
    fmt(evOf(tpl, def, "enter"), "Вход в область");
    fmt(evOf(tpl, def, "turnStart"), "Начало хода внутри");
  }
  fmt(evOf(tpl, def, "turnEnd"), "Конец хода внутри");
  fmt(evOf(tpl, def, "exit"), "Выход из области");
  if (def.intro) parts.push(def.intro);
  const ex = (st.exclude ?? []).filter(id => id !== st.anchor)
    .map(id => tpl.parent?.tokens.get(id)?.name).filter(Boolean);
  if (ex.length) parts.push(`Не затрагивает: ${ex.join(", ")}`);
  return parts.join(".<br>") + ".";
}
const activeTemplates = (scene = canvas.scene) => scene?.regions.filter(t => state(t)?.active).map(asArea).filter(Boolean) ?? [];

async function originItem(tpl) {
  const uuid = tpl.flags?.dnd5e?.origin?.uuid ?? tpl.flags?.dnd5e?.origin;
  if (typeof uuid !== "string" || !uuid) return null;
  const o = await safe("origin", foundry.utils.fromUuid(uuid));
  return o?.item ?? (o?.documentName === "Item" ? o : null);
}

async function matchDef(tpl) {
  const initDef = initOf(tpl)?.def;
  if (initDef && registry.has(initDef)) return registry.get(initDef);
  const item = await originItem(tpl);
  if (!item) return null;
  const flag = item.flags?.world?.[F];
  if (flag && registry.has(flag)) return registry.get(flag);
  const n = (item.name ?? "").toLowerCase();
  for (const d of registry.values()) if (d.match?.some(k => n.includes(k))) return d;
  return null;
}

// ══════════════════════════════════════════════════════════
//  АКТИВАЦИЯ / СНОС
// ══════════════════════════════════════════════════════════
const box = (color, html) => `<div style="border:1px solid ${color};border-left:4px solid ${color};padding:6px 8px;">${html}</div>`;
const speakerFor = (actor) => actor ? ChatMessage.getSpeaker({ actor }) : ChatMessage.getSpeaker();
const gmIds = () => ChatMessage.getWhisperRecipients("GM").map(u => u.id).filter(Boolean);

async function gmCard({ caster, color = "#555", html, rolls = [], damage = false, flags = null }) {
  const data = {
    speaker: speakerFor(caster),
    content: box(color, html),
    rolls,
    whisper: gmIds(),
    blind: false
  };
  if (damage) data.flags = { dnd5e: { roll: { type: "damage" } } };
  data.flags={...data.flags,"gm-hub":{notice:true}};
  if (flags) data.flags = foundry.utils.mergeObject(data.flags ?? {}, flags);
  try { ChatMessage.applyRollMode(data, CONST.DICE_ROLL_MODES.PRIVATE); }
  catch (e) { warn("applyRollMode недоступен, whisper выставлен вручную:", e); }
  if (!data.whisper?.length) data.whisper = gmIds();
  return safe("чат", ChatMessage.create(data));
}

function animFile(list) {
  if (typeof Sequencer === "undefined" || !list?.length) return null;
  return list.find(f => { try { return Sequencer.Database.entryExists(f); } catch { return false; } }) ?? null;
}

// Анимация области. Для ауры — attachTo(токен-якорь): едет вместе с ним,
// при движении шаблона НЕ перезапускается.
async function playAnim(def, tpl) {
  const st = state(tpl) ?? {};
  const list = st.anim?.length ? st.anim : def.anim;
  const file = animFile(list);
  if (!file) { if (list?.length) warn(`${def.id}: ни один путь анимации не найден в базе Sequencer:`, list); return; }

  const r = tpl.distance / gridDist() * gridPx();
  const size = r * (st.animScale ?? def.animScale ?? (tpl.t === "circle" ? 2.1 : 1.1));
  const anchorTok = st.anchor ? canvas.tokens.get(st.anchor) : null;

  const fx = new Sequence().effect().file(file).size(size)
    .opacity(def.animOpacity ?? 0.85).fadeIn(400).fadeOut(600)
    .persist().name(`area-${tpl.id}`);
  if (def.animBelow ?? true) fx.belowTokens();
  if (anchorTok) fx.attachTo(anchorTok, { bindVisibility: true, bindAlpha: false, bindRotation: false });
  else fx.atLocation({ x: tpl.x, y: tpl.y });
  await safe("анимация", fx.play());
  log(`анимация ${file} → ${anchorTok ? `на токене ${anchorTok.name}` : "в точке шаблона"}`);
}

// ══════════════════════════════════════════════════════════
//  СКРЫТИЕ КРУГА ШАБЛОНА
//  hidden убирает шаблон у игроков, но ГМ всё равно видит блёклый круг,
//  заливку и подпись с дистанцией. Гасим саму графику placeable в
//  refreshMeasuredTemplate — Foundry зовёт его после каждой перерисовки,
//  так что после движения, F5 и смены сцены круг не всплывёт обратно.
//  Шаблон при этом живёт и работает: скрыта только картинка.
// ══════════════════════════════════════════════════════════
function refreshTemplate(tplId) {
  const region = canvas.scene?.regions.get(tplId);
  if (!region || !defOf(region)?.hideTemplate) return;
  const hidden = !state(region)?.reveal;
  if (region.hidden !== hidden && game.users.activeGM?.id === game.user.id)
    region.update({ hidden }).catch(error => warn("видимость области", error));
}

// Единственный вход в активацию: хук и configure ждут одну и ту же
// активацию, а не запускают вторую (двойная анимация / двойной свет).
function activate(tpl, def, extra = {}) {
  if (activating.has(tpl.id)) return activating.get(tpl.id);
  const p = doActivate(tpl, def, extra).finally(() => activating.delete(tpl.id));
  activating.set(tpl.id, p);
  return p;
}

async function doActivate(tpl, def, extra) {
  if (state(tpl)?.active) return;

  const item = await originItem(tpl);
  let caster = item?.actor ?? null;
  if (!caster && extra.casterUuid) {
    const c = await safe("кастер", foundry.utils.fromUuid(extra.casterUuid));
    caster = c?.documentName === "Actor" ? c : (c?.actor ?? null);
  }
  const dc = extra.dc ?? def.dc ?? caster?.system?.attributes?.spell?.dc ?? caster?.system?.attributes?.spelldc ?? 13;
  const scene = tpl.parent;

  // якорь ауры: явно из макроса → токен кастера на этой сцене
  let anchor = null;
  if (def.attach) {
    anchor = extra.anchor ?? null;
    if (!anchor && caster) {
      const synth = caster.token;                                   // несвязанный токен
      anchor = (synth?.parent?.id === scene.id ? synth.id : null)
            ?? caster.getActiveTokens(false, true).find(d => d.parent?.id === scene.id)?.id
            ?? null;
    }
    if (anchor && !scene.tokens.get(anchor)) { warn("якорь не на этой сцене:", anchor); anchor = null; }
    if (!anchor) warn(`${def.id}: токен-якорь не найден — область стоит на месте`);
  }

  // шаблон — в центр якоря, скрыть круг
  const upd = {};
  if (anchor) {
    const c = tokenCenter(scene.tokens.get(anchor));
    if (Math.abs(c.x - tpl.x) > 0.5 || Math.abs(c.y - tpl.y) > 0.5) Object.assign(upd, c);
  }
  if (def.hideTemplate && !tpl.hidden) upd.hidden = true;
  if (Object.keys(upd).length) await safe("привязка шаблона", tpl.update(upd));

  let lightId = null;
  if (def.light) {
    const r = tpl.distance;
    const [l] = (await safe("свет", scene.createEmbeddedDocuments("AmbientLight", [{
      x: tpl.x, y: tpl.y, rotation: 0, walls: true, vision: false,
      config: { dim: r, bright: r, angle: 360, animation: { type: "none" }, ...def.light },
      flags: { world: { [F]: tpl.id } }
    }]))) ?? [];
    lightId = l?.id ?? null;
  }

  await safe("флаг шаблона", tpl.setFlag("world", F, {
    active: true, def: def.id,
    casterUuid: caster?.uuid ?? extra.casterUuid ?? null, dc, lightId,
    over: extra.over ?? null,
    label: extra.label ?? null,
    startRound: game.combat?.round ?? null,
    anchor,
    exclude: [...new Set(extra.exclude ?? [])],
    anim: extra.anim ?? null,
    animScale: extra.animScale ?? null
  }));

  await playAnim(def, tpl);
  refreshTemplate(tpl.id);          // спрятать круг сразу, не дожидаясь первой перерисовки

  insideMap.set(tpl.id, new Set());
  await scanAll(tpl, { fireEnter: false });

  await gmCard({ caster, color: def.color ?? "#555",
    html: `<b>${extra.label ?? item?.name ?? def.id}</b> — область ${tpl.distance} фт.<br>` + summary(tpl, def) });
  log(`активировано: ${def.id} / шаблон ${tpl.id} / кастер ${caster?.name ?? "—"} / DC ${dc} / якорь ${anchor ?? "—"}`);
}

async function deactivate(tpl, scene = tpl.parent ?? canvas.scene) {
  const st = state(tpl);
  if (typeof Sequencer !== "undefined") Sequencer.EffectManager.endEffects({ name: `area-${tpl.id}` });
  const lightIds = scene.lights.filter(l => l.flags?.world?.[F] === tpl.id).map(l => l.id);
  if (st?.lightId && scene.lights.get(st.lightId) && !lightIds.includes(st.lightId)) lightIds.push(st.lightId);
  if (lightIds.length) await safe("удаление света", scene.deleteEmbeddedDocuments("AmbientLight", lightIds));
  for (const token of scene.tokens) await clearEffects(tpl.id, token);
  insideMap.delete(tpl.id);
  hitThisTurn.delete(tpl.id);
  log(`снято: шаблон ${tpl.id}`);
}

// ══════════════════════════════════════════════════════════
//  ЭФФЕКТЫ «ПОКА ВНУТРИ»
// ══════════════════════════════════════════════════════════
const effKey = (tplId, idx) => `${tplId}:${idx}`;

async function reconcileEffects(t, pos = null) {
  const a = t?.actor;
  if (!a) return;

  const mine = a.effects.filter(e => e.flags?.world?.[F]?.tpl);
  const want = [];
  for (const tpl of activeTemplates()) {
    const def = defOf(tpl);
    if (!def?.effects?.length) continue;
    if (isExcluded(tpl, t)) continue;
    def.effects.forEach((spec, idx) => {
      if (!inArea(tpl, t, !!spec.full, pos)) return;
      if (spec.condition && !spec.condition(tpl, t)) return;
      want.push({ key: effKey(tpl.id, idx), tplId: tpl.id, idx, spec });
    });
  }

  const keep = new Set(want.map(w => w.key));
  const have = new Set(mine.map(e => effKey(e.flags.world[F].tpl, e.flags.world[F].idx)));

  const toDel = mine.filter(e => !keep.has(effKey(e.flags.world[F].tpl, e.flags.world[F].idx))).map(e => e.id);
  const toAdd = want.filter(w => !have.has(w.key)).map(w => ({
    ...w.spec.data,
    flags: { ...(w.spec.data.flags ?? {}), world: { [F]: { tpl: w.tplId, idx: w.idx } } }
  }));

  if (toDel.length) {
    log(`  ${t.name}: снимаю эффекты (${toDel.length}) — вне области`);
    await safe(`снятие эффектов ${t.name}`, a.deleteEmbeddedDocuments("ActiveEffect", toDel));
  }
  if (toAdd.length) {
    log(`  ${t.name}: вешаю эффекты (${toAdd.length}) — внутри области`);
    await safe(`эффекты ${t.name}`, a.createEmbeddedDocuments("ActiveEffect", toAdd));
  }
}

const reconcileAll = async () => { for (const t of canvas.tokens.placeables) await reconcileEffects(t); };

async function crossEffects(t, from, to) {
  const a = t?.actor;
  if (!a) return;
  for (const tpl of activeTemplates()) {
    const def = defOf(tpl);
    if (!def?.effects?.length) continue;
    const excluded = isExcluded(tpl, t);
    for (const [idx, spec] of def.effects.entries()) {
      const key = effKey(tpl.id, idx);
      const mine = a.effects.filter(e => effKey(e.flags?.world?.[F]?.tpl, e.flags?.world?.[F]?.idx) === key);
      const wasIn = from ? inArea(tpl, t, !!spec.full, from) : mine.length > 0;
      const nowIn = !excluded && inArea(tpl, t, !!spec.full, to) && (!spec.condition || spec.condition(tpl, t));
      log(`  ${t.name} / ${def.id}#${idx}: было ${wasIn ? "внутри" : "снаружи"} → стало ${nowIn ? "внутри" : "снаружи"}, эффектов ${mine.length}`);

      if (!nowIn && mine.length) {
        await safe(`снятие ${spec.data.name} с ${t.name}`, a.deleteEmbeddedDocuments("ActiveEffect", mine.map(e => e.id)));
      } else if (!wasIn && nowIn && !mine.length) {
        await safe(`${spec.data.name} на ${t.name}`, a.createEmbeddedDocuments("ActiveEffect", [{
          ...spec.data, flags: { ...(spec.data.flags ?? {}), world: { [F]: { tpl: tpl.id, idx } } }
        }]));
      }
    }
  }
}

async function clearEffects(tplId, t) {
  const a = t.actor; if (!a) return;
  const ids = a.effects.filter(e => e.flags?.world?.[F]?.tpl === tplId).map(e => e.id);
  if (ids.length) await safe(`снятие эффектов ${t.name}`, a.deleteEmbeddedDocuments("ActiveEffect", ids));
}

// ══════════════════════════════════════════════════════════
//  БРОСКИ
// ══════════════════════════════════════════════════════════
// mode: "normal" | "adv" (преимущество) | "dis" (помеха)
const MODE_LABEL = { normal: "обычный", adv: "с преимуществом", dis: "с помехой" };

async function rollSave(actor, ability, dc, mode = "normal") {
  const advantage = mode === "adv", disadvantage = mode === "dis";
  try {
    const rolls = await actor.rollSavingThrow(
      { ability, target: dc, advantage, disadvantage },
      { configure: false }, { create: false });
    const r = Array.isArray(rolls) ? rolls[0] : rolls;
    // Система могла проигнорировать advantage/disadvantage — проверяем по
    // самой формуле: нет двух костей, а режим не обычный → катим сами.
    const twoDice = /2d20/i.test(r?.formula ?? "");
    if (r && typeof r.total === "number" && (mode === "normal" || twoDice)) return r;
    if (r) warn(`система не применила режим «${MODE_LABEL[mode]}» (${r.formula}) — бросаю вручную`);
  } catch (e) { warn("rollSavingThrow не сработал, ручной бросок:", e); }
  const sv = actor.system?.abilities?.[ability]?.save;
  const mod = (typeof sv === "object" ? sv?.value : sv) ?? actor.system?.abilities?.[ability]?.mod ?? 0;
  const die = advantage ? "2d20kh1" : disadvantage ? "2d20kl1" : "1d20";
  return new Roll(`${die} + ${mod}`).evaluate();
}

const rollDamage = (formula, type) => new Roll(`${formula}[${type}]`).evaluate();

const WHEN = { enter: "входит в область", exit: "покидает область",
               turnStart: "начинает ход в области", turnEnd: "заканчивает ход в области" };

// одно событие = ОДНА приватная карточка ГМу. Возвращает true, если
// событие сработало (токен внутри, не исключён).
//
// Со спасброском движок НЕ катит сам: ГМу уходит карточка с именем и
// портретом существа и тремя кнопками — обычный бросок, с помехой, с
// преимуществом. Помеха/преимущество в бою набегают постоянно
// (ослеплён, скован, укрытие, черты), и угадать их движок не может.
// Автобросок возвращается флагом autoSave: true в определении.
async function fireEvent(tpl, def, ev, t, kind) {
  if (!ev || !t?.actor) return false;
  if (isExcluded(tpl, t)) return false;
  if (!inArea(tpl, t, !!ev.full)) return false;
  if (ev.condition && !ev.condition(tpl, t)) return false;

  const st = state(tpl);
  const caster = st.casterUuid ? await safe("кастер", foundry.utils.fromUuid(st.casterUuid)) : null;
  const label = ev.label ?? st.label ?? def.id;
  const color = def.color ?? "#555";
  const when = WHEN[kind];

  // ── спасбросок вручную: карточка с кнопками ──────────────
  if (ev.save && (ev.manualSave ?? def.manualSave ?? MANUAL_SAVE) && !(ev.autoSave ?? def.autoSave)) {
    await askSaveCard({ tpl, def, ev, t, kind, caster, label, color, when });
    return true;
  }

  let html = `<b>${label}</b> — <b>${t.name}</b> ${when}.`;
  const rolls = [];
  let dmgRoll = null, saveRoll = null;

  if (ev.save) {
    saveRoll = await rollSave(t.actor, ev.save, st.dc);
    const ok = saveRoll.total >= st.dc;
    html += `<div class="gh-target ${ok?"gh-good":"gh-bad"}">Спасбросок ${abilLabel(ev.save)} <b>${saveRoll.total}</b> ` +
            `<span style="opacity:.6">(${saveRoll.formula})</span> vs DC ${st.dc} — ` +
            (ok ? `<b style="color:#2e7d32">успех</b>` : `<b style="color:#b71c1c">провал</b>`);
    html += "</div>";
    if (ev.damage) {
      const half = (ev.onSave ?? "none") === "half";
      if (!ok)        dmgRoll = await rollDamage(ev.damage, ev.type);
      else if (half)  dmgRoll = await rollDamage(`floor((${ev.damage})/2)`, ev.type);
      if (dmgRoll) html += `: <b>${dmgRoll.total}</b> ${dmgLabel(ev.type)}` +
        `<span style="opacity:.6"> (${ev.damage}${ok && half ? ", половина" : ""})</span>`;
      else html += `, урона нет`;
    }
  } else if (ev.damage) {
    dmgRoll = await rollDamage(ev.damage, ev.type);
    html += `<br>Урон: <b>${dmgRoll.total}</b> ${dmgLabel(ev.type)} ` +
            `<span style="opacity:.6">(${ev.damage}, без спасброска)</span>`;
  }

  let flags = null;
  if (dmgRoll) {
    rolls.push(dmgRoll);
    html += dmgButton(dmgRoll.total, ev.type);
    // подсказок про «выдели токен» не нужно: кнопка бьёт по цели сама
    flags = { world: { [SAVEQ]: {
      done: true, applied: false,
      damageTotal: dmgRoll.total, type: ev.type,
      tokenUuid: t.document.uuid, label, color, kind, when
    } } };
  }

  const parent=await gmCard({ caster, color, html, rolls, damage: !!dmgRoll, flags });
  if (saveRoll) await GMHub.lib("cardUI")?.publishRolls?.(label,[{token:t.document,die:saveRoll,ability:ev.save,dc:st.dc}],null,parent);
  return true;
}

// ══════════════════════════════════════════════════════════
//  СПАСБРОСОК ПО КНОПКЕ
//  Всё нужное для броска лежит во флагах самого сообщения, поэтому
//  кнопки работают и после F5, и через час: состояние не в памяти.
//  Обработчик кликов — в registerHooks (renderChatMessage), то есть
//  тоже в модуле, а не в макросе.
// ══════════════════════════════════════════════════════════
async function askSaveCard({ tpl, def, ev, t, kind, caster, label, color, when }) {
  const st = state(tpl);
  const img = t.document.texture?.src ?? t.actor?.img ?? "";
  const half = (ev.onSave ?? "none") === "half";

  const head =
    `<div style="display:flex;align-items:center;gap:8px">
       ${img ? `<img src="${img}" width="40" height="40" style="border:none;object-fit:contain;flex:none">` : ""}
       <div style="flex:1;line-height:1.25">
         <b>${t.name}</b> ${when}<br>
         <span style="opacity:.75;font-size:.9em">${label}</span>
       </div>
     </div>
     <div style="margin-top:4px">Спасбросок <b>${abilLabel(ev.save)}</b> против <b>DC ${st.dc}</b>` +
    (ev.damage ? ` — ${half ? "успех: половина от" : "провал:"} <b>${ev.damage}</b> ${dmgLabel(ev.type)}` : "") + `.</div>`;

  const btn = (mode, icon, text) =>
    `<button type="button" class="area-save-btn" data-mode="${mode}"
             style="flex:1;min-width:92px;padding:3px 6px;line-height:1.4">
       <i class="${icon}"></i> ${text}</button>`;

  const buttons =
    `<div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap">
       ${btn("normal", "fas fa-dice-d20", "Обычный")}
       ${btn("dis", "fas fa-angle-double-down", "Помеха")}
       ${btn("adv", "fas fa-angle-double-up", "Преимущество")}
     </div>`;

  const data = {
    speaker: speakerFor(caster),
    content: box(color, head + buttons),
    whisper: gmIds(),
    flags: { world: { [SAVEQ]: {
      done: false, kind, color, label,
      tokenUuid: t.document.uuid,
      tplId: tpl.id, sceneId: tpl.parent?.id ?? canvas.scene?.id,
      casterUuid: st.casterUuid ?? null,
      save: ev.save, dc: st.dc,
      damage: ev.damage ?? null, type: ev.type ?? null, onSave: ev.onSave ?? "none",
      when
    } } }
  };
  try { ChatMessage.applyRollMode(data, CONST.DICE_ROLL_MODES.PRIVATE); } catch (_) {}
  if (!data.whisper?.length) data.whisper = gmIds();
  log(`запрос спасброска: ${t.name} / ${def.id} / ${kind}`);
  return safe("карточка спасброска", ChatMessage.create(data));
}

// Кнопка «Нанести урон» в карточке результата: применяет урон прямо к
// актору цели (сопротивления и иммунитеты dnd5e учтёт сам), выделять
// токен не нужно.
function dmgButton(total, type) {
  return `<div style="margin-top:6px">
      <button type="button" class="area-dmg-btn" data-mult="1"
              style="width:100%;padding:3px 6px;line-height:1.4">
        <i class="fas fa-heart-crack"></i> Нанести урон <b>${total}</b> ${dmgLabel(type)}
      </button>
    </div>`;
}

async function applyDamageFromCard(msg,factor=1) {
  if (!game.user.isGM || game.users.activeGM?.id!==game.user.id) return;
  const d = msg.flags?.world?.[SAVEQ];
  if (!d || d.applied || !d.damageTotal) return;
  if (resolving.has(`${msg.id}:dmg`)) return;
  resolving.add(`${msg.id}:dmg`);
  try {
    const tokDoc = await safe("токен", foundry.utils.fromUuid(d.tokenUuid));
    const actor = tokDoc?.actor;
    if (!actor) { warn("цель урона пропала:", d.tokenUuid); return; }

    const before = actor.system?.attributes?.hp?.value ?? null;
    const value=GMHub.lib("cardUI")?.amount(d.damageTotal,factor)??d.damageTotal;
    // Повтор числом обошёл бы защиты цели и мог бы задвоить частично выполненное применение.
    if (value) await actor.applyDamage([{value,type:d.type}]);

    const hp = actor.system?.attributes?.hp ?? {};
    const line = `<div style="margin-top:6px;color:#b71c1c">
        Урон применён: <b>${value}</b> ${dmgLabel(d.type)}` +
      (before !== null ? ` · ПЗ ${before} → <b>${hp.value ?? "?"}</b>/${hp.max ?? "?"}` : "") + `</div>`;

    await safe("отметка урона", msg.update({
      content: String(msg.content).replace(/<div style="margin-top:6px">\s*<button[\s\S]*?<\/button>\s*<\/div>/, line),
      [`flags.world.${SAVEQ}.applied`]: true
    }));
    log(`урон применён: ${tokDoc.name} −${value} ${d.type}`);
  } catch (e) {
    err("кнопка урона упала:", e);
  } finally {
    resolving.delete(`${msg.id}:dmg`);
  }
}

// Клик по кнопке режима: бросаем спасбросок и показываем результат в той
// же карточке — вместе с кнопкой «Нанести урон».
async function acceptSave(msg,q,die) {
  const d=msg.flags?.world?.[SAVEQ];
  if (!d || d.done || d.tokenUuid!==q.token || d.save!==q.ability || d.dc!==q.dc ||
      d.waiting?.user!==q.user || d.waiting?.mode!==q.mode) return false;
  return resolveSaveCard(msg,q.mode,die);
}
async function resolveSaveCard(msg, mode, answered=null) {
  if (!game.user.isGM || game.users.activeGM?.id!==game.user.id || !msg.author?.isGM) return;
  const d = msg.flags?.world?.[SAVEQ];
  if (!d || d.done) return;
  if (resolving.has(msg.id)) return;
  resolving.add(msg.id);
  try {
    const tokDoc = await safe("токен", foundry.utils.fromUuid(d.tokenUuid));
    const actor = tokDoc?.actor;
    if (!actor) {
      warn("цель спасброска пропала:", d.tokenUuid);
      await safe("пометка", msg.update({ content: msg.content + `<div style="color:#b71c1c">Цель пропала со сцены.</div>` }));
      return;
    }

    const saves=GMHub.lib("spellCards").saves;
    const owner=saves.owner(actor);
    if (!answered && owner && !d.waiting) {
      const q={kind:"area",user:owner.id,actor:actor.uuid,token:d.tokenUuid,mode,ability:d.save,dc:d.dc};
      await msg.setFlag("world",SAVEQ+".waiting",q);
      try {
        if (!await saves.ask(msg,q,"Спасбросок в области",tokDoc.name)) throw Error("Нет карточки спаса.");
      } catch (error) {
        await msg.unsetFlag("world",SAVEQ+".waiting");
        throw error;
      }
      return;
    }
    if (!answered && d.waiting) return;
    const saveRoll = answered ?? await saves.roll(actor,d.save,d.dc,mode);
    if (!saveRoll) return;
    const ok = saveRoll.total >= d.dc;
    const half = (d.onSave ?? "none") === "half";
    let dmgRoll = null;
    if (d.damage) {
      if (!ok)       dmgRoll = await rollDamage(d.damage, d.type);
      else if (half) dmgRoll = await rollDamage(`floor((${d.damage})/2)`, d.type);
    }

    // карточка запроса → карточка результата, кнопки исчезают
    const resultHtml =
      `<div style="display:flex;align-items:center;gap:8px">
         ${tokDoc.texture?.src ? `<img src="${tokDoc.texture.src}" width="40" height="40" style="border:none;object-fit:contain;flex:none">` : ""}
         <div style="flex:1;line-height:1.25">
           <b>${tokDoc.name}</b> ${d.when}<br>
           <span style="opacity:.75;font-size:.9em">${d.label}</span>
         </div>
       </div>
       <div class="gh-target ${ok?"gh-good":"gh-bad"}">Спасбросок ${abilLabel(d.save)} <b>${saveRoll.total}</b>
         <span style="opacity:.6">(${saveRoll.formula}, ${MODE_LABEL[mode] ?? mode})</span> vs DC ${d.dc} —
         ${ok ? '<b style="color:#2e7d32">успех</b>' : '<b style="color:#b71c1c">провал</b>'}` +
      (d.damage
        ? (dmgRoll ? `: <b>${dmgRoll.total}</b> ${dmgLabel(d.type)}<span style="opacity:.6"> (${d.damage}${ok && half ? ", половина" : ""})</span>`
                   : ", урона нет")
        : "") + `</div>`;

    const rolls = dmgRoll ? [saveRoll, dmgRoll] : [saveRoll];
    await msg.update({
      content: box(d.color ?? "#555", resultHtml + (dmgRoll ? dmgButton(dmgRoll.total, d.type) : "")),
      rolls,
      flags: { dnd5e: dmgRoll ? { roll: { type: "damage" } } : {} },
      [`flags.world.${SAVEQ}.done`]: true,
      [`flags.world.${SAVEQ}.mode`]: mode,
      [`flags.world.${SAVEQ}.applied`]: false,
      [`flags.world.${SAVEQ}.damageTotal`]: dmgRoll?.total ?? 0
    });

    if (!answered) await GMHub.lib("cardUI")?.publishRolls?.(d.label,[{token:tokDoc,die:saveRoll,ability:d.save,dc:d.dc}],null,msg);
    log(`спасбросок ${tokDoc.name}: ${saveRoll.total} (${MODE_LABEL[mode]}) vs ${d.dc} → ${ok ? "успех" : "провал"}${dmgRoll ? `, урон ${dmgRoll.total}` : ""}`);
    return true;
  } catch (e) {
    err("бросок по кнопке упал:", e);
  } finally {
    resolving.delete(msg.id);
  }
}

// ══════════════════════════════════════════════════════════
//  ВХОД / ВЫХОД
// ══════════════════════════════════════════════════════════
// cause — отчего пересчитываем: "token" двигался сам токен, "template"
// подъехала область, "spawn" токен только что появился. RAW-события с
// selfMoveOnly срабатывают лишь на "token".
async function scanToken(tpl, def, t, { fireEnter = true, pos = null, cause = "token" } = {}) {
  if (!t?.actor) return;
  const set = insideMap.get(tpl.id) ?? insideMap.set(tpl.id, new Set()).get(tpl.id);
  const was = set.has(t.id);
  const now = inArea(tpl, t, false, pos);

  if (now && !was) {
    set.add(t.id);
    log(`  ${t.name} ВОШЁЛ в ${def.id} (${cause})`);
    const enterEv = evOf(tpl, def, "enter");
    if (fireEnter && enterEv && !isExcluded(tpl, t)) {
      if (enterEv.selfMoveOnly && cause !== "token") {
        log(`  ${t.name}: область подъехала сама (${cause}) — по RAW это не вход, урона нет`);
      } else {
        const once = enterEv.oncePerTurn ?? true;
        const hit = hitThisTurn.get(tpl.id) ?? hitThisTurn.set(tpl.id, new Set()).get(tpl.id);
        if (!once || !hit.has(t.id)) { hit.add(t.id); await fireEvent(tpl, def, enterEv, t, "enter"); }
        else log(`  ${t.name}: уже получал в этот ход — пропуск`);
      }
    }
  } else if (!now && was) {
    set.delete(t.id);
    log(`  ${t.name} ВЫШЕЛ из ${def.id}`);
    const exitEv = evOf(tpl, def, "exit");
    if (exitEv) await fireEvent(tpl, def, exitEv, t, "exit");
  }
}

async function scanAll(tpl, opts) {
  const def = defOf(tpl); if (!def) return;
  for (const t of canvas.tokens.placeables) await scanToken(tpl, def, t, opts);
  await reconcileAll();
}

// ══════════════════════════════════════════════════════════
//  ХУКИ (только ГМ)
// ══════════════════════════════════════════════════════════
function registerHooks() {
  // кнопки «Обычный / Помеха / Преимущество» на карточке спасброска.
  // Вешаем на каждый рендер сообщения: карточка переживает F5, и кнопки
  // после перезагрузки остаются рабочими.
  Hooks.on("renderChatMessageHTML", (msg, html) => {
    try {
      const d = msg.flags?.world?.[SAVEQ];
      if (!d) return;
      const root = html?.[0] ?? html;
      if (!root?.querySelectorAll) return;

      const view=GMHub.lib("cardUI");
      view?.skin(root.querySelector(".message-content")??root);
      if (!game.user.isGM || game.users.activeGM?.id!==game.user.id) return;
      if (!d.done && d.waiting) {
        for (const btn of root.querySelectorAll("button.area-save-btn")) btn.disabled=true;
        const info=document.createElement("div");
        info.textContent="Ждём спасбросок · "+(game.users.get(d.waiting.user)?.name??"игрок");
        (root.querySelector(".message-content")??root).append(info);
      }
      if (!d.done && !d.waiting) for (const btn of root.querySelectorAll("button.area-save-btn")) {
        btn.addEventListener("click", async (ev) => {
          ev.preventDefault();
          for (const b of root.querySelectorAll("button.area-save-btn")) b.disabled = true;
          await resolveSaveCard(msg, ev.currentTarget.dataset.mode ?? "normal");
          if (!msg.flags.world[SAVEQ].done && !msg.flags.world[SAVEQ].waiting)
            for (const b of root.querySelectorAll("button.area-save-btn")) b.disabled=false;
        });
      }

      if (!d.applied) for (const btn of root.querySelectorAll("button.area-dmg-btn")) {
        if (view && d.damageTotal) {
          const slot=document.createElement("div");
          btn.parentElement.before(slot);
          view.controls(root,slot,0,[{type:d.type,value:d.damageTotal,dice:view.details(msg.rolls?.[1])||d.damage}]);
          btn.textContent="Подтвердить урон";
        }
        btn.addEventListener("click", async (ev) => {
          ev.preventDefault();
          ev.currentTarget.disabled = true;
          await applyDamageFromCard(msg,view?.pick(root,0,d.type));
        });
      }
    } catch (e) { warn("кнопки спасброска:", e); }
  });

  // Обрабатываем только игровые области со своим определением или источником dnd5e.
  Hooks.on("createRegion", async (region, options, userId) => {
    const doc = asArea(region);
    if (!doc) return;
    if (game.users.activeGM?.id !== game.user.id || doc.parent?.id !== canvas.scene?.id || state(doc)?.active) return;
    if (!initOf(doc) && !doc.flags?.dnd5e?.origin) return;
    const def = await matchDef(doc);
    if (!def) return;
    log(`шаблон ${def.id} от ${game.users.get(userId)?.name}:`, doc.id);
    await activate(doc, def, initOf(doc) ?? {});
  });

  Hooks.on("deleteRegion", async (region) => {
    const doc = asArea(region);
    if (!doc) return;
    if (game.users.activeGM?.id !== game.user.id || !state(doc)?.active) return;
    await deactivate(doc, doc.parent ?? canvas.scene);
  });

  Hooks.on("updateRegion", async (region, changed) => {
    const doc = asArea(region);
    if (!doc || doc.parent.id !== canvas.scene?.id || !("shapes" in changed)) return;
    if (game.users.activeGM?.id !== game.user.id || !state(doc)?.active) return;

    const def = defOf(doc), st = state(doc);
    const light = st.lightId && doc.parent.lights.get(st.lightId);
    if (light) await safe("перенос света", light.update({ x: doc.x, y: doc.y, "config.dim": doc.distance, "config.bright": doc.distance }));
    // аура: анимация прицеплена к токену и едет сама — перезапуск только при смене размера
    if (!st.anchor || !def?.attach) {
      if (typeof Sequencer !== "undefined") Sequencer.EffectManager.endEffects({ name: `area-${doc.id}` });
      if (def) await playAnim(def, doc);
    }
    // двигалась ОБЛАСТЬ: для событий с selfMoveOnly это не вход (RAW)
    await scanAll(doc, { cause: "template" });
  });

  Hooks.on("preUpdateToken", (doc, changed) => {
    if (game.users.activeGM?.id !== game.user.id) return;
    if (!("x" in changed) && !("y" in changed) && !("width" in changed) && !("height" in changed) && !("elevation" in changed)) return;
    moveFrom.set(doc.id, { x: doc.x, y: doc.y, elevation: doc.elevation, width: doc.width, height: doc.height });
  });

  Hooks.on("updateToken", async (doc, changed) => {
    if (game.users.activeGM?.id !== game.user.id || doc.parent?.id !== canvas.scene?.id) return;
    if (!("x" in changed) && !("y" in changed) && !("width" in changed) && !("height" in changed) && !("elevation" in changed)) return;
    const t = canvas.tokens.get(doc.id); if (!t) return;

    const from = moveFrom.get(doc.id) ?? null;
    moveFrom.delete(doc.id);
    const to = posFrom(doc, changed);
    log(`движение ${t.name}: (${from ? `${Math.round(from.x)},${Math.round(from.y)}` : "?"}) → (${Math.round(to.x)},${Math.round(to.y)})`);

    // якорь ауры сдвинулся → шаблон за ним. Входы/эффекты для остальных
    // считает updateRegion по новой позиции шаблона.
    for (const tpl of activeTemplates()) {
      if (state(tpl).anchor !== doc.id) continue;
      const c = tokenCenter(doc, to);
      if (Math.abs(c.x - tpl.x) > 0.5 || Math.abs(c.y - tpl.y) > 0.5) {
        log(`  аура ${tpl.id} едет за ${t.name}`);
        await safe("шаблон за якорем", tpl.update({ x: c.x, y: c.y }));
      }
    }

    // двигался САМ токен — полноценный вход
    for (const tpl of activeTemplates()) { const def = defOf(tpl); if (def) await scanToken(tpl, def, t, { pos: to, cause: "token" }); }
    await crossEffects(t, from, to);

    setTimeout(async () => {
      const tok = canvas.tokens.get(doc.id);
      if (!tok) return;
      log(`повторная сверка ${tok.name} @ (${Math.round(tok.document.x)},${Math.round(tok.document.y)})`);
      await reconcileEffects(tok);
    }, 700);
  });

  Hooks.on("createToken", async (doc) => {
    if (game.users.activeGM?.id !== game.user.id || doc.parent?.id !== canvas.scene?.id) return;
    const t = canvas.tokens.get(doc.id); if (!t) return;
    for (const tpl of activeTemplates()) { const def = defOf(tpl); if (def) await scanToken(tpl, def, t, { cause: "spawn" }); }
    await reconcileEffects(t);
  });

  // якорь ауры убрали со сцены — аура кончается
  Hooks.on("deleteToken", async (doc) => {
    if (game.users.activeGM?.id !== game.user.id) return;
    for (const tpl of activeTemplates(doc.parent)) {
      if (state(tpl).anchor !== doc.id) continue;
      log(`якорь ${doc.name} удалён → снимаю ${tpl.id}`);
      await safe("удаление шаблона", tpl.delete());
    }
  });

  Hooks.on("updateCombat", async (combat, changed) => {
    if (game.users.activeGM?.id !== game.user.id) return;
    if (!("turn" in changed) && !("round" in changed)) return;
    if (!combat.started) return;

    const key = `${combat.round}:${combat.turn}`;
    if (lastKey.get(combat.id) === key) return;
    lastKey.set(combat.id, key);

    const endedId = lastCombatant.get(combat.id) ?? combat.previous?.combatantId ?? null;
    const curC = combat.combatant;
    lastCombatant.set(combat.id, curC?.id ?? null);

    const tpls = activeTemplates();
    if (!tpls.length) return;

    const endedC = endedId ? combat.combatants.get(endedId) : null;
    const endedT = endedC && !endedC.isDefeated ? canvas.tokens.get(endedC.tokenId) : null;
    const curT   = curC && !curC.isDefeated ? canvas.tokens.get(curC.tokenId) : null;
    log(`смена хода → ${key}; закончил: ${endedT?.name ?? "—"}, начал: ${curT?.name ?? "—"}; областей: ${tpls.length}`);

    for (const tpl of tpls) {
      const def = defOf(tpl), st = state(tpl);
      if (!def) continue;
      const hit = new Set();
      hitThisTurn.set(tpl.id, hit);

      if (def.durationRounds && st.startRound !== null && combat.round - st.startRound >= def.durationRounds) {
        log(`таймер истёк → ${tpl.id}`);
        await safe("удаление шаблона", tpl.delete());
        continue;
      }
      if (st.startRound === null) await safe("startRound", tpl.setFlag("world", `${F}.startRound`, combat.round));

      if (endedT) await fireEvent(tpl, def, evOf(tpl, def, "turnEnd"), endedT, "turnEnd");
      if (curT) {
        const fired = await fireEvent(tpl, def, evOf(tpl, def, "turnStart"), curT, "turnStart");
        if (fired && def.sharedTurn) hit.add(curT.id);     // вход в этот же ход урона уже не даст
      }
      await scanAll(tpl, { fireEnter: false });
    }
  });

  // страховка: dnd5e/MIDI обычно сами снимают шаблон при потере концентрации
  Hooks.on("deleteActiveEffect", async (effect) => {
    if (game.users.activeGM?.id !== game.user.id || !effect.statuses?.has("concentrating")) return;
    for (const tpl of activeTemplates()) {
      if (state(tpl).casterUuid !== effect.parent?.uuid) continue;
      const item = await originItem(tpl);
      if (item && effect.origin && !effect.origin.includes(item.id)) continue;
      if (!canvas.scene.regions.get(tpl.id)) continue;
      log(`концентрация спала → ${tpl.id}`);
      await safe("удаление шаблона", tpl.delete());
    }
  });

  Hooks.on("combatStart", (c) => lastCombatant.set(c.id, c.combatant?.id ?? null));
  Hooks.on("deleteCombat", (c) => { lastCombatant.delete(c.id); lastKey.delete(c.id); });

  Hooks.on("canvasReady", async () => {
    if (game.users.activeGM?.id !== game.user.id) return;
    insideMap.clear();
    for (const tpl of activeTemplates()) {
      insideMap.set(tpl.id, new Set());
      refreshTemplate(tpl.id);                       // круги скрытых аур — снова спрятать
      await scanAll(tpl, { fireEnter: false });
    }
    if (game.combat) lastCombatant.set(game.combat.id, game.combat.combatant?.id ?? null);
  });
}

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ
// ══════════════════════════════════════════════════════════
GMHub.register({
  name: "areas",
  gm: {
    // Настроить область конкретного каста (апкаст, DC, подпись, исключения).
    configure: async ({ templateId, sceneId, defId, over, dc, label, exclude } = {}) => {
      try {
        const scene = sceneId ? game.scenes.get(sceneId) : canvas.scene;
        if (!scene) throw Error("Сцена области недоступна");
        if (scene.id !== canvas.scene?.id) { warn("Откройте сцену области у активного ГМа"); return false; }
        const tpl = asArea(scene?.regions.get(templateId));
        if (!tpl) { warn("configure: шаблон не найден", templateId); return false; }
        const def = (defId && registry.get(defId)) || defOf(tpl) || await matchDef(tpl);
        if (!def) { warn("configure: определение не найдено"); return false; }

        if (activating.has(tpl.id)) await activating.get(tpl.id);
        if (!state(tpl)?.active) {
          await activate(tpl, def, { ...(initOf(tpl) ?? {}), over, dc, label, exclude });
          return true;
        }
        const upd = {};
        if (over    !== undefined) upd[`${F}.over`]    = over;
        if (dc      !== undefined) upd[`${F}.dc`]      = dc;
        if (label   !== undefined) upd[`${F}.label`]   = label;
        if (exclude !== undefined) upd[`${F}.exclude`] = [...new Set(exclude)];
        if (state(tpl).def !== def.id) upd[`${F}.def`] = def.id;
        if (Object.keys(upd).length) await tpl.update({ flags: { world: foundry.utils.expandObject(upd) } });
        if (exclude !== undefined) await reconcileAll();
        const caster = state(tpl).casterUuid ? await foundry.utils.fromUuid(state(tpl).casterUuid) : null;
        await gmCard({ caster, color: def.color ?? "#555",
          html: `<b>${label ?? state(tpl).label ?? def.id}</b> — параметры каста обновлены.<br>` + summary(tpl, def) });
        log("configure → обновлено:", tpl.id, upd);
        return true;
      } catch (e) { err("configure упал:", e); return false; }
    },

    // Создать шаблон за игрока, у которого нет права на шаблоны.
    // data — обычные данные MeasuredTemplate (с flags.world.areaInit).
    place: async ({ sceneId, data } = {}) => {
      try {
        const scene = sceneId ? game.scenes.get(sceneId) : canvas.scene;
        if (!scene) throw Error("Сцена области недоступна");
        if (scene.id !== canvas.scene?.id) {
          warn("Для ведения ауры активный ГМ должен открыть сцену игрока");
          return null;
        }
        const [d] = await scene.createEmbeddedDocuments("Region", [circleRegion(scene, data)]);
        return d?.id ?? null;
      } catch (e) { err("place упал:", e); return null; }
    },

    // Показать/снова спрятать круг скрытой области (отладка).
    reveal: async (templateId, sceneId, on = true) => {
      const scene = sceneId ? game.scenes.get(sceneId) : canvas.scene;
        if (!scene) throw Error("Сцена области недоступна");
      const tpl = asArea(scene?.regions.get(templateId));
      if (!tpl) { warn("reveal: шаблон не найден", templateId); return false; }
      if (!state(tpl)?.active) return false;
      await safe("reveal", tpl.setFlag("world", `${F}.reveal`, !!on));
      refreshTemplate(tpl.id);
      log(`круг ${on ? "показан" : "скрыт"}:`, tpl.id);
      return true;
    },

    dispel: async (templateId, sceneId) => {
      const scene = sceneId ? game.scenes.get(sceneId) : canvas.scene;
        if (!scene) throw Error("Сцена области недоступна");
      const tpl = asArea(scene?.regions.get(templateId));
      if (!tpl || (!state(tpl)?.active && !initOf(tpl))) return false;
      await tpl.delete();
      return true;
    }
  },
  local: {
    acceptSave,
    register: (def) => { if (!def?.id) return false; registry.set(def.id, def); log("определение добавлено:", def.id); return true; },
    version: () => VERSION,
    defs: () => [...registry.keys()],
    sync: async (t) => { t ? await reconcileEffects(t) : await reconcileAll(); return true; },
    list: () => activeTemplates().map(t => ({ id: t.id, ...state(t), inside: [...(insideMap.get(t.id) ?? [])].map(id => canvas.tokens.get(id)?.name) })),
    fire: async (kind = "turnEnd", t = canvas.tokens.controlled[0], templateId = activeTemplates()[0]?.id) => {
      const tpl = asArea(canvas.scene.regions.get(templateId)), def = tpl && defOf(tpl);
      if (!tpl || !def || !t) return warn("нужен активный шаблон и выделенный токен");
      await fireEvent(tpl, def, evOf(tpl, def, kind), t, kind);
    },
    adopt: async (templateId = canvas.regions.controlled[0]?.id, defId, extra) => {
      const tpl = asArea(canvas.scene.regions.get(templateId));
      if (!tpl) return warn("шаблон не найден");
      const def = defId ? registry.get(defId) : await matchDef(tpl);
      if (!def) return warn("определение не найдено");
      await activate(tpl, def, extra ?? initOf(tpl) ?? {});
    }
  },
  onReady: () => {
    if (!game.user.isGM) return console.log(PFX, `v${VERSION} — не ГМ, спит.`);
    registerHooks();
    // сцена могла отрисоваться до ready — спрятать круги уже стоящих аур
    for (const tpl of activeTemplates()) refreshTemplate(tpl.id);
    if (game.combat) lastCombatant.set(game.combat.id, game.combat.combatant?.id ?? null);
    console.log(PFX, `v${VERSION} готов. Определений: ${[...registry.keys()].join(", ")}.`);
  }
});
