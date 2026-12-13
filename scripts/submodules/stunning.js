// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "stunning"  v3.0.0
//  Шокирующий удар монаха (Stunning Strike, PHB 2014) + анимации ударов.
//
//  Раньше жил в макросе Stunning_Strike.js v2.4, а посох монаха
//  (Staff_of_Striking_Stunning.js) носил его 700-строчную КОПИЮ.
//  Теперь оба макроса зовут один код:
//
//    const S = game.modules.get("gm-hub").api.lib("stunning");
//    S.playBlow(monkToken, targetToken, hit);          // серия ударов (без await)
//    await S.offer(monkToken, targetToken, { img });   // окно → ци → спас → шок
//
//  Что изменилось против v2.4:
//   • срок «до конца следующего хода монаха», тряска и снятие — через
//     gm-hub/durations на клиенте ГМа: переживает F5 у монаха;
//   • общие функции (спасбросок, лестница прав, ресурсы) — из gm-hub/kit;
//   • bg3-hud 1.5 сам обнуляет действия у «В шоке» — ничего не пишем.
//
//  Настройки — объект CFG ниже; макрос может переопределить на вызов:
//    S.offer(monk, target, { cfg: { ONCE_PER_TURN: true } })
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const VERSION = "3.0.0";
const LABEL   = "Шокирующий удар";
const LOG  = (...a) => console.log("gm-hub/stunning |", ...a);
const WARN = (...a) => console.warn("gm-hub/stunning |", ...a);

const CFG = {
  NOTIFY_INFO: false,
  NOTIFY_WARN: true,

  // ── ци ──
  SPEND_KI: true,                  // false — если ци списывает сам предмет
  KI_COST:  1,
  KI_KEYS: ["ци", "очки ци", "ки", "очки ки", "ki", "ki points", "focus", "focus points", "фокус", "очки фокуса"],
  FEATURE_KEYS: ["шокирующ", "ошеломляющ", "stunning strike"],   // само умение — не источник ци

  // ── условия предложения ──
  MAX_REACH_FT:     10,
  REQUIRE_FEATURE:  true,
  ONCE_PER_TURN:    false,         // true — правило 2024: раз в ход
  OFFER_TIMEOUT_MS: 45000,

  // ── спасбросок ──
  SAVE_ABILITY:   "con",
  DC_ABILITY:     "wis",           // СЛ ци = 8 + БМ + мод. Мудрости
  DC_OVERRIDE:    null,
  STRICT_ABILITY: true,
  WAIT_SAVE_MS:   120000,
  SAVE_ITEM_NAME: "Шокирующий удар — спасбросок",
  SAVE_ITEM_IMG:  "icons/skills/melee/unarmed-punch-fist-yellow-red.webp",

  // ── эффект ──
  STATUS_ID:   "stunned",
  EFFECT_NAME: "Шокирующий удар: в шоке",
  FLAG_KEY:    "stunningStrike",
  OUT_OF_COMBAT_SECONDS: 12,
  APPLY_DELAY_MS: 250,

  // ── анимация ошеломления (только при провале) ──
  STUN_ANIM: true,
  STUN_ANIM_HIT_MS: 500,
  STUN_ANIM_HIDE_TOKENS: true,
  STUN_ANIM_HIDE_AT: 250,
  STUN_ANIM_COPY_MS: 2000,
  STUN_ANIM_COPY_FADE: 600,
  STUN_ANIM_SHOW_AT: 1400,         // = COPY_MS − COPY_FADE
  STUN_ANIM_LAG_MS: 350,
  STUN_ANIM_FAILSAFE_MS: 8000,

  // ── тряска, пока висит эффект ──
  SHAKE: true,
  SHAKE_AMP: 0.03, SHAKE_X_MS: 45, SHAKE_Y_MS: 65, SHAKE_ROT: 2, SHAKE_ROT_MS: 90,
  ANIM_PREFIX: "stunning-strike",

  // ── серия ударов руками (из Monk_Flurry) ──
  BLOWS: [
    "jb2a.melee_generic.piercing.one_handed",
    "jb2a.melee_generic.slashing.one_handed",
    "jb2a.melee_generic.slashing.two_handed",
  ],
  N_MIN: 3, N_MAX: 10, RATE_MIN: 1, RATE_MAX: 2, OVERLAP: -500,
  TILT_DEG: 14, TILT_STEP: 55, TILT_N: 3,

  FX: {
    CHARGE_FLASH: "jb2a.sacred_flame.target.blue",
    AURA:         "eskie.aura.token.generic.02.blue",
    INWARD:       "jb2a.particles.inward.blue.01.01",
    FLOWER:       "eskie.nature.flower.particle.01.blue",
    SLICE:        "eskie.slice.01.white.colorless",
    VELOCITY:     "eskie.velocity.01.white",
    FIST:         "jb2a.melee_generic.creature_attack.fist.002.blue",
    LEAVES:       "jb2a.swirling_leaves.outburst.01.pink",
    IMPACT:       "jb2a.impact.010.blue",
    GROUND:       "jb2a.impact.ground_crack.blue.02",
  },
};

