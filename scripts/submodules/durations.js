// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "durations"  v1.1.3
//
//  Сроки эффектов, которые dnd5e/DAE сами не снимают, — на КЛИЕНТЕ ГМА.
//  Раньше это жило в макросах (хук + setInterval у кастера) и умирало
//  при F5: эффекты зависали. Здесь состояние лежит во ФЛАГЕ ЭФФЕКТА,
//  поэтому переживает перезагрузку любого клиента.
//
//  Макрос только помечает эффект при создании:
//
//    const D = hub.lib("durations");
//    const data = D.link(effectData, {
//      concentration: casterActor,           // снять, когда кастер потеряет концентрацию
//      expire: { source: casterToken, on: "turnStart" },   // или "turnEnd" с next:true для конца следующего хода
//      seconds: 12,                          // вне боя — снять через N секунд
//      anims: ["stunning-strike-a-b"],       // погасить persist-анимации Sequencer
//      outro: { files: [...], tokenUuid, scale: 1.5,       // сыграть на снятии; луп из anims
//               random: true, attach: true, overlapMs: 300 },  // гаснет через overlapMs
//      restore: [{ uuid: tokenUuid, changes: { alpha: 1 } }],  // вернуть поля документа
//      onEnd: { effects: [lethargyData] },   // повесить на того же актора после снятия;
//        в данных можно flags["gm-hub"].durTemplate = { expire: { self: true, on: "turnEnd" }, seconds }
//        — срок посчитается в момент наложения
//    });
//    await K.createEffect(targetActor, data);   // лестница прав из kit
//
//  СРОКИ ПО ХОДУ ИСТОЧНИКА (PHB):
//    "до НАЧАЛА следующего хода источника" → on: "turnStart", 1 тик
//    "до КОНЦА следующего хода источника"  → on: "turnEnd",  2 тика, если
//        эффект наложен в ход источника (текущий конец не считается), иначе 1.
//    link() считает тики сам.
//
//  Что делает ГМ-сторона:
//    • updateCombat — тики по началу/концу хода источника (свой lastCombatant:
//      combat.previous в v12 отстаёт на шаг);
//    • deleteCombat — бой кончился → эффекты со сроком по ходу снимаются;
//    • deleteActiveEffect концентрации → снимаются все привязанные эффекты;
//    • deleteActiveEffect любого помеченного эффекта → гасит anims, играет
//      outro, применяет restore и onEnd (кто бы эффект ни снял);
//    • раз в SWEEP_MS — страховка: сироты концентрации и истёкшие seconds.
//
//  API (local — синхронно через hub.lib("durations")):
//    link(data, opts) → data     ставит flags["gm-hub"].dur
//    ticksFor(source, on) → n
//    isConcentrating(actor) → bool
//  API (gm):
//    sweep() → сколько снято       ручной прогон страховки
//    end(effectUuid) → boolean     снять эффект и отработать его хвосты
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const VERSION  = "1.1.3";
const SCOPE    = "gm-hub";
const KEY      = "dur";
const SWEEP_MS = 5000;
const GRACE_MS = 8000;       // концентрация могла ещё не появиться у свежего каста
const LOG  = (...a) => console.log("gm-hub/durations |", ...a);
const WARN = (...a) => console.warn("gm-hub/durations |", ...a);

const lastCombatant = new Map();   // combatId → { id: combatantId, key: "round:turn" }
const timers = new Map();          // effectUuid → timeout id (seconds вне боя)
const ending = new Set();          // effectUuid, которые снимаем сами (без дублей)

// ─── кто исполняет ────────────────────────────────────────
function iAmGM() {
  return game.user.isGM && game.users.activeGM?.id === game.user.id;
}

// ─── концентрация ─────────────────────────────────────────
function isConcEffect(e) {
  if (!e || e.disabled) return false;
  if (e.statuses?.has?.("concentrating")) return true;
  const n = String(e.name ?? "").toLowerCase();
  return n.includes("концент") || n.includes("concentrat");
}
// эффект концентрации этого каста: по origin предмета, иначе самый свежий
function findConcEffect(actor, item = null) {
  const list = (actor?.effects?.contents ?? []).filter(isConcEffect);
  if (!list.length) return null;
  const uuid = item?.uuid ?? (typeof item === "string" ? item : null);
  if (uuid) {
    const byItem = list.find(e => String(e.origin ?? "").includes(uuid)
      || e.flags?.dnd5e?.item?.uuid === uuid);
    if (byItem) return byItem;
  }
  return list.sort((x, y) => (x._stats?.createdTime ?? 0) - (y._stats?.createdTime ?? 0)).at(-1);
}
function isConcentrating(actor, effectId = null) {
  if (!actor) return false;
  if (effectId) return !!actor.effects.get(effectId);
  return actor.effects.some(isConcEffect);
}

