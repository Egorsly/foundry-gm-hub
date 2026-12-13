// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "styles"
//  Боевые стили D&D 5e (2014 PHB + Tasha's/XGE) — автоматизация
//
//  ЗАМЕНЯЕТ ОТДЕЛЬНЫЙ gwf.js. Если ставил его раньше — удали файл
//  и убери его путь из "esmodules" в module.json.
//
//  ПРИНЦИП
//  Один реестр STYLES (как OPS в actors.js): чтобы добавить стиль,
//  дописываешь одну запись, остальной код не трогаешь. Каждый стиль
//  объявляет, на какой бросок он вешается ("attack" | "damage"),
//  и сам решает, применяться ему или нет.
//
//  Вклейка идёт ДО броска — хуки dnd5e.preRollAttack /
//  dnd5e.preRollDamage. Поэтому Dice So Nice честно показывает
//  перебросы, MIDI получает уже правильный итог, а критические
//  удвоенные кости наследуют модификаторы (RAW).
//
//  ПОЧЕМУ МОДУЛЬ, А НЕ МАКРОС
//  Бросок происходит на клиенте атакующего. Хук из макроса живёт
//  только у того, кто макрос запускал. Ту грабку уже проходили.
//
//  ЧТО АВТОМАТИЗИРОВАНО
//    greatWeapon  Сражение большим оружием — переброс 1 и 2 (ro<3)
//    dueling      Дуэлянт                  — +2 к урону одноручным
//    twoWeapon    Сражение двумя оружиями  — мод. характеристики в offhand-урон
//    archery      Стрельба                 — +2 к атаке дальнобойным
//    thrown       Метательное оружие       — +2 к урону метанием
//    unarmed      Безоружный бой           — безоружный удар d6 / d8
//
//  ЧТО НАМЕРЕННО НЕ АВТОМАТИЗИРОВАНО (см. хвост файла)
//    Оборона, Слепой бой  — чистые Active Effect'ы, код не нужен
//    Защита, Перехват     — реакции: это workflow MIDI, отдельная задача
//    Превосходная техника, Благословенный/Друидический воин — выдача
//                           предметов и заклинаний, автоматизировать нечего
//
//  КОМУ ПРИМЕНЯЕТСЯ (любое из двух):
//    1) у актора есть предмет с подходящим названием (рус./англ.);
//    2) флаг  flags.gm-hub.fs.<id>  = 1
//       (Active Effect: `flags.gm-hub.fs.dueling` | Override | 1)
//    Точечно выключить:  flags.gm-hub.fsOff.<id> = 1
//
//  API:
//    const S = game.modules.get("gm-hub").api.mod("styles");
//    S.list();                        // все стили реестра
//    await S.of(actorUuid);           // какие стили нашлись у актора
//    await S.explain(itemUuid, "twoHanded");   // диагностика
//    S.setEnabled(false);             // глобальный выключатель
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/styles |", ...a);

// ─── глобальные настройки ─────────────────────────────────
const REROLL = "ro<3";   // Foundry: `<` строгое → перебрасываются 1 и 2

// Если режим хвата (attackMode) определить не удалось:
const UNKNOWN_MODE_TWOHANDED_OK = true;  // «Большое оружие» на универсальном
const UNKNOWN_MODE_ONEHANDED_OK = true;  // «Дуэлянт» на универсальном

// «Стрельба» на метательном рукопашном оружии (кинжал, топорик).
// RAW стиль требует ДАЛЬНОБОЙНОГО оружия — по умолчанию выключено.
const ARCHERY_ALLOW_THROWN = false;

// Резервный путь для «Большого оружия»: правка уже брошенных костей
// в хуке MIDI. Включай ТОЛЬКО если в консоли нет строки
// «перехвачен бросок урона». Оба пути безопасно уживаются.
const FALLBACK_POST_ROLL = false;

// Подписывать в карточке, какие стили сработали
const TAG_FLAVOR = true;