const TURNS = new Map();       // actorId → ключ хода последнего шока
const ALPHA = new Map();       // tokenUuid → исходная alpha

const K = () => GMHub.lib("kit");
const D = () => GMHub.lib("durations");

function note(kind, cfg, m) {
  if (kind === "info" ? cfg.NOTIFY_INFO : cfg.NOTIFY_WARN) ui.notifications[kind](`${LABEL}: ${m}`);
  else (kind === "info" ? LOG : WARN)(m);
}
const rand    = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const pick    = arr => arr[Math.floor(Math.random() * arr.length)];

// ══════════════════════════════════════════════════════════
//  ПРЕДЛОЖЕНИЕ
// ══════════════════════════════════════════════════════════
async function offer(monk, target, { img = null, cfg: over = {} } = {}) {
  const cfg = { ...CFG, ...over };
  const kit = K();
  if (!kit) return WARN("нет подмодуля kit");
  if (!monk?.actor || !target?.actor) return;
  if ((target.actor.system?.attributes?.hp?.value ?? 1) <= 0) return LOG(`${target.name} без сознания — не предлагаю`);
  if (target.document.parent?.id !== monk.document.parent?.id) return LOG("разные сцены — не предлагаю");
  if (kit.reachFt(monk, target) > cfg.MAX_REACH_FT) return LOG("цель дальше ближнего боя — не предлагаю");
  if (cfg.REQUIRE_FEATURE && !hasFeature(monk.actor, cfg)) return LOG("умения «Шокирующий удар» на листе нет — не предлагаю");

  const turnKey = currentTurnKey();
  if (cfg.ONCE_PER_TURN && turnKey && TURNS.get(monk.actor.id) === turnKey) return LOG("в этом ходу уже был");

  const ki = cfg.SPEND_KI ? findKi(monk.actor, cfg) : null;
  if (cfg.SPEND_KI && ki && ki.value < cfg.KI_COST) return LOG(`ци нет (${ki.value}/${ki.max}) — не предлагаю`);

  const dc = resolveDC(monk.actor, cfg);
  const immune = kit.isImmune(target.actor, cfg.STATUS_ID);
  const kiLine = !cfg.SPEND_KI ? "" : ki
    ? `Ци: <b>${ki.value}/${ki.max}</b> → потратить ${cfg.KI_COST}.`
    : `<span style="color:#b26a00">Очки ци не найдены — списания не будет.</span>`;
  const pic = target.document?.texture?.src ?? target.actor?.img ?? "";

  const yes = await offerDialog(cfg, `
    <div style="display:flex;gap:10px;align-items:center;margin:4px 0 8px">
      ${pic ? `<img src="${pic}" width="48" height="48" style="border:none;border-radius:6px;object-fit:cover">` : ""}
      <div><b>${monk.name}</b> попадает по <b>${target.name}</b>.<br>
      Нарушить течение ци? Спасбросок <b>Телосложения</b>, СЛ <b>${dc}</b>.</div>
    </div>
    <p style="margin:0 0 4px">${kiLine}</p>
    ${immune ? `<p style="color:#c62828;margin:0">${target.name} невосприимчив к ошеломлению.</p>` : ""}`);
  if (!yes) return LOG("не используется");

  if (turnKey) TURNS.set(monk.actor.id, turnKey);
  await strike(monk, target, dc, cfg, img);
}