// ─── источник хода ────────────────────────────────────────
function isSource(combatant, exp) {
  if (!combatant || !exp) return false;
  const sceneId = combatant.token?.parent?.id ?? combatant.sceneId ?? combatant.parent?.scene?.id;
  if (exp.sceneId && sceneId && sceneId !== exp.sceneId) return false;
  if (exp.combatantId && combatant.id !== exp.combatantId) return false;
  if (exp.tokenId) return combatant.tokenId === exp.tokenId;
  if (exp.combatantId) return true;
  return !!exp.actorId && exp.actorId === combatant.actorId;
}
function sameCaster(actor, c) {
  return c.actorUuid ? actor.uuid === c.actorUuid : !!c.actorId && actor.id === c.actorId;
}
function sourceInfo(src) {
  const doc = src?.document ?? src;
  const sceneId = doc?.parent?.id ?? null;
  const tokenId = doc?.id ?? null;
  // Глобальный бой может не иметь собственной сцены. Сверяем сцену участника.
  const belongs = (c,cb) => {
    if (!cb || !tokenId || cb.tokenId!==tokenId) return false;
    const scene=cb.token?.parent?.id ?? cb.sceneId ?? c.scene?.id;
    return !sceneId || (scene ? scene===sceneId : c===game.combat && (!cb.actorId || cb.actorId===doc.actor?.id));
  };
  const participant = c => c?.started && (belongs(c,c.combatant)
    ? c.combatant : c.combatants.find(cb=>belongs(c,cb)));
  const combat = participant(game.combat) ? game.combat : game.combats.find(participant);
  const cb = participant(combat);
  return {sceneId,tokenId,actorId:src?.actor?.id??null,combatId:combat?.id??null,combatantId:cb?.id??null};
}
function ticksFor(sourceToken, on) {
  if (on === "turnStart") return 1;
  const info=sourceInfo(sourceToken);
  return info.combatId && isSource(game.combats.get(info.combatId)?.combatant, info) ? 2 : 1;
}
function link(data, opts = {}) {
  const out = foundry.utils.deepClone(data ?? {});
  const dur = { v: 1, created: Date.now(), label: opts.label ?? out.name ?? "" };

  if (opts.concentration) {
    const a = opts.concentration.actor ?? opts.concentration;
    dur.concentration = {
      actorUuid: a?.uuid ?? (typeof a === "string" ? a : null),
      actorId: a?.id ?? null,
      // привязка к КОНКРЕТНОМУ эффекту концентрации: иначе при перекасте
      // (новая концентрация уже есть, когда старая снимается) старые
      // эффекты не снялись бы
      effectId: opts.concentrationEffectId ?? findConcEffect(a, opts.item)?.id ?? null,
    };
  }
  if (opts.expire?.source) {
    const src = opts.expire.source;
    const on = opts.expire.on === "turnStart" ? "turnStart" : "turnEnd";
    const info = opts.expire.binding ?? sourceInfo(src);
    const nextEnd = on === "turnEnd" && opts.expire.next;
    // В бою сроком управляет только GM Hub. У v14 собственный отсчёт раундов.
    if (nextEnd) {
      // dnd5e 6.1.2: временный эффект с внешним сроком исключён из isExpiryTrackable.
      out.duration={value:null,expiry:null};
      ((out.flags??={}).dnd5e??={}).isTemporary=true;
    }
    dur.expire = {
      ...info, on,
      ticks: nextEnd ? 1 : Number.isInteger(opts.expire.ticks) ? opts.expire.ticks : ticksFor(src, on),
      ...(nextEnd ? { waitForStart: true } : {})
    };
  }
  const inCombat = !!dur.expire?.combatId;
  if (Number(opts.seconds) > 0 && (!dur.expire || !inCombat || opts.secondsAlways)) {
    dur.until = Date.now() + Number(opts.seconds) * 1000;
  }
  if (opts.anims?.length) dur.anims = [...opts.anims];
  if (opts.outro) dur.outro = opts.outro;
  if (opts.restore?.length) dur.restore = opts.restore;
  if (opts.onEnd) dur.onEnd = opts.onEnd;

  out.flags = foundry.utils.mergeObject(out.flags ?? {}, { [SCOPE]: { [KEY]: dur } });
  return out;
}

