// Dancing Sword v1.0.2 — transparent token + broadcast Sequencer body, like Flaming Sphere.
import GMHub from "../core.js";
const SCOPE = "gm-hub", KEY = "dancingSword";
const log = (...a) => console.log("gm-hub/dancing-sword |", ...a);
const queues = new Map();
const RAPIER_FX = "jb2a.spiritual_weapon.rapier.01.simple.01";
const visualStarting = new Set();
const state = t => t.getFlag(SCOPE, KEY);
function center(t) {
  const g = t.parent.grid.size;
  return { x: t.x + t.width * g / 2, y: t.y + t.height * g / 2, elevation: t.elevation };
}
function distance(scene, a, b) {
  return Math.hypot((a.x - b.x) / scene.grid.size * scene.grid.distance,
    (a.y - b.y) / scene.grid.size * scene.grid.distance, (a.elevation ?? 0) - (b.elevation ?? 0));
}
function find(itemUuid) {
  for (const scene of game.scenes) {
    const t = scene.tokens.find(t => state(t)?.itemUuid === itemUuid);
    if (t) return t;
  }
  return null;
}
function visualName(doc) { return `dancing-rapier-${doc.id}`; }
function checkVisual() {
  if (typeof Sequence === "undefined" || typeof Sequencer === "undefined")
    throw new Error("Рапира: нужен активный Sequencer 4.x");
  if (!Sequencer.Database.entryExists(RAPIER_FX))
    throw new Error(`Рапира: ключ не найден в базе Sequencer: ${RAPIER_FX}`);
}
function playBody(doc) {
  checkVisual();
  const name = visualName(doc);
  if (visualStarting.has(name) || Sequencer.EffectManager.getEffects({ name }).length) return;
  visualStarting.add(name);
  try {
    // Do not await the lifetime of the animation. Mechanics must proceed immediately.
    const play = new Sequence().effect().name(name).file(RAPIER_FX)
      .attachTo(doc, { bindRotation: false, bindVisibility: true, bindAlpha: false })
      .scaleToObject(1.5).fadeIn(300).persist().play();
    Promise.resolve(play).catch(e => {
      console.error("gm-hub/dancing-sword | тело рапиры", e);
      ui.notifications.error("Рапира: Sequencer не смог запустить анимацию — см. F12.");
    }).finally(() => visualStarting.delete(name));
    log("тело рапиры:", RAPIER_FX, doc.uuid);
  } catch (e) { visualStarting.delete(name); throw e; }
}
async function endBody(doc) {
  if (typeof Sequencer !== "undefined") await Sequencer.EffectManager.endEffects({ name: visualName(doc) });
}
async function card(text) {
  log(text);
  await ChatMessage.create({ flags:{"gm-hub":{notice:true}}, content: `<p><b>Пляшущая рапира.</b> ${text}</p>` });
}
async function drop(t, reason) {
  await endBody(t);
  await t.update({ name: "Рапира — на земле", alpha: 1, [`flags.${SCOPE}.${KEY}.mode`]: "ground" });
  await card(reason);
}
async function syncActor(t, owner) {
  // An unlinked, isolated mechanical snapshot: never gives the sword the owner's HP pool.
  const data = owner.toObject();
  // Copy source state as ActorDelta, without firing create/delete effect macros.
  // Lifetime/cleanup flags belong exclusively to the real owner's effects.
  for (const effect of data.effects ?? []) {
    if (effect.flags?.[SCOPE]) {
      delete effect.flags[SCOPE].dur;
      delete effect.flags[SCOPE].durTemplate;
    }
  }
  await t.update({ delta: { name: data.name, type: data.type, system: data.system,
    ownership: data.ownership, flags: data.flags, items: data.items, effects: data.effects } }, { recursive: false });
}
async function action({ op, itemUuid, ownerUuid, point, attackId, freeHand = false }) {
  const item = await foundry.utils.fromUuid(itemUuid);
  if (!item?.actor) throw new Error("Предмет владельца не найден");
  let t = find(itemUuid);
  const owner = await foundry.utils.fromUuid(t ? state(t).ownerUuid : ownerUuid);
  if (!owner?.actor || owner.actor.uuid !== item.actor.uuid) throw new Error("Токен владельца не найден");
  if (op === "launch" || op === "move") {
    if (op === "launch" && t) throw new Error("Рапира уже вне руки");
    if (op === "move" && (!t || state(t).mode !== "flying" || state(t).attacks >= 4)) throw new Error("Рапира не может лететь");
    const scene = owner.parent, start = t ? center(t) : center(owner);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Некорректная точка");
    point.elevation ??= owner.elevation;
    if (t && t.parent.id !== scene.id) throw new Error("Рапира на другой сцене");
    if (distance(scene, start, point) > 30.01 || distance(scene, center(owner), point) > 30.01)
      throw new Error("Не более 30 футов полёта и 30 футов от владельца");
    const pos = { x: point.x - scene.grid.size / 2, y: point.y - scene.grid.size / 2, elevation: point.elevation };
    if (!t) {
      const proto = (await owner.actor.getTokenDocument()).toObject();
      delete proto._id;
      Object.assign(proto, pos, { name: "Рапира — парит (0/4)", actorLink: false, width: 1, height: 1, alpha: 0,
        texture: { src: item.img }, sight: { enabled: false }, light: { dim: 0, bright: 0 },
        displayBars: 0, bar1: { attribute: null }, bar2: { attribute: null },
        flags: { [SCOPE]: { [KEY]: { itemUuid, ownerUuid: owner.uuid, mode: "flying", attacks: 0, seen: [] } } } });
      [t] = await scene.createEmbeddedDocuments("Token", [proto]);
    } else await t.update({ ...pos, alpha: 0 }, { animate: false });
    await syncActor(t, owner.actor);
  } else if (op === "count") {
    if (!t || state(t).mode !== "flying") return null;
    const s = state(t);
    if (!attackId || s.seen.includes(attackId)) return t.uuid;
    const attacks = Math.min(4, s.attacks + 1);
    await t.update({ name: `Рапира — парит (${attacks}/4)`,
      [`flags.${SCOPE}.${KEY}.attacks`]: attacks, [`flags.${SCOPE}.${KEY}.seen`]: [...s.seen, attackId] });
  } else if (op === "catch") {
    if (!t || t.parent.id !== owner.parent.id || distance(t.parent, center(t), center(owner)) > 5.01)
      throw new Error("Чтобы схватить рапиру, подойдите в пределах 5 футов");
    if (!freeHand) throw new Error("Нужна свободная рука");
    await endBody(t);
    await t.delete();
    await card("Владелец забрал рапиру в руку. Полёт окончен.");
    return true;
  } else if (op === "return") {
    if (!t || state(t).attacks < 4) throw new Error("Возврат после четвёртой атаки ещё не наступил");
    if (!point || distance(t.parent, center(t), point) > 30.01) throw new Error("Возврат — не более 30 футов");
    if (freeHand && distance(t.parent, center(owner), point) < 0.1) {
      await endBody(t);
      await t.delete();
      await card("После четвёртой атаки рапира вернулась в руку.");
      return true;
    }
    await t.update({ x: point.x - t.parent.grid.size / 2, y: point.y - t.parent.grid.size / 2 }, { animate: false });
    await drop(t, "После четвёртой атаки рапира упала в отмеченной точке. Заберите её перед новым запуском.");
  } else throw new Error("Неизвестная операция");
  return t.uuid;
}
function serial(key, fn) {
  const p = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, p);
  return p.finally(() => { if (queues.get(key) === p) queues.delete(key); });
}
async function sweep() {
  if (game.users.activeGM?.id !== game.user.id) return;
  for (const scene of game.scenes) for (const t of scene.tokens.filter(t => state(t)?.mode === "flying")) {
    await serial(state(t).itemUuid, async () => {
      if (!scene.tokens.has(t.id) || state(t)?.mode !== "flying") return;
      const owner = await foundry.utils.fromUuid(state(t).ownerUuid);
      if (!owner || owner.parent.id !== scene.id || distance(scene, center(owner), center(t)) > 30.01)
        await drop(t, "Владелец оказался дальше 30 футов или его токен удалён: рапира перестала парить.");
    }).catch(e => console.error("gm-hub/dancing-sword | sweep", e));
  }
}
GMHub.register({
  name: "dancingSword",
  local: { find, center, distance, state, checkVisual, playBody },
  gm: { action: args => serial(args.itemUuid, async () => {
    try { return await action(args); }
    catch (e) { console.error("gm-hub/dancing-sword |", e); return { error: e.message }; }
  }) },
  onReady: () => {
    Hooks.on("updateToken", (t, change) => {
      if (["x", "y", "elevation"].some(k => k in change)) void sweep();
    });
    Hooks.on("deleteToken", t => {
      void sweep();
      if (state(t) && game.users.activeGM?.id === game.user.id)
        void endBody(t).catch(e => console.error("gm-hub/dancing-sword | cleanup", e));
    });
    void sweep();
    log("готов v1.0.2");
  }
});