function offerDialog(cfg, content) {
  return new Promise(resolve => {
    let settled = false, timer = null;
    const finish = v => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
    const dlg = new foundry.appv1.api.Dialog({
      title: `Ци: ${LABEL}`,
      content,
      buttons: {
        yes: { icon: '<i class="fas fa-hand-fist"></i>', label: `${LABEL} (${cfg.KI_COST} ци)`, callback: () => finish(true) },
        no:  { icon: '<i class="fas fa-times"></i>', label: "Нет", callback: () => finish(false) },
      },
      default: "yes",
      close: () => finish(false),
    }, { width: 420 });
    timer = setTimeout(() => { try { dlg.close(); } catch (_) {} finish(false); }, cfg.OFFER_TIMEOUT_MS);
    dlg.render(true);
  });
}

function hasFeature(actor, cfg) {
  return actor.items.some(i => cfg.FEATURE_KEYS.some(k => String(i.name ?? "").toLowerCase().includes(k)));
}

function currentTurnKey() {
  const c = game.combat;
  return c?.started ? `${c.id}:${c.round}:${c.turn}` : null;
}

// ══════════════════════════════════════════════════════════
//  УДАР: ци → спасбросок → шок
// ══════════════════════════════════════════════════════════
async function strike(monk, target, dc, cfg, img) {
  const kit = K();
  if (cfg.SPEND_KI && !(await spendKi(monk.actor, cfg))) return;
  LOG(`СЛ спасброска: ${dc}`);

  const castTime = Date.now();
  const outcome = kit.waitForSaveOutcome(target, {                 // слушатели — ДО броска
    dc, ability: cfg.SAVE_ABILITY, saveItemName: cfg.SAVE_ITEM_NAME, sourceActorId: monk.actor.id,
    castTime, timeoutMs: cfg.WAIT_SAVE_MS, strict: cfg.STRICT_ABILITY, log: LOG,
  });
  kit.fireSave({ source: monk, targets: [target], dc, ability: cfg.SAVE_ABILITY,
                 name: cfg.SAVE_ITEM_NAME, img: img ?? cfg.SAVE_ITEM_IMG, label: LABEL });
  const failed = await outcome;

  if (failed === null) { note("warn", cfg, `спасбросок ${target.name} не дождался.`); return; }
  if (failed === false) return LOG("спасбросок пройден");
  if (kit.isImmune(target.actor, cfg.STATUS_ID)) return note("info", cfg, `${target.name} невосприимчив к ошеломлению.`);

  const landed = cfg.STUN_ANIM ? playStunAnimation(monk, target, cfg) : null;
  if (landed) await Promise.race([landed, kit.wait(cfg.STUN_ANIM_FAILSAFE_MS)]);
  else await kit.wait(cfg.APPLY_DELAY_MS);

  const effectId = await applyStun(monk, target, cfg);
  if (!effectId) return;
  LOG(`${target.name} в шоке до конца следующего хода ${monk.name}`);
}

function animName(cfg, monk, target) { return `${cfg.ANIM_PREFIX}-${monk.id}-${target.id}`; }

async function applyStun(monk, target, cfg) {
  const kit = K(), dur = D();
  const tActor = target.actor;
  const name = animName(cfg, monk, target);

  // повторный удар того же монаха — старый эффект снимаем (durations погасит тряску)
  const dupes = tActor.effects.filter(e => e.flags?.world?.[cfg.FLAG_KEY]?.monkActorId === monk.actor.id).map(e => e.id);
  if (dupes.length) await kit.removeEffects(tActor, dupes);
  try { Sequencer.EffectManager.endEffects({ name }); } catch (_) {}   // сирота от старых версий

  let data = kit.buildStatusEffect(cfg.STATUS_ID, {
    name: cfg.EFFECT_NAME,
    origin: monk.actor.uuid,
    duration: game.combat?.started
      ? { rounds: 2, startRound: game.combat.round, startTurn: game.combat.turn }   // индикатор в панели
      : { seconds: cfg.OUT_OF_COMBAT_SECONDS },
    flags: { world: { [cfg.FLAG_KEY]: { monkTokenId: monk.id, monkActorId: monk.actor.id } } },
  });
  // «до конца СЛЕДУЮЩЕГО хода монаха» — снимает ГМ-сторона, тикает сама
  data = dur ? dur.link(data, {
    expire: { source: monk, on: "turnEnd" },
    seconds: cfg.OUT_OF_COMBAT_SECONDS,
    anims: cfg.SHAKE ? [name] : [],
    label: LABEL,
  }) : data;

  const id = await kit.createEffect(tActor, data, { label: LABEL, speaker: ChatMessage.getSpeaker({ token: monk.document }) });
  if (!id) {
    note("warn", cfg, `не хватило прав повесить состояние на ${target.name} — отправлена просьба ГМу.`);
    return null;
  }
  if (cfg.SHAKE) playShake(target, name, cfg);
  return id;
}