// ─── все помеченные эффекты мира ─────────────────────────
function* allActors() {
  for (const a of game.actors) yield a;
  for (const scene of game.scenes) {
    for (const td of scene.tokens) {
      if (td.actorLink) continue;
      const a = td.actor;
      if (a) yield a;
    }
  }
}
const tracked = new Map();
let leader=false;
function indexEffect(e) {
  if (!e?.uuid || e.parent?.documentName !== "Actor") return;
  const data = e.flags?.[SCOPE]?.[KEY];
  if (data) tracked.set(e.uuid,e);
  else tracked.delete(e.uuid);
  if (data?.until) schedule(e); else clearTimer(e.uuid);
}
function rebuild() {
  tracked.clear();
  for(const id of [...timers.keys()]) clearTimer(id);
  for(const a of allActors()) for(const e of a.effects)
    if (e.flags?.[SCOPE]?.[KEY]) indexEffect(e);
}
function* markedEffects() {
  // Диагностика у игрока и второго ГМа не создаёт таймеров.
  if (!iAmGM()) {
    for (const actor of allActors()) for (const effect of actor.effects) {
      const data = effect.flags?.[SCOPE]?.[KEY];
      if (data) yield [effect, data];
    }
    return;
  }
  for(const [id,e] of tracked) {
    const data=e.flags?.[SCOPE]?.[KEY];
    if (!data || !e.parent?.effects?.has(e.id)) { tracked.delete(id); clearTimer(id); }
    else yield [e,data];
  }
}
function refreshGM() {
  const now=iAmGM();
  if (leader===now) return;
  leader=now;
  for (const id of [...timers.keys()]) clearTimer(id);
  tracked.clear();
  lastCombatant.clear();
  if (!now) return;
  for(const c of game.combats) if (c.started)
    lastCombatant.set(c.id,{id:c.combatant?.id??null,round:c.round,key:`${c.round}:${c.turn}`});
  rebuild();
  sweep().catch(e=>WARN("смена ГМа",e));
}
async function expire(effect, why) {
  if (!iAmGM() || !effect || ending.has(effect.uuid)) return false;
  ending.add(effect.uuid);
  try {
    if (!effect.parent?.effects?.get(effect.id)) return false;
    LOG(`снимаю «${effect.name}» с ${effect.parent?.name ?? "?"} — ${why}`);
    await effect.delete();
    return true;
  } catch (e) {
    WARN(`не снялся «${effect.name}»:`, e);
    return false;
  } finally {
    setTimeout(() => ending.delete(effect.uuid), 2000);
  }
}

// хвосты — на КАЖДОЕ удаление помеченного эффекта, кто бы его ни снял
async function onEnded(effect) {
  const d = effect.flags?.[SCOPE]?.[KEY];
  if (!d) return;
  clearTimer(effect.uuid);

  // outro ДО гашения лупа, луп гасим с перекрытием — иначе мигание (Щит)
  let overlap = 0;
  if (d.outro?.files?.length && typeof Sequence !== "undefined") {
    try {
      const pool = d.outro.files.filter(f => { try { return Sequencer.Database.entryExists(f); } catch { return false; } });
      const file = d.outro.random ? pool[Math.floor(Math.random() * pool.length)] : pool[0];
      const td = d.outro.tokenUuid ? foundry.utils.fromUuidSync(d.outro.tokenUuid) : null;
      if (file && td?.object) {
        let fx = new Sequence().effect().file(file).atLocation(td.object)
          .scaleToObject(d.outro.scale ?? 1.5).zIndex(100);
        if (d.outro.opacity) fx = fx.opacity(d.outro.opacity);
        if (d.outro.attach) fx = fx.attachTo(td.object);
        fx.play();
        overlap = Number(d.outro.overlapMs) || 0;
      }
    } catch (e) { WARN("outro:", e); }
  }
  const endAnims = () => {
    for (const name of d.anims ?? []) { try { Sequencer.EffectManager.endEffects({ name }); } catch (_) {} }
  };
  if (overlap > 0) setTimeout(endAnims, overlap); else endAnims();

  for (const r of d.restore ?? []) {
    try {
      const doc = foundry.utils.fromUuidSync(r.uuid);
      if (doc) await doc.update(r.changes ?? {}, { animate: false });
    } catch (e) { WARN("restore:", e); }
  }
  if (d.onEnd?.effects?.length && effect.parent?.documentName === "Actor") {
    try {
      // durTemplate: срок считается В МОМЕНТ наложения (напр. летаргия
      // Ускорения — «до конца СВОЕГО следующего хода»)
      const self = effect.parent.token ?? effect.parent.getActiveTokens?.(false, true)?.[0] ?? null;
      const list = d.onEnd.effects.map(x => {
        const t = x.flags?.[SCOPE]?.durTemplate;
        if (!t) return x;
        const clean = foundry.utils.deepClone(x);
        delete clean.flags[SCOPE].durTemplate;
        return link(clean, {
          expire: t.expire?.self && self ? { source: self, on: t.expire.on } : undefined,
          seconds: t.seconds, label: t.label,
        });
      });
      await effect.parent.createEmbeddedDocuments("ActiveEffect", list);
      LOG(`${effect.parent.name}: после «${effect.name}» наложено ${d.onEnd.effects.map(x => x.name).join(", ")}`);
    } catch (e) { WARN("onEnd:", e); }
  }
}