// СТРОГИЙ РЕЖИМ: опознавать стили ТОЛЬКО по флагам flags.gm-hub.fs.<id>,
// названия предметов игнорировать. Включай, если аудит нашёл ложные
// срабатывания по названиям (черты вроде «Мастер большого оружия»).
const STRICT_FLAGS_ONLY = false;

// Названия безоружного удара (для стиля «Безоружный бой»)
const UNARMED_NAMES = /(unarmed\s*strike|безоружн\w*\s+(удар|атак))/i;

let enabled = true;

// ══════════════════════════════════════════════════════════
//  ОБЩИЕ ХЕЛПЕРЫ
// ══════════════════════════════════════════════════════════

/** Свойство оружия: Set (v4), массив или объект — все варианты */
function hasProp(item, key) {
  const p = item?.system?.properties;
  if (!p) return false;
  if (p instanceof Set) return p.has(key);
  if (Array.isArray(p)) return p.includes(key);
  return !!(p[key]?.value ?? p[key]);
}

/** "melee" | "ranged" | null */
function attackKind(item, activity) {
  const t =
    activity?.attack?.type?.value ??
    activity?.attackType ??
    item?.system?.actionType;
  if (t === "melee" || t === "mwak") return "melee";
  if (t === "ranged" || t === "rwak") return "ranged";
  const wt = item?.system?.type?.value ?? "";
  if (/M$/.test(wt)) return "melee";
  if (/R$/.test(wt)) return "ranged";
  return null;
}

/** Категория оружия — дальнобойное (simpleR/martialR)? */
function isRangedWeaponType(item) {
  return /R$/.test(item?.system?.type?.value ?? "");
}

/** Режим хвата: oneHanded | twoHanded | offhand | thrown | thrown-offhand | null */
function getAttackMode(config, dialog, message, activity) {
  return (
    config?.attackMode ??
    config?.rolls?.[0]?.options?.attackMode ??
    dialog?.options?.attackMode ??
    message?.data?.flags?.dnd5e?.roll?.attackMode ??
    activity?.attackMode ??
    null
  );
}

/** Носит ли актор щит */
function hasShield(actor) {
  return !!actor?.items?.some(i =>
    i.system?.equipped && (i.system?.type?.value === "shield" || /shield|щит/i.test(i.name)));
}

/** Экипировано ли хоть какое-то оружие (кроме безоружного удара) */
function hasEquippedWeapon(actor) {
  return !!actor?.items?.some(i =>
    i.type === "weapon" && i.system?.equipped && !UNARMED_NAMES.test(i.name ?? ""));
}

// ─── правка формул ────────────────────────────────────────

// (кол-во)d(грани)(модификаторы); флейвор в [] не захватывается
const DIE_RE = /(\d*)d(\d+)((?:[a-z]+[<>=]?\d*)*)/gi;

function addReroll(formula) {
  if (typeof formula !== "string" || !formula) return formula;
  return formula.replace(DIE_RE, (m, n, faces, mods) =>
    /r/i.test(mods) ? m : `${n}d${faces}${mods}${REROLL}`);
}

/** Базовый бросок (урон оружия / сама атака) */
function baseRoll(config, activity, kind) {
  const rolls = config?.rolls ?? [];
  if (!rolls.length) return null;
  if (kind === "damage" && activity?.damage?.includeBase === false) return null;
  return rolls[0];
}

/** Добавить слагаемое, если его там ещё нет */
function pushPart(rollCfg, part) {
  if (!Array.isArray(rollCfg?.parts)) return false;
  if (rollCfg.parts.includes(part)) return false;
  rollCfg.parts.push(part);
  return true;
}

/** Поднять кость безоружного удара до нужных граней */
function patchUnarmed(rollCfg, faces) {
  const parts = rollCfg?.parts;
  if (!Array.isArray(parts) || !parts.length) return false;

  const dieIdx = parts.findIndex(p => typeof p === "string" && /\d*d\d+/.test(p));
  if (dieIdx >= 0) {
    const before = parts[dieIdx];
    parts[dieIdx] = before.replace(/(\d*)d(\d+)/, (m, n, f) =>
      Number(f) < faces ? `${n || 1}d${faces}` : m);
    return parts[dieIdx] !== before;
  }
  // кости нет: базовый урон вида "1 + @mod" → "1d6 + @mod"
  const p0 = String(parts[0] ?? "");
  parts[0] = /^\s*1\b/.test(p0)
    ? p0.replace(/^\s*1\b/, `1d${faces}`)
    : (p0 ? `1d${faces} + ${p0}` : `1d${faces}`);
  return true;
}