// ═══ ци ═══════════════════════════════════════════════════
function findKi(actor, cfg) {
  const kit = K();
  const items = actor.items.filter(i => {
    if (!(Number(i.system?.uses?.max) > 0)) return false;
    const n = String(i.name ?? "").toLowerCase();
    if (cfg.FEATURE_KEYS.some(k => n.includes(k))) return false;
    return kit.nameMatches(i.name, cfg.KI_KEYS);
  }).sort((a, b) => (a.type === "feat" ? 0 : 1) - (b.type === "feat" ? 0 : 1));
  const it = items[0];
  if (it) {
    const u = it.system.uses, max = Number(u.max) || 0;
    const value = Number.isFinite(Number(u.value)) ? Number(u.value) : max - (Number(u.spent) || 0);
    return { kind: "item", doc: it, label: it.name, value, max };
  }
  const res = actor.system?.resources ?? {};
  for (const key of ["primary", "secondary", "tertiary"]) {
    const r = res[key];
    if (!r || !(Number(r.max) > 0) || !kit.nameMatches(r.label, cfg.KI_KEYS)) continue;
    return { kind: "resource", key, label: r.label, value: Number(r.value) || 0, max: Number(r.max) };
  }
  return null;
}

async function spendKi(actor, cfg) {
  const ki = findKi(actor, cfg);
  if (!ki) {
    return await foundry.appv1.api.Dialog.confirm({
      title: LABEL,
      content: `<p>Не нашёл очки ци у <b>${actor.name}</b> (предмет или ресурс «Ци»/«Ki»/«Focus»).</p><p>Продолжить без списания?</p>`,
      yes: () => true, no: () => false, defaultYes: false,
    });
  }
  if (ki.value < cfg.KI_COST) { note("warn", cfg, `не хватает ци (${ki.value}/${ki.max}).`); return false; }
  try {
    if (ki.kind === "item") {
      const u = ki.doc.system.uses;
      if (u.spent !== undefined) await ki.doc.update({ "system.uses.spent": (Number(u.spent) || 0) + cfg.KI_COST });
      else await ki.doc.update({ "system.uses.value": ki.value - cfg.KI_COST });
    } else {
      await actor.update({ [`system.resources.${ki.key}.value`]: ki.value - cfg.KI_COST });
    }
    LOG(`списано ${cfg.KI_COST} ци → осталось ${ki.value - cfg.KI_COST}`);
    return true;
  } catch (err) {
    WARN("списать ци не вышло:", err);
    note("warn", cfg, "не удалось списать ци — см. консоль.");
    return false;
  }
}

function resolveDC(actor, cfg) {
  const o = K().validDC(cfg.DC_OVERRIDE);
  if (o) return o;
  const prof = Number(actor.system?.attributes?.prof) || 2;
  const mod  = Number(actor.system?.abilities?.[cfg.DC_ABILITY]?.mod) || 0;
  return 8 + prof + mod;
}