// ─── вне боя: таймер в секундах ──────────────────────────
function clearTimer(uuid) {
  const t = timers.get(uuid);
  if (t) { clearTimeout(t); timers.delete(uuid); }
}
function schedule(effect) {
  const d = effect.flags?.[SCOPE]?.[KEY];
  if (!d?.until) return;
  clearTimer(effect.uuid);
  const ms = Math.max(0, d.until - Date.now());
  timers.set(effect.uuid, setTimeout(() => {
    timers.delete(effect.uuid);
    const live = foundry.utils.fromUuidSync(effect.uuid);
    if (live && iAmGM()) expire(live, "истекло время");
  }, ms));
}

// ─── бой ─────────────────────────────────────────────────
async function onUpdateCombat(combat, changed) {
  if (!("turn" in changed) && !("round" in changed)) return;
  if (!combat?.started) return;

  const key = `${combat.round}:${combat.turn}`;
  const prev = lastCombatant.get(combat.id);
  const started = combat.combatant;
  // На границе раундов сначала может прийти только round либо промежуточный
  // пустой turn. Сохраняем предыдущего участника до фактической передачи хода.
  if (!started || (prev?.key === key && prev.id===started.id)) return;
  const endedId = prev?.id ?? combat.previous?.combatantId ?? null;
  const soloRound = combat.combatants.size === 1 && combat.round > prev?.round;
  const newTurn = started.id !== endedId || soloRound;
  lastCombatant.set(combat.id, { id: started?.id ?? null, round: combat.round, key });
  const ended = endedId ? combat.combatants.get(endedId) : null;

  for (const [e, d] of [...markedEffects()]) {
    const exp = d.expire;
    if (!exp) continue;
    if (exp.combatId !== combat.id) continue;
    // Обновление одного номера раунда не начинает и не заканчивает ход.
    if (exp.waitForStart!=null && !newTurn) continue;
    // Не тратим тик в ход наложения. Фаза хранится в самом эффекте и переживает F5.
    if (exp.waitForStart) {
      if (isSource(started,exp)) {
        try { await e.update({ [`flags.${SCOPE}.${KEY}.expire.waitForStart`]: false }); }
        catch (err) { WARN("начало следующего хода:",err); }
      }
      continue;
    }
    const hit = exp.on === "turnStart" ? isSource(started, exp) : isSource(ended, exp);
    if (!hit) continue;
    const left = (Number(exp.ticks) || 1) - 1;
    if (left <= 0) await expire(e, exp.on === "turnStart" ? "начало хода источника" : "конец хода источника");
    else {
      try { await e.update({ [`flags.${SCOPE}.${KEY}.expire.ticks`]: left }); }
      catch (err) { WARN("тик:", err); }
    }
  }
}

async function onDeleteCombat(combat) {
  lastCombatant.delete(combat.id);
  for (const [e, d] of [...markedEffects()]) {
    if (!d.expire) continue;
    if (d.expire.combatId !== combat.id) continue;
    await expire(e, "бой завершён");
  }
}