// ══════════════════════════════════════════════════════════
//  РЕЕСТР СТИЛЕЙ
//  hook:  "attack" | "damage"
//  apply(ctx) → { ok:true, note } | { ok:false, why }
//  ctx = { actor, item, activity, attackMode, kind, config, roll }
// ══════════════════════════════════════════════════════════
const STYLES = {

  // ── Сражение большим оружием ────────────────────────────
  greatWeapon: {
    label: "Сражение большим оружием",
    names: /(great\s*weapon\s*fighting|сражени[ея]\s+(большим|двуручным)\s+оружием|бой\s+большим\s+оружием)/i,
    hook: "damage",
    apply(ctx) {
      if (ctx.item?.type !== "weapon")   return { ok: false, why: "не оружие" };
      if (ctx.kind !== "melee")          return { ok: false, why: "не рукопашная атака" };
      if (String(ctx.attackMode ?? "").startsWith("thrown"))
                                         return { ok: false, why: "метание" };

      const two = hasProp(ctx.item, "two");
      const ver = hasProp(ctx.item, "ver");
      if (!two && !ver) return { ok: false, why: "нет свойств «двуручное»/«универсальное»" };

      if (!two) {
        if (ctx.attackMode && ctx.attackMode !== "twoHanded")
          return { ok: false, why: `универсальное, хват «${ctx.attackMode}»` };
        if (!ctx.attackMode && !UNKNOWN_MODE_TWOHANDED_OK)
          return { ok: false, why: "универсальное, хват не определён" };
      }

      const r = ctx.roll;
      if (!r) return { ok: false, why: "нет базового урона оружия" };
      let touched = false;
      if (Array.isArray(r.parts)) {
        r.parts = r.parts.map(p => { const np = addReroll(p); if (np !== p) touched = true; return np; });
      }
      if (typeof r.formula === "string") {
        const nf = addReroll(r.formula);
        if (nf !== r.formula) { r.formula = nf; touched = true; }
      }
      return touched
        ? { ok: true, note: `переброс 1 и 2 (${REROLL})` }
        : { ok: false, why: "в формуле нет костей или переброс уже стоит" };
    },
  },

  // ── Дуэлянт ─────────────────────────────────────────────
  dueling: {
    label: "Дуэлянт",
    names: /(dueling|дуэлянт|дуэльн)/i,
    hook: "damage",
    apply(ctx) {
      if (ctx.item?.type !== "weapon") return { ok: false, why: "не оружие" };
      if (ctx.kind !== "melee")        return { ok: false, why: "не рукопашная атака" };
      if (hasProp(ctx.item, "two"))    return { ok: false, why: "двуручное оружие" };
      if (String(ctx.attackMode ?? "").startsWith("thrown"))
                                       return { ok: false, why: "метание" };
      if (ctx.attackMode === "offhand") return { ok: false, why: "вторая рука" };
      if (ctx.attackMode && ctx.attackMode !== "oneHanded")
                                       return { ok: false, why: `хват «${ctx.attackMode}»` };
      if (!ctx.attackMode && !UNKNOWN_MODE_ONEHANDED_OK)
                                       return { ok: false, why: "хват не определён" };

      if (!ctx.roll) return { ok: false, why: "нет базового урона оружия" };
      return pushPart(ctx.roll, "2")
        ? { ok: true, note: "+2 к урону" }
        : { ok: false, why: "бонус уже в формуле" };
    },
  },

  // ── Сражение двумя оружиями ─────────────────────────────
  twoWeapon: {
    label: "Сражение двумя оружиями",
    names: /(two[-\s]*weapon\s*fighting|сражени[ея]\s+двумя\s+оружиями|бой\s+двумя\s+оружиями)/i,
    hook: "damage",
    apply(ctx) {
      if (ctx.attackMode !== "offhand" && ctx.attackMode !== "thrown-offhand")
        return { ok: false, why: "атака не второй рукой" };
      const r = ctx.roll;
      if (!r) return { ok: false, why: "нет базового урона оружия" };

      const joined = (r.parts ?? []).join(" ");
      if (/@mod\b/.test(joined)) return { ok: false, why: "модификатор уже учтён" };

      // предпочитаем @mod из данных броска — он уже посчитан системой
      if (r.data && r.data.mod !== undefined) {
        if (Number(r.data.mod) <= 0) return { ok: false, why: "модификатор ≤ 0" };
        return pushPart(r, "@mod") ? { ok: true, note: "+модификатор характеристики" } : { ok: false, why: "уже есть" };
      }
      const abl = ctx.activity?.ability ?? ctx.item?.system?.ability ?? ctx.item?.abilityMod;
      const mod = ctx.actor?.system?.abilities?.[abl]?.mod;
      if (!(mod > 0)) return { ok: false, why: "модификатор не определён или ≤ 0" };
      return pushPart(r, String(mod))
        ? { ok: true, note: `+${mod} к урону` }
        : { ok: false, why: "уже есть" };
    },
  },

  // ── Стрельба ────────────────────────────────────────────
  archery: {
    label: "Стрельба",
    names: /(archery|стрельб)/i,
    hook: "attack",
    apply(ctx) {
      if (ctx.item?.type !== "weapon") return { ok: false, why: "не оружие" };
      if (ctx.kind !== "ranged")       return { ok: false, why: "не дальнобойная атака" };
      if (!isRangedWeaponType(ctx.item) && !ARCHERY_ALLOW_THROWN)
        return { ok: false, why: "метательное рукопашное оружие (RAW стиль не применяется)" };
      if (!ctx.roll) return { ok: false, why: "нет броска атаки" };
      return pushPart(ctx.roll, "2")
        ? { ok: true, note: "+2 к броску атаки" }
        : { ok: false, why: "бонус уже в формуле" };
    },
  },

  // ── Метательное оружие (Tasha's) ────────────────────────
  thrown: {
    label: "Сражение метательным оружием",
    names: /(thrown\s*weapon\s*fighting|метательн\w*\s+оружи|сражени[ея]\s+метательным)/i,
    hook: "damage",
    apply(ctx) {
      const mode = String(ctx.attackMode ?? "");
      const looksThrown = mode.startsWith("thrown") ||
                          (hasProp(ctx.item, "thr") && ctx.kind === "ranged");
      if (!looksThrown) return { ok: false, why: "атака не метанием" };
      if (!ctx.roll)    return { ok: false, why: "нет базового урона оружия" };
      return pushPart(ctx.roll, "2")
        ? { ok: true, note: "+2 к урону" }
        : { ok: false, why: "бонус уже в формуле" };
    },
  },

  // ── Безоружный бой (Tasha's) ────────────────────────────
  unarmed: {
    label: "Безоружный бой",
    names: /(unarmed\s*fighting|безоружн\w*\s+бой)/i,
    hook: "damage",
    apply(ctx) {
      if (!UNARMED_NAMES.test(ctx.item?.name ?? ""))
        return { ok: false, why: "не безоружный удар" };
      if (!ctx.roll) return { ok: false, why: "нет базового урона" };

      const free = !hasEquippedWeapon(ctx.actor) && !hasShield(ctx.actor);
      const faces = free ? 8 : 6;
      return patchUnarmed(ctx.roll, faces)
        ? { ok: true, note: `урон d${faces}${free ? " (руки свободны)" : ""}` }
        : { ok: false, why: "кость уже не меньше нужной" };
    },
  },
};