// ═══ анимация ошеломления (.eskie «Stunning Fist», без dizzy stars) ═══
// Настоящие токены гасятся alpha по лестнице прав (свой → teleport.place),
// их заменяют подвижные копии. Возвращает промис «кулак дошёл» — по
// таймлайну секвенции, а не по часам от запуска (PATTERNS §48).
function playStunAnimation(monk, target, cfg) {
  let onLanded = null;
  const landed = new Promise(r => { onLanded = r; });
  const has = f => K().has(f);
  try {
    if (typeof Sequence === "undefined") { onLanded(); return landed; }
    const F = cfg.FX;
    const mid = { x: (target.center.x - monk.center.x) * 0.25, y: (target.center.y - monk.center.y) * 0.25 };
    const sx = monk.document.texture.scaleX, sy = monk.document.texture.scaleY;
    const seq = new Sequence();

    seq.thenDo(() => scheduleAlpha(monk, target, cfg));

    const trail = () => seq.effect()
      .copySprite(target)
      .attachTo(target, { bindAlpha: false })
      .animateProperty("sprite", "position.x", { from: 0, to: sx * mid.x + 0.5, duration: 100, ease: "easeOutExpo", delay: 1350 })
      .animateProperty("sprite", "position.y", { from: 0, to: sy * mid.y + 0.5, duration: 100, ease: "easeOutExpo", delay: 1350 })
      .animateProperty("sprite", "rotation",   { from: 0, to: 45,  duration: 150, ease: "easeOutCubic", delay: 1300 })
      .animateProperty("sprite", "rotation",   { from: 0, to: -45, duration: 350, ease: "easeOutBack",  delay: 1450 })
      .animateProperty("sprite", "position.x", { from: 0, to: -sx * mid.x - 0.5, duration: 250, ease: "easeInOutQuad", delay: 1450 })
      .animateProperty("sprite", "position.y", { from: 0, to: -sy * mid.y - 0.5, duration: 250, ease: "easeInOutQuad", delay: 1450 })
      .scaleToObject(1, { considerTokenScale: true });

    trail().fadeIn(200, { delay: 1250 }).fadeOut(500)
      .loopProperty("sprite", "position.x", { from: -0.05, to: 0.05, duration: 50, pingPong: true, gridUnits: true })
      .opacity(0.25).duration(2500);
    trail().duration(cfg.STUN_ANIM_COPY_MS).fadeOut(cfg.STUN_ANIM_COPY_FADE);

    seq.effect()
      .copySprite(monk)
      .attachTo(monk, { bindAlpha: false })
      .animateProperty("sprite", "position.x", { from: 0, to: sx * mid.x, duration: 100, ease: "easeOutExpo", delay: 1250 })
      .animateProperty("sprite", "position.y", { from: 0, to: sy * mid.y, duration: 100, ease: "easeOutExpo", delay: 1250 })
      .animateProperty("sprite", "position.x", { from: 0, to: -sx * mid.x, duration: 350, ease: "easeInOutQuad", delay: 1350 })
      .animateProperty("sprite", "position.y", { from: 0, to: -sy * mid.y, duration: 350, ease: "easeInOutQuad", delay: 1350 })
      .scaleToObject(1, { considerTokenScale: true })
      .duration(cfg.STUN_ANIM_COPY_MS)
      .fadeOut(cfg.STUN_ANIM_COPY_FADE);

    if (has(F.CHARGE_FLASH)) seq.effect().file(F.CHARGE_FLASH).atLocation(monk, { offset: { y: 0 }, gridUnits: true })
      .scaleToObject(0.5).playbackRate(2).fadeOut(100).zIndex(2);
    if (has(F.AURA)) seq.effect().file(F.AURA).attachTo(monk, { bindAlpha: false })
      .scaleToObject(2.1, { considerTokenScale: true }).fadeIn(1000).opacity(0.75).startTime(1500);
    if (has(F.INWARD)) seq.effect().file(F.INWARD).attachTo(monk).opacity(0.35).scaleToObject(1.5)
      .filter("ColorMatrix", { saturate: 1 }).fadeIn(500).duration(1500).mask(monk).fadeOut(250);
    if (has(F.FLOWER)) seq.effect().file(F.FLOWER).atLocation(monk).scaleToObject(0.75)
      .duration(1500).fadeOut(250).opacity(1).zIndex(1).waitUntilFinished(-1250);
    else seq.wait(250);

    seq.wait(750);

    seq.thenDo(() => setTimeout(() => onLanded(), cfg.STUN_ANIM_HIT_MS));
    if (has(F.SLICE)) seq.effect().delay(100).file(F.SLICE).atLocation(target).scaleToObject(5)
      .rotateTowards(monk).spriteOffset({ x: -3 }, { gridUnits: true }).playbackRate(1.5).opacity(0.5).belowTokens();
    if (has(F.VELOCITY)) seq.effect().file(F.VELOCITY).atLocation(target).scaleToObject(3).rotateTowards(monk)
      .playbackRate(1.25).spriteOffset({ x: -2 }, { gridUnits: true }).opacity(0.5).zIndex(5);
    if (has(F.FIST)) seq.effect().file(F.FIST)
      .atLocation(monk, { offset: { x: -0.75, y: -0.2 }, gridUnits: true, local: true })
      .rotateTowards(target, { randomOffset: 0.15 }).scaleToObject(3)
      .spriteOffset({ x: -0.3 - (monk.document.width - 1), y: -0.2 * monk.document.width }, { gridUnits: true })
      .zIndex(2);
    if (has(F.LEAVES)) seq.effect().file(F.LEAVES).scaleIn(0, 500, { ease: "easeOutCubic" })
      .filter("ColorMatrix", { saturate: 1, hue: -105 }).scaleToObject(0.75).fadeOut(2000).atLocation(monk).zIndex(1);

    seq.canvasPan().delay(250).shake({ duration: 250, strength: 2, rotation: false });

    if (has(F.IMPACT)) seq.effect().file(F.IMPACT).scaleIn(0, 100, { ease: "easeOutCubic" })
      .scaleToObject(2.5).atLocation(target).randomRotation();
    if (has(F.GROUND)) seq.effect().file(F.GROUND).scaleIn(0, 100, { ease: "easeOutCubic" })
      .scaleToObject(2.5).atLocation(target).randomRotation().belowTokens();

    seq.play({ preload: true });
    return landed;
  } catch (err) {
    WARN("анимация ошеломления пропущена:", err);
    showAll();
    onLanded();
    return landed;
  }
}