// ─── концентрация ────────────────────────────────────────
async function onConcentrationLost(actor, concEffectId) {
  let n = 0;
  for (const [e, d] of [...markedEffects()]) {
    const c = d.concentration;
    if (!c) continue;
    const same = sameCaster(actor,c);
    if (!same) continue;
    if (c.effectId && c.effectId !== concEffectId) continue;
    if (isConcentrating(actor, c.effectId)) continue;       // есть другая — не наша
    if (await expire(e, `${actor.name} потерял концентрацию`)) n++;
  }
  if (n) LOG(`${actor.name}: концентрация спала → снято ${n}`);
}

// ─── страховка ───────────────────────────────────────────
async function sweep() {
  let n = 0;
  const now = Date.now();
  for (const [e, d] of [...markedEffects()]) {
    if (d.until && d.until <= now) { if (await expire(e, "истекло время (страховка)")) n++; continue; }
    if (d.until && !timers.has(e.uuid)) schedule(e);
    const c = d.concentration;
    if (c && now - (d.created ?? 0) > GRACE_MS) {
      const caster = c.actorUuid ? foundry.utils.fromUuidSync(c.actorUuid) : game.actors.get(c.actorId);
      const actor = caster?.actor ?? caster;
      if (actor && !isConcentrating(actor, c.effectId)) {
        if (await expire(e, `нет концентрации у ${actor.name} (страховка)`)) n++;
      }
    }
    if (d.expire?.combatId && !game.combats.get(d.expire.combatId)) {
      if (await expire(e, "боя больше нет (страховка)")) n++;
    }
  }
  return n;
}

// ─── хуки: только у активного ГМа ───────────────────────
Hooks.on("updateActiveEffect", e=>{if(iAmGM()) indexEffect(e);});
Hooks.on("updateCombat", (combat, changed) => {
  refreshGM();
  if (!iAmGM()) return;
  onUpdateCombat(combat, changed).catch(e => WARN("updateCombat:", e));
});
Hooks.on("deleteCombat", (combat) => {
  if (!iAmGM()) return;
  onDeleteCombat(combat).catch(e => WARN("deleteCombat:", e));
});
Hooks.on("createActiveEffect", (effect) => {
  if (!iAmGM()) return;
  indexEffect(effect);
  const dur=effect.flags?.[SCOPE]?.[KEY];
  if (dur?.expire?.waitForStart) LOG(effect.name, dur.expire.combatId
    ? "до конца следующего хода" : "вне боя · таймер", dur.expire);
});
Hooks.on("deleteActiveEffect", (effect) => {
  if (!iAmGM()) return;
  tracked.delete(effect.uuid);
  clearTimer(effect.uuid);
  const exp=effect.flags?.[SCOPE]?.[KEY]?.expire;
  if (exp?.waitForStart!=null && !ending.has(effect.uuid)) {
    const combat=game.combats.get(exp.combatId);
    LOG("Удаление вне durations",effect.name,{round:combat?.round,turn:combat?.turn,waitForStart:exp.waitForStart});
  }
  if (effect.flags?.[SCOPE]?.[KEY]) onEnded(effect).catch(e => WARN("хвосты:", e));
  if (isConcEffect(effect) && effect.parent?.documentName === "Actor") {
    onConcentrationLost(effect.parent, effect.id).catch(e => WARN("концентрация:", e));
  }
});

// ─── регистрация ─────────────────────────────────────────
GMHub.register({
  name: "durations",

  gm: {
    sweep: async () => { if (!iAmGM()) return 0; rebuild(); return sweep(); },
    end: async (effectUuid) => {
      const e = await foundry.utils.fromUuid(effectUuid);
      return e ? expire(e, "по запросу") : false;
    },
  },

  local: {
    version: () => VERSION,
    link,
    sourceInfo,
    ticksFor,
    isConcentrating,
    isConcEffect,
    findConcEffect,
    list: () => [...markedEffects()].map(([e, d]) => ({
      actor: e.parent?.name, effect: e.name, uuid: e.uuid,
      concentration: d.concentration?.actorUuid ?? null,
      expire: d.expire ? `${d.expire.on} ×${d.expire.ticks}` : null,
      until: d.until ? new Date(d.until).toLocaleTimeString() : null,
      anims: d.anims ?? [],
    })),
  },

  onReady: () => {
    if (!game.user.isGM) return;
    refreshGM();
    Hooks.on("userConnected",()=>setTimeout(refreshGM,0));
    setInterval(()=>{refreshGM(); if(iAmGM()) sweep().catch(e=>WARN("sweep",e));},SWEEP_MS);
    setInterval(()=>{if(iAmGM()) rebuild();},60000);
  },

});