// ══════════════════════════════════════════════════════════
//  КАКИЕ СТИЛИ ЕСТЬ У АКТОРА
// ══════════════════════════════════════════════════════════
/**
 * Полное определение с фиксацией ИСТОЧНИКА срабатывания.
 * @returns {Map<string, {via:string, source:string}>}
 *   via: "flag" | "legacy-flag" | "item"
 */
function detect(actor) {
  const found = new Map();
  if (!actor) return found;

  const on  = actor.getFlag?.("gm-hub", "fs")    ?? {};
  const off = actor.getFlag?.("gm-hub", "fsOff") ?? {};

  for (const [id, st] of Object.entries(STYLES)) {
    if (off?.[id]) continue;                       // точечно выключен
    if (on?.[id]) { found.set(id, { via: "flag", source: `flags.gm-hub.fs.${id}` }); continue; }

    // legacy-флаг отдельного подмодуля gwf
    if (id === "greatWeapon" && actor.getFlag?.("gm-hub", "gwf") &&
        !actor.getFlag?.("gm-hub", "gwfOff")) {
      found.set(id, { via: "legacy-flag", source: "flags.gm-hub.gwf" });
      continue;
    }

    if (STRICT_FLAGS_ONLY) continue;

    const hit = actor.items?.find(i => st.names.test(i.name ?? ""));
    if (hit) found.set(id, { via: "item", source: hit.name });
  }
  return found;
}