function scheduleAlpha(monk, target, cfg) {
  if (!cfg.STUN_ANIM_HIDE_TOKENS) return;
  for (const tok of [monk, target]) {
    const doc = tok.document;
    if (!ALPHA.has(doc.uuid)) ALPHA.set(doc.uuid, doc.alpha ?? 1);
    const lag = doc.isOwner ? 0 : cfg.STUN_ANIM_LAG_MS;          // чужой токен идёт через ГМа
    const hideAt = Math.max(0, cfg.STUN_ANIM_HIDE_AT - lag);
    const showAt = Math.max(hideAt + 100, cfg.STUN_ANIM_SHOW_AT - lag);
    setTimeout(() => setAlpha(tok, 0), hideAt);
    setTimeout(() => restoreAlpha(doc.uuid), showAt);
  }
  setTimeout(showAll, cfg.STUN_ANIM_FAILSAFE_MS);                // страховка
}
function restoreAlpha(uuid) {
  if (!ALPHA.has(uuid)) return;
  const alpha = ALPHA.get(uuid); ALPHA.delete(uuid);
  const doc = foundry.utils.fromUuidSync(uuid);
  if (doc?.object) setAlpha(doc.object, alpha ?? 1);
}
function showAll() { for (const uuid of [...ALPHA.keys()]) restoreAlpha(uuid); }

function setAlpha(tok, alpha) {
  try {
    const doc = tok?.document;
    if (!doc) return;
    if (doc.isOwner) { doc.update({ alpha }, { animate: false }).catch(err => WARN("alpha:", err)); return; }
    const TP = K().hubMod("teleport");
    if (!TP) return LOG(`нет прав на alpha ${tok.name} и хаб недоступен — токен не прячем`);
    TP.place([{ uuid: doc.uuid, changes: { alpha }, context: { animate: false } }]).catch(err => WARN("alpha через хаб:", err));
  } catch (err) { WARN("setAlpha:", err); }
}

