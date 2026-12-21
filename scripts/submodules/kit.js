// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "kit"  v1.1.1
//
//  Общие функции макросов, которые раньше копировались из файла в файл
//  (pickFile ×9, resolveHit ×4, waitForSaveOutcome ×3, …). Правка здесь
//  доходит до всех макросов сразу.
//
//  Всё — local и в основном СИНХРОННОЕ, поэтому брать через hub.lib(),
//  а не hub.mod() (тот заворачивает каждый метод в Promise):
//
//    const hub = game.modules.get("gm-hub")?.api;
//    const K = hub?.lib("kit");
//    if (!K) return ui.notifications.error("Нужен GM Hub 2.2+ (подмодуль kit)");
//
//  Разделы (номера — docs/PATTERNS.md):
//    токены и кастер ........ §3   tokenFromAny, collectTokens, resolveCaster
//    атака и попадание ...... §2   getAttackRoll, getNaturalD20, resolveHit, isCritHit
//    урон ................... §12  damageRoll, bonusDamage (крит удваивает кости, §49)
//    анимация ............... §19  has, pickFile
//    геометрия .............. §36  reachFt
//    имена .................. §50  nameMatches
//    СЛ ..................... §44  validDC, spellDC
//    эффекты ................ §41–42  createEffect, removeEffects, buildStatusEffect, isImmune
//    спасбросок ............. §33, §39  buildSaveItem, fireSave, waitForSaveOutcome
//    хаб и ГМ ............... §18  hubMod, gmCard
//    bg3-hud ................ §51  eco
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const VERSION = "1.1.1";
const LOG  = (...a) => console.log("gm-hub/kit |", ...a);
const WARN = (...a) => console.warn("gm-hub/kit |", ...a);

// ═══ токены ═══════════════════════════════════════════════
function tokenFromUuid(uuid) {
  try {
    const parts = String(uuid).split(".");
    const i = parts.lastIndexOf("Token");
    const id = i >= 0 ? parts[i + 1] : null;
    return id ? (canvas.tokens.get(id) ?? null) : null;
  } catch (_) { return null; }
}

function tokenFromAny(entry) {
  if (!entry) return null;
  if (entry.document?.documentName === "Token") return entry;
  if (entry.documentName === "Token") return entry.object ?? canvas.tokens.get(entry.id) ?? null;
  const uuid = entry.uuid ?? entry.tokenUuid ?? entry.document?.uuid ?? null;
  if (uuid) { const t = tokenFromUuid(uuid); if (t) return t; }
  const id = entry.id ?? entry._id ?? entry.tokenId ?? null;
  if (id) { const t = canvas.tokens.get(id); if (t) return t; }
  return null;
}

function collectTokens(list) {
  const out = [];
  if (!list) return out;
  const arr = list instanceof Set ? [...list] : Array.isArray(list) ? list : [list];
  for (const e of arr) { const t = tokenFromAny(e); if (t && !out.includes(t)) out.push(t); }
  return out;
}

/**
 * Токен кастера по цепочке §3. Макрос передаёт свои глобалы:
 *   K.resolveCaster({ workflow, args0: args?.[0], token, actor, item })
 * Выделение (controlled[0]) — только в самом конце.
 */
function resolveCaster({ workflow = null, args0 = null, token = null, actor = null, item = null } = {}) {
  let t = null;
  if (workflow) {
    t = tokenFromAny(workflow.token)
     ?? (workflow.tokenId ? canvas.tokens.get(workflow.tokenId) : null)
     ?? (workflow.tokenUuid ? tokenFromUuid(workflow.tokenUuid) : null);
  }
  if (!t && args0?.tokenId) t = canvas.tokens.get(args0.tokenId) ?? null;
  if (!t && args0?.tokenUuid) t = tokenFromUuid(args0.tokenUuid);
  if (!t && token) t = tokenFromAny(token);
  if (!t && actor) t = actor.getActiveTokens?.()?.[0] ?? null;
  if (!t && item?.actor) t = item.actor.getActiveTokens?.()?.[0] ?? null;
  t ??= game.user.character?.getActiveTokens?.()?.[0] ?? null;
  t ??= canvas.tokens.controlled[0] ?? null;
  return t;
}