function actorStyles(actor) {
  return new Set(detect(actor).keys());
}

// ══════════════════════════════════════════════════════════
//  ДИСПЕТЧЕР
// ══════════════════════════════════════════════════════════
function runStyles(hookKind, ctx) {
  const own = actorStyles(ctx.actor);
  if (!own.size) return [];

  const notes = [];
  for (const [id, st] of Object.entries(STYLES)) {
    if (st.hook !== hookKind || !own.has(id)) continue;
    try {
      const v = st.apply(ctx);
      if (v?.ok) {
        notes.push(`${st.label}: ${v.note}`);
        LOG(`✓ ${st.label} → ${ctx.actor.name} / ${ctx.item?.name}: ${v.note}`);
      } else if (v?.why) {
        LOG(`— ${st.label}: пропуск (${v.why})`);
      }
    } catch (err) {
      console.error(`gm-hub/styles | ошибка в стиле «${st.label}»:`, err);
    }
  }
  return notes;
}

function buildCtx(hookKind, config, dialog, message) {
  const activity = config?.subject;
  const item     = activity?.item ?? config?.item;
  const actor    = item?.actor ?? activity?.actor ?? config?.actor;
  if (!actor || !item) return null;
  return {
    actor, item, activity, config,
    attackMode: getAttackMode(config, dialog, message, activity),
    kind: attackKind(item, activity),
    roll: baseRoll(config, activity, hookKind),
  };
}

function tag(message, notes) {
  if (!TAG_FLAVOR || !notes.length || !message?.data) return;
  message.data.flavor = `${message.data.flavor ?? ""} · ${notes.join(" · ")}`.trim();
}

Hooks.on("dnd5e.preRollAttack", (config, dialog, message) => {
  if (!enabled) return;
  try {
    const ctx = buildCtx("attack", config, dialog, message);
    if (ctx) tag(message, runStyles("attack", ctx));
  } catch (err) { console.error("gm-hub/styles | ошибка в preRollAttackV2:", err); }
});

Hooks.on("dnd5e.preRollDamage", (config, dialog, message) => {
  if (!enabled) return;
  try {
    const ctx = buildCtx("damage", config, dialog, message);
    if (!ctx) return;
    LOG(`перехвачен бросок урона: ${ctx.actor.name} / ${ctx.item.name}` +
        ` | хват: ${ctx.attackMode ?? "не определён"} | тип: ${ctx.kind ?? "?"}`);
    tag(message, runStyles("damage", ctx));
  } catch (err) { console.error("gm-hub/styles | ошибка в preRollDamageV2:", err); }
});

// ══════════════════════════════════════════════════════════
//  РЕЗЕРВНЫЙ ПУТЬ (только «Большое оружие»)
//  Правка уже брошенных костей в хуке MIDI.
// ══════════════════════════════════════════════════════════
function isDieTerm(t) {
  return t && typeof t.faces === "number" && Array.isArray(t.results);
}