// ═══ тряска: копия токена дрожит поверх него (§48) ════════
function playShake(target, name, cfg) {
  try {
    if (typeof Sequence === "undefined") return;
    try { Sequencer.EffectManager.endEffects({ name }); } catch (_) {}
    const amp = (canvas.grid?.size ?? 100) * cfg.SHAKE_AMP;
    new Sequence().effect()
      .name(name)
      .copySprite(target)
      .attachTo(target, { bindAlpha: false, bindVisibility: true, bindRotation: true })
      .scaleToObject(1, { considerTokenScale: true })
      .loopProperty("sprite", "position.x", { from: -amp, to: amp, duration: cfg.SHAKE_X_MS, pingPong: true })
      .loopProperty("sprite", "position.y", { from: -amp * 0.7, to: amp * 0.7, duration: cfg.SHAKE_Y_MS, pingPong: true })
      .loopProperty("sprite", "angle", { from: -cfg.SHAKE_ROT, to: cfg.SHAKE_ROT, duration: cfg.SHAKE_ROT_MS, pingPong: true })
      .zIndex(1)
      .persist()
      .play();
  } catch (err) { WARN("тряска пропущена:", err); }
}

// ═══ серия ударов руками (§21) ════════════════════════════
function playBlow(monk, target, hit, { cfg: over = {} } = {}) {
  const cfg = { ...CFG, ...over };
  try {
    if (typeof Sequence === "undefined") return;
    const blows = cfg.BLOWS.filter(f => K().has(f));
    if (!blows.length) return WARN("ни одного файла удара в базе Sequencer — пропуск");

    const series = [];
    let prev = null;
    for (let i = 0, n = randInt(cfg.N_MIN, cfg.N_MAX); i < n; i++) {
      const file = pick(blows);
      let mirror = Math.random() < 0.5;
      if (prev && file === prev.file) mirror = !prev.mirror;
      series.push({ file, mirror }); prev = { file, mirror };
    }
    const tilt = hit ? makeTilter(target, cfg) : null;

    let seq = new Sequence();
    series.forEach((b, i) => {
      if (tilt) seq = seq.thenDo(() => { tilt(); });
      let e = seq.effect().file(b.file).atLocation(monk).stretchTo(target)
        .playbackRate(rand(cfg.RATE_MIN, cfg.RATE_MAX)).fadeIn(80).fadeOut(200);
      if (b.mirror) e = e.mirrorY();
      if (!hit) e = e.missed();
      seq = e;
      if (i < series.length - 1) seq = seq.waitUntilFinished(cfg.OVERLAP);
    });
    seq.play();
  } catch (err) { WARN("анимация удара пропущена:", err); }
}

function makeTilter(target, cfg) {
  const doc = target.document;
  const r0 = doc.rotation ?? 0;
  const own = doc.isOwner;
  const hub = own ? null : K().hubMod("teleport");
  if (!own && !hub) return null;
  let gen = 0;
  const upd = async (rotation, duration) => {
    const context = { animate: true, animation: { duration } };
    if (own) await doc.update({ rotation }, context);
    else await hub.place([{ uuid: doc.uuid, changes: { rotation }, context }]);
  };
  return async () => {
    const my = ++gen;
    try {
      let sign = Math.random() < 0.5 ? 1 : -1;
      for (let i = 0; i < cfg.TILT_N; i++) {
        if (my !== gen) return;
        const ampMax = cfg.TILT_DEG * (cfg.TILT_N - i) / cfg.TILT_N;
        await upd(r0 + rand(ampMax * 0.5, ampMax) * sign, rand(cfg.TILT_STEP * 0.7, cfg.TILT_STEP * 1.3));
        sign = -sign;
      }
      if (my === gen) await upd(r0, cfg.TILT_STEP);
    } catch (err) {
      WARN("наклон цели:", err);
      if (my === gen) upd(r0, cfg.TILT_STEP).catch(() => {});
    }
  };
}

// ═══ регистрация ═════════════════════════════════════════
GMHub.register({
  name: "stunning",
  local: {
    version: () => VERSION,
    CFG,
    offer,
    playBlow,
    findKi: (actor, over = {}) => findKi(actor, { ...CFG, ...over }),
    resolveDC: (actor, over = {}) => resolveDC(actor, { ...CFG, ...over }),
  },
  onReady: () => LOG(`готов v${VERSION}`),
});