/** Цели: воркфлоу → args[0] → game.user.targets. Кастер исключается. */
function resolveTargets({ workflow = null, args0 = null, exclude = null } = {}) {
  let list = collectTokens(workflow?.targets);
  if (!list.length) list = collectTokens(args0?.targets);
  if (!list.length) list = [...game.user.targets];
  return exclude ? list.filter(t => t.id !== (exclude.id ?? exclude)) : list;
}

// ═══ атака и попадание (§2) ═══════════════════════════════
function getAttackRoll(wf) {
  return wf?.attackRoll ?? wf?.attackRolls?.[0] ?? null;
}

function getNaturalD20(roll) {
  try {
    const die = roll?.dice?.find(d => d.faces === 20);
    return die?.results?.find(r => r.active)?.result ?? die?.total ?? null;
  } catch (_) { return null; }
}

function getAC(tokenLike) {
  const a = tokenLike?.actor ?? tokenLike?.document?.actor;
  return a?.system?.attributes?.ac?.value ?? null;
}

/**
 * Попадание: MIDI hitTargets, иначе total против КД. Нат.1 — промах,
 * нат.20 — попадание. Возвращает токен, по которому попали, или null.
 */
function attackOutcome(wf,targets=[],stage="") {
  const pool=targets.length ? targets : collectTokens(wf?.targets);
  const hits=collectTokens(wf?.hitTargets);
  const result=(state,token=null)=>({state,token});
  if (wf?.aborted || wf?.cancelled) return result("miss");
  if (stage==="midi-qol.AttackRollComplete") return result("pending");
  const target=hits.find(h=>!pool.length || pool.some(t=>t.document?.uuid && h.document?.uuid ?
    t.document.uuid===h.document.uuid : t.id===h.id));
  if (target) return result("hit",target);
  if (wf?.hitTargets!=null) return result("miss");
  const roll=getAttackRoll(wf);
  const total=roll?.total??wf?.attackTotal;
  if (!Number.isFinite(total)) return result("unknown");
  const nat=roll?getNaturalD20(roll):wf?.diceRoll;
  if (nat===1) return result("miss");
  for (const t of pool) {
    const ac=getAC(t);
    if (nat===20 || (Number.isFinite(ac) && total>=ac)) return result("hit",t);
  }
  return result("miss");
}
function resolveHit(wf,targets=[],stage="") {
  return attackOutcome(wf,targets,stage).token;
}
function isCritHit(wf) {
  if (typeof wf?.isCritical === "boolean") return wf.isCritical;
  const roll = getAttackRoll(wf);
  if (typeof roll?.isCritical === "boolean") return roll.isCritical;
  return getNaturalD20(roll) === 20;
}

// ═══ урон (§12, §49) ══════════════════════════════════════
/** DamageRoll с учётом крита: система сама удвоит кости по своим правилам. */
async function damageRoll(formula, { critical = false, data = {} } = {}) {
  const Cls = CONFIG.Dice.DamageRoll ?? Roll;
  const roll = new Cls(formula, data, { isCritical: !!critical });
  await roll.evaluate();
  return roll;
}

/**
 * Бонусный урон карточкой MIDI (ГМ жмёт «Применить»), иначе обычный бросок
 * в чат. Возвращает бросок.
 */
async function bonusDamage({ actor, token = null, target, formula, type, critical = false, flavor = "" } = {}) {
  const roll = await damageRoll(formula, { critical });
  const label = `${flavor}${critical ? " (крит)" : ""}`;
  try {
    if (globalThis.MidiQOL?.DamageOnlyWorkflow) {
      new MidiQOL.DamageOnlyWorkflow(actor, token?.document ?? token, roll.total, type,
        target ? [target] : [], roll, { flavor: label, itemCardId: "new" });
      return roll;
    }
  } catch (e) { WARN("DamageOnlyWorkflow:", e); }
  await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: `<b>${label}</b>${target ? ` по ${target.name}` : ""}<br><i>ПКМ по броску → Применить урон</i>`,
  });
  return roll;
}