/** Грани базового урона оружия — чтобы не задеть чужие кости */
function baseDenominations(item) {
  const d = item?.system?.damage ?? {};
  const out = new Set();
  const push = v => { const n = Number(v); if (Number.isFinite(n) && n > 0) out.add(n); };
  push(d.base?.denomination);
  push(d.versatile?.denomination);
  if (typeof d.versatile === "number" || typeof d.versatile === "string") push(d.versatile);
  return out;
}

async function rerollLowDice(roll, allowedFaces) {
  let changed = false;
  for (const term of roll.terms ?? []) {
    if (!isDieTerm(term)) continue;
    if ((term.modifiers ?? []).some(m => /^r/i.test(m))) continue;      // уже перебрасывалась
    if (allowedFaces.size && !allowedFaces.has(term.faces)) continue;   // чужая кость
    for (const res of term.results.filter(r => r.active && !r.rerolled)) {
      if (res.result > 2) continue;
      res.active = false;
      res.rerolled = true;
      const r = await new Roll(`1d${term.faces}`).evaluate();
      term.results.push({ result: r.total, active: true });
      changed = true;
    }
  }
  if (changed) roll._total = Roll.safeEval(roll.result);
  return changed;
}

if (FALLBACK_POST_ROLL) {
  Hooks.on("midi-qol.preDamageRollComplete", async (workflow) => {
    try {
      if (!enabled || !workflow?.damageRolls?.length) return;
      const actor = workflow.actor, item = workflow.item;
      if (!actorStyles(actor).has("greatWeapon")) return;

      const ctx = {
        actor, item, activity: workflow.activity, config: null, roll: null,
        attackMode: workflow.attackMode ?? null,
        kind: attackKind(item, workflow.activity),
      };
      // повторяем проверку условий, но без правки формулы
      const two = hasProp(item, "two"), ver = hasProp(item, "ver");
      if (ctx.kind !== "melee" || (!two && !ver)) return;
      if (!two && ctx.attackMode && ctx.attackMode !== "twoHanded") return;

      const faces = baseDenominations(item);
      let changed = false;
      for (const roll of workflow.damageRolls) changed = (await rerollLowDice(roll, faces)) || changed;
      if (!changed) return;

      const total = workflow.damageRolls.reduce((a, r) => a + (r.total ?? 0), 0);
      if ("damageTotal" in workflow) workflow.damageTotal = total;
      LOG(`резервный путь: перебросил 1/2 у ${actor?.name} (${item?.name}), итог ${total}`);
    } catch (err) { console.error("gm-hub/styles | ошибка в резервном пути:", err); }
  });
}

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ В ХАБЕ
// ══════════════════════════════════════════════════════════
GMHub.register({
  name: "styles",

  local: {
    list: () => Object.fromEntries(
      Object.entries(STYLES).map(([id, s]) => [id, { label: s.label, hook: s.hook }])),

    isEnabled:  () => enabled,
    setEnabled: (v) => {
      enabled = !!v;
      if (game.user.isGM) game.settings.set("gm-hub", "stylesEnabled", enabled).catch(() => {});
      LOG(`боевые стили ${enabled ? "включены" : "выключены"}`);
      return enabled;
    },

    /** Какие стили нашлись у актора и ПОЧЕМУ */
    of: async (actorUuid) => {
      const doc = await foundry.utils.fromUuid(actorUuid);
      const a = doc?.actor ?? doc;
      return [...detect(a)].map(([id, d]) => ({
        id, label: STYLES[id].label, via: d.via, source: d.source,
      }));
    },

    /**
     * Аудит: кто какие стили получил и по какому признаку.
     * Берём токены сцены (ловим несвязанных NPC) + персонажей игроков.
     * @returns {Array<{actor, styles:[{id,label,via,source}]}>}
     */
    audit: () => {
      const seen = new Map();
      for (const t of canvas.tokens?.placeables ?? []) {
        const a = t.actor;
        if (a) seen.set(a.uuid, a);
      }
      for (const a of game.actors ?? []) {
        if (a.type === "character" || a.hasPlayerOwner) seen.set(a.uuid, a);
      }

      const rows = [];
      for (const a of seen.values()) {
        const d = detect(a);
        if (!d.size) continue;
        rows.push({
          actor: a.name,
          uuid: a.uuid,
          styles: [...d].map(([id, x]) => ({ id, label: STYLES[id].label, ...x })),
        });
      }
      rows.sort((x, y) => x.actor.localeCompare(y.actor, "ru"));
      return rows;
    },

    /** Все предметы актора, попавшие под регулярки стилей (в т.ч. лишние) */
    matches: async (actorUuid) => {
      const doc = await foundry.utils.fromUuid(actorUuid);
      const a = doc?.actor ?? doc;
      const out = [];
      for (const i of a?.items ?? []) {
        for (const [id, st] of Object.entries(STYLES)) {
          if (st.names.test(i.name ?? "")) out.push({ item: i.name, type: i.type, style: st.label, id });
        }
      }
      return out;
    },

    /** Диагностика: что сработает для предмета при заданном хвате */
    explain: async (itemUuid, attackMode = null) => {
      const item = await foundry.utils.fromUuid(itemUuid);
      if (!item) return null;
      const activity = item.system?.activities?.contents?.[0];
      const base = {
        actor: item.actor, item, activity, attackMode,
        kind: attackKind(item, activity), config: null,
      };
      const own = actorStyles(item.actor);
      const out = {};
      for (const [id, st] of Object.entries(STYLES)) {
        if (!own.has(id)) { out[st.label] = "нет стиля у актора"; continue; }
        // холостой прогон на копии формулы
        const roll = { parts: ["2d6 + @mod"], data: { mod: 3 } };
        let v;
        try { v = st.apply({ ...base, roll }); } catch (e) { v = { ok: false, why: String(e) }; }
        out[st.label] = v.ok ? `✓ ${v.note} → ${roll.parts.join(" + ")}` : `— ${v.why}`;
      }
      LOG("explain:", item.name, out);
      return out;
    },
  },

  onReady: () => {
    try { enabled = game.settings.get("gm-hub", "stylesEnabled"); } catch {}
    LOG(`готов. Стили ${enabled ? "включены" : "выключены"}: ` +
        Object.values(STYLES).map(s => s.label).join(", ") +
        (FALLBACK_POST_ROLL ? " | резервный путь ВКЛ" : ""));
  },
});