// ═══ анимация (§19) ═══════════════════════════════════════
function has(file) {
  try { return !!file && Sequencer.Database.entryExists(file); } catch (_) { return false; }
}
function pickFile(list) {
  for (const f of (Array.isArray(list) ? list : [list])) if (has(f)) return f;
  return null;
}

// ═══ геометрия (§36) ══════════════════════════════════════
/** Дистанция в фт по-днд: клетки пересекаются → 0, соседние → 5, через одну → 10. */
function reachFt(a, b) {
  const g = canvas.grid.size, ft = canvas.scene.grid.distance || 5, TOL = 0.1;
  const A = a.document ?? a, B = b.document ?? b;
  const gx = Math.abs((A.x + A.width * g / 2) - (B.x + B.width * g / 2)) / g - (A.width + B.width) / 2;
  const gy = Math.abs((A.y + A.height * g / 2) - (B.y + B.height * g / 2)) / g - (A.height + B.height) / 2;
  const gap = Math.max(gx, gy);
  if (gap <= -TOL) return 0;
  return (Math.max(0, Math.ceil(gap - TOL)) + 1) * ft;
}

// ═══ имена (§50) ══════════════════════════════════════════
function nameMatches(name, keys) {
  const n = String(name ?? "").toLowerCase().trim();
  return keys.some(k => {
    if (k instanceof RegExp) return k.test(n);
    const esc = String(k).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}])${esc}([^\\p{L}]|$)`, "u").test(n);
  });
}

// ═══ СЛ (§44) ═════════════════════════════════════════════
function validDC(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 5 && n <= 40 ? n : null;
}
function spellDC(actor) {
  return validDC(actor?.system?.attributes?.spell?.dc) ?? validDC(actor?.system?.attributes?.spelldc);
}

// ═══ хаб и ГМ (§18) ══════════════════════════════════════
function hubMod(name) {
  if (!game.user.isGM && !game.users.activeGM) { WARN("нет активного ГМа — хаб недоступен"); return null; }
  return GMHub.mod(name);
}

function gmCard(html, { speaker = null, label = "" } = {}) {
  const gms = game.users.filter(u => u.isGM && u.active).map(u => u.id);
  if (!gms.length) return;
  ChatMessage.create({ flags:{"gm-hub":{notice:true}},
    whisper: gms,
    speaker: speaker ?? ChatMessage.getSpeaker(),
    content: `<div style="border-left:3px solid #8a2be2;padding-left:8px">${label ? `<b>${label}:</b> ` : ""}${html}</div>`,
  }).catch(e => WARN("gmCard:", e));
}

// ═══ эффекты (§41, §42) ══════════════════════════════════
/** Лестница прав: свои → gm-hub/actors → карточка ГМу. → id | null */
async function createEffect(actor, data, { label = "", speaker = null, quiet = false } = {}) {
  if (!actor) return null;
  if (actor.isOwner) {
    try {
      const [e] = await actor.createEmbeddedDocuments("ActiveEffect", [data]);
      if (e?.id) return e.id;
    } catch (err) { WARN(`напрямую на ${actor.name} не вышло:`, err); }
  }
  const A = hubMod("actors");
  if (A) {
    try {
      const ids = await A.createEffects(actor.uuid, [data]);
      if (ids?.[0]) return ids[0];
    } catch (err) { WARN("gm-hub/actors.createEffects:", err); }
  }
  if (!quiet) gmCard(`наложите «${data?.name ?? "эффект"}» на <b>${actor.name}</b> — у игрока нет прав.`, { speaker, label });
  return null;
}

/** → true, если сняты (или уже не было) */
async function removeEffects(actor, ids) {
  if (!actor || !ids?.length) return true;
  const live = ids.filter(id => actor.effects.get(id));
  if (!live.length) return true;
  if (actor.isOwner) {
    try { await actor.deleteEmbeddedDocuments("ActiveEffect", live); return true; }
    catch (err) { WARN(`снять с ${actor.name} напрямую не вышло:`, err); }
  }
  const A = hubMod("actors");
  if (A) {
    try { return Number(await A.deleteEffects(actor.uuid, live)) > 0; }
    catch (err) { WARN("gm-hub/actors.deleteEffects:", err); }
  }
  return false;
}

/** Данные эффекта-состояния из CONFIG.statusEffects с собственным именем. */
function buildStatusEffect(statusId, { name, img = null, origin = null, changes = [], flags = {}, duration = null } = {}) {
  const base = CONFIG.statusEffects.find(s => (s.id ?? s._id) === statusId) ?? {};
  const combat = game.combat;
  return {
    name: name ?? game.i18n.localize(base.name ?? base.label ?? statusId),
    img: img ?? base.img ?? base.icon ?? "icons/svg/daze.svg",
    statuses: [...new Set([statusId, ...(base.statuses ?? [])])],
    system: { changes: [...foundry.utils.deepClone(base.system?.changes ?? base.changes ?? []), ...changes] },
    origin,
    duration: duration ?? (combat?.started
      ? { rounds: 1, startRound: combat.round, startTurn: combat.turn }
      : { seconds: 6 }),
    flags: foundry.utils.mergeObject({ dae: { stackable: "noneName" }, "midi-qol": { noConcentrationCheck: true } }, flags),
  };
}

function isImmune(actor, statusId) {
  const ci = actor?.system?.traits?.ci?.value;
  const arr = ci instanceof Set ? [...ci] : Array.isArray(ci) ? ci : [];
  return arr.includes(statusId);
}

// ═══ спасбросок (§33, §39) ════════════════════════════════
/** Временный предмет с активностью save — MIDI нарисует кнопку спасброска. */
function buildSaveItem({ actor, name, img = "icons/svg/aura.svg", ability, dc, label = null,
                         damage = null, onSave = "none", itemType = "feat", count = 1 } = {}) {
  const actId = foundry.utils.randomID();
  const parts = damage ? [{ custom: { enabled: true, formula: damage.formula },
                            types: [damage.type].filter(Boolean) }] : [];
  const data = {
    name, img, type: itemType,
    system: {
      ...(itemType === "feat" ? { type: { value: "class", subtype: "" } } : {}),
      range: { value: null, units: "any" },
      target: { affects: { count, type: "creature" } },
      activation: { type: "special", value: null },
      activities: {
        [actId]: {
          _id: actId, type: "save", name: label ?? name,
          activation: { type: "special", value: null, override: false },
          consumption: { targets: [], scaling: { allowed: false }, spellSlot: false },
          range: { override: false },
          target: { override: false, affects: { count, type: "creature" } },
          save: { ability: [ability], dc: { calculation: "", formula: String(dc) } },
          damage: { onSave, parts },
          effects: [],
        },
      },
    },
    flags: { "midi-qol": { noConcentrationCheck: true }, autoanimations: { killAnim: true } },
  };
  return new CONFIG.Item.documentClass(data, { parent: actor, temporary: true });
}

/**
 * Карточка спасброска на цели. Промис MIDI НЕ ждём (§1).
 * Слушатели (waitForSaveOutcome) ставить ДО вызова.
 */
function fireSave({ source, targets, dc, ability, name, img, label, damage = null, onSave = "none" }) {
  const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
  const saved = [...game.user.targets].map(t => t.id);
  try {
    if (typeof MidiQOL?.completeActivityUse !== "function") throw new Error("нет MidiQOL.completeActivityUse");
    const item = buildSaveItem({ actor: source.actor, name, img, ability, dc, label, damage, onSave, count: list.length });
    const activity = item.system.activities?.contents?.[0] ?? Object.values(item.system.activities ?? {})[0];
    if (!activity) throw new Error("активность спасброска не собралась");
    game.user.updateTokenTargets(list.map(t => t.id));
    Promise.resolve(MidiQOL.completeActivityUse(activity,
      { midiOptions: { targetConfirmation: "none", configureDialog: false,
                       targetUuids: list.map(t => t.document.uuid) },
        consume: { spellSlot: false, resources: false } },
      { configure: false }, {}))
      .catch(err => WARN("воркфлоу спасброска:", err));
  } catch (err) {
    WARN("MIDI-карточка не вышла, прошу бросок текстом:", err);
    ChatMessage.create({ flags:{"gm-hub":{notice:true}},
      speaker: ChatMessage.getSpeaker({ token: source.document }),
      content: `<div style="border-left:3px solid #8a2be2;padding-left:8px"><b>${label ?? name}</b><br>
        ${list.map(t => `<b>${t.name}</b>`).join(", ")}: спасбросок <b>${ability.toUpperCase()}</b>, СЛ <b>${dc}</b>.
        <br><i>Бросьте с листа — результат подхватится сам.</i></div>`,
    }).catch(() => {});
  } finally {
    setTimeout(() => { try { game.user.updateTokenTargets(saved); } catch (_) {} }, 1500);
  }
}

function savesResolved(wf) {
  if (!wf) return false;
  if (Array.isArray(wf.saveResults) && wf.saveResults.length) return true;
  if (Array.isArray(wf.saveDisplayData) && wf.saveDisplayData.length) return true;
  return (wf.saves?.size ?? wf.saves?.length ?? 0) > 0;
}
function tokenInSet(set, target) {
  if (!set) return false;
  const arr = set instanceof Set ? [...set] : Array.isArray(set) ? set : [set];
  return arr.some(e => tokenFromAny(e)?.id === target.id);
}

/**
 * Ждёт спасбросок цели тремя путями (MIDI / dnd5e / чат). §39.
 * → Promise<true — провал | false — успех | null — не дождались>
 */
function waitForSaveOutcome(target, { dc, ability, saveItemName, sourceActorId = null,
                                      castTime = Date.now(), timeoutMs = 120000, strict = true, log = LOG } = {}) {
  return new Promise(resolve => {
    const targetActorId = target.actor?.id ?? null;
    const hookIds = {};
    let done = false, timer = null;
    const finish = (v, why) => {
      if (done) return;
      done = true;
      for (const [n, i] of Object.entries(hookIds)) { try { Hooks.off(n, i); } catch (_) {} }
      if (timer) clearTimeout(timer);
      log(`спасбросок ${target.name}: ${v === true ? "ПРОВАЛ" : v === false ? "успех" : "не дождались"} (${why})`);
      resolve(v);
    };
    const isOurActor = a => !!a && !!targetActorId && (a.id ?? a._id) === targetActorId;
    const abilityOk = ab => !strict || !ab || String(ab).toLowerCase() === ability;
    const judge = (total, ab, src) => {
      const t = Number(total);
      if (!Number.isFinite(t) || !abilityOk(ab)) return false;
      finish(t < dc, `${src}: ${t} vs ${dc}`);
      return true;
    };

    for (const n of ["midi-qol.postSaves", "midi-qol.postActiveEffects", "midi-qol.RollComplete"]) {
      hookIds[n] = Hooks.on(n, wf => {
        if (saveItemName && wf?.item?.name !== saveItemName) return;
        if (sourceActorId && wf?.actor?.id !== sourceActorId) return;
        if (!savesResolved(wf)) return;
        if (tokenInSet(wf.saves, target)) return finish(false, `${n}: saves`);
        if (tokenInSet(wf.failedSaves, target)) return finish(true, `${n}: failedSaves`);
      });
    }
    hookIds["dnd5e.rollSavingThrow"] = Hooks.on("dnd5e.rollSavingThrow", (rolls, data) => {
      const a = data?.subject?.documentName === "Actor" ? data.subject : data?.subject?.actor;
      if (!isOurActor(a)) return;
      const roll = Array.isArray(rolls) ? rolls[0] : rolls;
      judge(roll?.total, data?.ability ?? roll?.options?.ability, "dnd5e");
    });
    hookIds.createChatMessage = Hooks.on("createChatMessage", msg => {
      try {
        const roll = msg?.rolls?.[0];
        if (!roll) return;
        if (msg.timestamp && msg.timestamp < castTime - 500) return;
        const f = msg.flags?.dnd5e?.roll ?? {};
        if (!String(f.type ?? "").toLowerCase().includes("save") && !/спасбр|saving throw/i.test(msg.flavor ?? "")) return;
        const spk = msg.speaker ?? {};
        const a = (spk.token ? canvas.tokens.get(spk.token)?.actor : null) ?? game.actors.get(spk.actor);
        if (isOurActor(a)) judge(roll.total, f.ability ?? roll.options?.ability, "чат");
      } catch (err) { WARN("разбор сообщения:", err); }
    });
    timer = setTimeout(() => finish(null, "таймаут"), timeoutMs);
  });
}

// ═══ bg3-hud (§51) ═══════════════════════════════════════
function eco() {
  return game.modules.get("bg3-hud")?.active ? (game.modules.get("bg3-hud")?.api?.economy ?? null) : null;
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

// ═══ регистрация ═════════════════════════════════════════
GMHub.register({
  name: "kit",
local: {
    attackOutcome,
    version: () => VERSION,
    tokenFromUuid, tokenFromAny, collectTokens, resolveCaster, resolveTargets,
    getAttackRoll, getNaturalD20, getAC, resolveHit, isCritHit,
    damageRoll, bonusDamage,
    has, pickFile,
    reachFt,
    nameMatches,
    validDC, spellDC,
    hubMod, gmCard,
    createEffect, removeEffects, buildStatusEffect, isImmune,
    buildSaveItem, fireSave, waitForSaveOutcome, savesResolved, tokenInSet,
    eco, wait, pickScenePoint,
  },
  onReady: () => LOG(`готов v${VERSION}`),
});

// Выбор точки без создания временного документа сцены.
function pickScenePoint(radiusFeet = 0, options = {}) {
  if (!canvas.ready) return Promise.resolve(null);
  const stage = canvas.stage;
  const preview = new PIXI.Graphics();
  const radius = radiusFeet * canvas.scene.grid.size / canvas.scene.grid.distance;
  stage.addChild(preview);
  return new Promise(resolve => {
    let closed = false;
    const finish = point => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      stage.off("pointermove", move);
      stage.off("pointerdown", click);
      window.removeEventListener("keydown", key);
      Hooks.off("canvasTearDown", tearDown);
      preview.destroy();
      resolve(point);
    };
    const place = raw => {
      const p = options.snap ? options.snap(raw) : raw;
      preview.position.set(p.x, p.y);
      const valid = !options.allowed || options.allowed(p);
      if (options.draw) options.draw(preview, radius, valid);
      return valid ? { x:p.x, y:p.y } : null;
    };
    const move = event => {
      try { place(event.getLocalPosition(stage)); }
      catch (error) { console.error("gm-hub/kit | прицел",error); finish(null); }
    };
    const click = event => {
      if (event.button === 2) return finish(null);
      if (event.button !== 0) return;
      try {
        const raw = event.getLocalPosition(stage);
        const point = options.draw ? place(raw) : {x:raw.x,y:raw.y};
        if (point) finish(point);
        else ui.notifications.warn(options.warning ?? "Выберите другую точку.");
      } catch (error) { console.error("gm-hub/kit | прицел",error); finish(null); }
    };
    const key = event => { if (event.key === "Escape") finish(null); };
    const timer = setTimeout(() => finish(null), 60000);
    const tearDown = Hooks.on("canvasTearDown", () => finish(null));
    try {
      preview.eventMode = "none";
      if (options.draw) place(options.initial ?? canvas.mousePosition);
      else if (preview.circle && preview.stroke) preview.circle(0, 0, radius).stroke({ width: 3, color: 0xbb77ff });
      else preview.lineStyle(3, 0xbb77ff).drawCircle(0, 0, radius);
      stage.on("pointermove", move);
      stage.on("pointerdown", click);
      window.addEventListener("keydown", key);
      ui.notifications.info(options.hint ?? "ЛКМ — выбрать точку, Esc — отменить");
    } catch (error) {
      console.error("gm-hub/kit | прицел", error);
      finish(null);
    }
  });
}