Hooks.once("init", () => {
  try {
    game.settings.register("gm-hub", "stylesEnabled", {
      name: "Боевые стили: автоматизация",
      hint: "Автоматически применять боевые стили (Сражение большим оружием, Дуэлянт, Сражение двумя оружиями, Стрельба, Метательное оружие, Безоружный бой) к броскам атаки и урона.",
      scope: "world",
      config: true,
      type: Boolean,
      default: true,
      onChange: v => { enabled = !!v; LOG(`настройка изменена → ${enabled}`); },
    });
  } catch (err) {
    console.warn("gm-hub/styles | не удалось зарегистрировать настройку:", err);
  }
});

// ══════════════════════════════════════════════════════════
//  СТИЛИ БЕЗ КОДА — делаются Active Effect'ом на самой черте
//
//  Оборона (Defense), +1 КД в доспехах:
//      system.attributes.ac.bonus   | Add | 1
//      (условие «в доспехах» — вручную или через dnd5e-требования)
//
//  Слепой бой (Blind Fighting), слепое зрение 10 футов:
//      ATL.sight.range              | Override | 10
//      ATL.detectionModes           — режим blindsight, radius 10
//      либо просто выставить в прототипе токена
//
//  Защита (Protection) и Перехват (Interception) — реакции:
//      это отдельный workflow MIDI (реакция на атаку по союзнику
//      в 5 футах / на полученный урон). Делается не здесь, а
//      предметом-реакцией с Item Macro. Отдельная задача.
//
//  Превосходная техника, Благословенный воин, Друидический воин —
//      выдача предмета/заклинаний, автоматизировать нечего.
// ══════════════════════════════════════════════════════════
