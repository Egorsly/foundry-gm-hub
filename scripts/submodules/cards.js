// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "cards"  v1.3.1
//
//  Карточка в чате «бросок уже сделан — ГМ применяет кнопкой».
//  Макрос кладёт в сообщение флаг flags["gm-hub"].card с готовыми
//  числами урона и данными эффектов; ГМ в карточке видит, по кому
//  попало, может снять/поставить галочку цели (Щит, ошибка в КД)
//  и жмёт «Применить» — урон уходит через actor.applyDamage
//  (сопротивления/иммунитеты считает dnd5e), эффекты — на актора,
//  сроки — через gm-hub/durations.
//
//  Хук renderChatMessage живёт здесь, в модуле: у ГМа он есть всегда
//  и переживает F5 (в макросе он был бы только у кастера).
//
//  РАЗМЕТКА В content (макрос рисует сам):
//    [data-gmhub-apply]                 кнопка «Применить»
//    input[data-gmhub-target="<key>"]   галочка цели (checked = применять)
//    input[data-gmhub-choice="<group>"] радио выбора (value = key цели, "" = никому)
//    .gmhub-gm-only                     видно только ГМу (у игроков удаляется)
//    <div class="gmhub-card-status"></div>  сюда пишется итог применения
//
//  ФЛАГ flags["gm-hub"].card:
//  {
//    v: 1, label, applied: false,
//    sourceActorUuid, sourceTokenUuid,
//    targets: [{ key, name, tokenUuid, actorUuid,
//                damage: [{ value, type, properties: ["mgc"] }],
//                effects: [effectData] }],             // каждому отмеченному
//    choices: [{ group, label,
//                perTarget: { <key>: effectData },     // одному выбранному
//                replace: { path: "world.lanceOfLethargy.casterActorId", value },  // снять прошлый такой же
//                once: { actorUuid, scope: "world", key, turnKey } }]   // «раз в ход»
//  }
//  В effectData можно положить __link: { expire: { on: "turnEnd" }, seconds: 12 } —
//  срок привяжется к источнику (sourceTokenUuid) В МОМЕНТ ПРИМЕНЕНИЯ:
//  durations сам посчитает тики по тому, чей сейчас ход.
//
//  API:
//    const C = game.modules.get("gm-hub").api.lib("cards");
//    C.version();
//    await C.apply(messageId);   // то же, что кнопка (только ГМ)
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const VERSION = "1.3.1";
const SCOPE = "gm-hub", KEY = "card";
const LOG  = (...a) => console.log("gm-hub/cards |", ...a);
const WARN = (...a) => console.warn("gm-hub/cards |", ...a);

const busy = new Set();   // id сообщений, которые сейчас применяются
const done = new Set();   // уже применённые в этой сессии — до перерисовки с новым флагом

// ═══ отрисовка ════════════════════════════════════════════
Hooks.on("renderChatMessageHTML", (message, html) => {
  try {
    const card = message.getFlag?.(SCOPE, KEY);
    if (!card) return;
    const root = html?.[0] ?? html;
    if (!root?.querySelectorAll) return;

    if (!game.user.isGM) {
      root.querySelectorAll(".gmhub-gm-only").forEach(el => el.remove());
      return;
    }

    GMHub.lib?.("cardUI")?.legacy(root,card,card.applied || message.getFlag(SCOPE,"startedApply"));
    const btn = root.querySelector("[data-gmhub-apply]");
    const inputs = root.querySelectorAll("[data-gmhub-target], [data-gmhub-choice]");

    if (card.applied || message.getFlag(SCOPE,"startedApply")) {
      inputs.forEach(i => { i.disabled = true; });
      if (btn && (!card.applied || card.review)) { btn.disabled=true; btn.textContent=card.applied ? "Нужна сверка" : "Начато · повтор заблокирован"; }
      else if (btn) { btn.disabled = true; btn.innerHTML = `<i class="fas fa-check"></i> Применено`; }
      return;
    }

    btn?.addEventListener("click", ev => {
      ev.preventDefault();
      ev.stopPropagation();
      apply(message.id, root).catch(err => {
        console.error("gm-hub/cards | применение упало:", err);
        ui.notifications.error("GM Hub: применение карточки упало — см. консоль.");
      });
    });
  } catch (err) {
    console.error("gm-hub/cards | renderChatMessage:", err);
  }
});

// ═══ применение ═══════════════════════════════════════════
async function resolveActor(uuid) {
  if (!uuid) return null;
  try {
    const doc = await foundry.utils.fromUuid(uuid);
    return doc?.actor ?? (doc?.documentName === "Actor" ? doc : null);
  } catch (_) { return null; }
}

function linkEffect(data, srcToken) {
  const out = foundry.utils.deepClone(data);
  const spec = out.__link;
  delete out.__link;
  if (!spec) return out;
  const D = GMHub.lib?.("durations") ?? null;
  if (!D) { WARN(`durations нет — «${out.name}» снимется только по раундам`); return out; }
  return D.link(out, {
    expire: spec.expire && srcToken ? { source: srcToken, on: spec.expire.on ?? "turnEnd" } : undefined,
    seconds: spec.seconds,
    label: spec.label ?? out.name,
  });
}

// Мистический заряд. Только ГМ по кнопке, направление вычисляем на сцене.
function blastTurnValid(src, key) {
  const c = game.combat;
  if (!src?.actor) return false;
  if (key === "nc") return !c?.started;
  return !!c?.started && c.combatant?.tokenId === src.id &&
    (!c.scene?.id || c.scene.id === src.parent.id) &&
    key === `${c.id}:${c.round}:${c.combatant.id}`;
}

function blastDestination(src, dst, feet) {
  const grid = canvas.scene.grid, size = canvas.grid.size;
  const dx = dst.x - src.x + (dst.width - src.width) * size / 2;
  const dy = dst.y - src.y + (dst.height - src.height) * size / 2;
  const span = grid.type === 1 ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy);
  if (!span || !grid.distance || !dst.object) return null;
  const rect = canvas.dimensions.sceneRect;
  const origin = { x: dst.x + dst.width*size/2, y: dst.y + dst.height*size/2 };
  let best = null;
  const distance=Math.abs(feet);
  const step=Math.max(1,grid.distance);
  for (let n=Math.min(step,distance); n<=distance; n=Math.min(n+step,distance)) {
    const ratio = Math.sign(feet) * n * size / grid.distance / span;
    if (ratio <= -1) break;
    const x = Math.round(dst.x + dx*ratio), y = Math.round(dst.y + dy*ratio);
    if (x < rect.x || y < rect.y || x + dst.width*size > rect.right || y + dst.height*size > rect.bottom) break;
    const center = { x: x + dst.width*size/2, y: y + dst.height*size/2 };
    if (dst.object.checkCollision(center, { origin, type: "move", mode: "any" })) break;
    if (canvas.scene.tokens.some(o => o.id !== dst.id && o.elevation === dst.elevation &&
        x < o.x + o.width*size && x + dst.width*size > o.x &&
        y < o.y + o.height*size && y + dst.height*size > o.y)) break;
    best = { x, y, n };
    if (n===distance) break;
  }
  return best;
}

async function blastMoves(src, target, report, step = (_label, operation) => operation()) {
  const dst = await foundry.utils.fromUuid(target.tokenUuid);
  if (!dst || dst.parent !== src.parent || src.parent !== canvas.scene || !dst.object)
    throw Error("Сцена или токен недоступны");
  const once = target.blast.grasp;
  const key = "graspOfHadarUsed";
  let pulls = 0, pushes = 0;
  for (const feet of target.blast.moves.slice(0,Math.min(32,target.damage.length+1))) {
    if (!Number.isInteger(feet) || !feet || Math.abs(feet)>100) continue;
    if (feet < 0) {
      if (++pulls > 1 || !once || !blastTurnValid(src, once.turnKey) ||
          (once.turnKey !== "nc" && src.actor.getFlag("world", key)?.turnKey === once.turnKey)) {
        report.push("Хватка Хадара недоступна в этот ход");
        continue;
      }
    } else if (++pushes > target.damage.length) continue;
    const pos = blastDestination(src, dst, feet);
    const label = feet < 0 ? "Хватка Хадара" : "толчок";
    if (!pos || !await step(target.name+" · "+label+" "+pos.n+" фт", () => dst.move({ x: pos.x, y: pos.y }, { forced: true, bg3hud:{ignoreMovement:true} }))) {
      report.push(`${target.name}: ${label} заблокирован`);
      continue;
    }
    if (feet < 0 && once.turnKey !== "nc")
      await step(target.name+" · расход Хватки", () => src.actor.setFlag("world", key, { turnKey: once.turnKey, at: Date.now() }));
    report.push(`${target.name}: ${label} ${pos.n} фт`);
  }
}

function stepJournal(message) {
  let seq=0;
  let queue=Promise.resolve();
  return function step(label,operation) {
    const run=async()=>{
      if(game.users.activeGM?.id!==game.user.id) throw Error("Сменился активный ГМ");
      const key="flags.gm-hub.progress.op"+(++seq);
      const info={label,gm:game.user.id,at:Date.now()};
      await message.update({[key]:{...info,state:"running"}});
      if(game.users.activeGM?.id!==game.user.id) throw Error("Сменился активный ГМ");
      let result;
      try { result=await operation(); }
      catch(err) {
        await message.update({[key]:{...info,state:"review"}});
        throw err;
      }
      await message.update({[key]:{...info,state:"done"}});
      return result;
    };
    queue=queue.then(run,run);
    return queue;
  };
}
const blastBusy = new Set();

async function apply(messageId, root = null) {
  if (!game.user.isGM) { ui.notifications.warn("Применить может только ГМ."); return false; }
  const msg = game.messages.get(messageId);
  const card = foundry.utils.deepClone(msg?.getFlag?.(SCOPE, KEY) ?? null);
  if (!card) { WARN("в сообщении нет карточки:", messageId); return false; }
  if (card.applied || done.has(messageId)) { ui.notifications.info("Карточка уже применена."); return false; }
  if (game.users.activeGM?.id !== game.user.id) {
    ui.notifications.warn("Карточку применяет только активный ГМ."); return false;
  }
  if (busy.has(messageId)) return false;
  if (msg.getFlag(SCOPE,"startedApply")) {
    ui.notifications.warn("Применение прервано. Проверьте уже выполненные операции, повторный запуск заблокирован.");
    console.warn("gm-hub/cards | прервано",msg.getFlag(SCOPE,"progress"));
    return false;
  }
  const reactions=GMHub.lib("hitReaction");
  const block=reactions.blocked(messageId);
  if(block){ui.notifications.warn(block);return false;}
  const blast = card.targets?.some(t => t.blast);
  if (blast && blastBusy.has(card.sourceActorUuid)) {
    ui.notifications.warn("Дождитесь применения предыдущего залпа.");
    return false;
  }
  if (blast) blastBusy.add(card.sourceActorUuid);
  busy.add(messageId);

  try {
    root ??= document.querySelector(`.chat-message[data-message-id="${messageId}"]`);

    // какие цели отмечены (нет разметки — по флагу checked из карточки)
    const boxes = root ? [...root.querySelectorAll("[data-gmhub-target]")] : [];
    const checked = boxes.length
      ? new Set(boxes.filter(b => b.checked).map(b => b.dataset.gmhubTarget))
      : new Set(card.targets.filter(t => t.checked).map(t => t.key));

    const view=GMHub.lib?.("cardUI"),factor=view?.snapshot(root)??(()=>1);
    const picks = {};
    for (const ch of card.choices ?? []) {
      const el = root?.querySelector(`[data-gmhub-choice="${ch.group}"]:checked`);
      picks[ch.group] = el ? el.value : (ch.default ?? "");
    }

    const srcTokenDoc = card.sourceTokenUuid ? await foundry.utils.fromUuid(card.sourceTokenUuid).catch(() => null) : null;
    const report = [];
    if (blast && card.targets.some(t => checked.has(t.key) && t.blast?.moves?.length) &&
        (!srcTokenDoc || srcTokenDoc.parent !== canvas.scene)) {
      ui.notifications.warn("Откройте сцену заклинателя для проверки стен и снова нажмите «Применить».");
      return false;
    }

    const spells=GMHub.lib?.("spellCards");
    if (blast && card.targets.some(t=>checked.has(t.key) && t.damage?.some(d=>d.hex)) &&
        (!globalThis.MidiQOL?.DamageOnlyWorkflow || !spells || srcTokenDoc?.parent!==canvas.scene)) {
      ui.notifications.warn("Сглаз требует MIDI, GM Hub 2.5 и открытую сцену заклинателя.");
      return false;
    }
    if (blast) for (const t of card.targets) {
      if (!checked.has(t.key) || !t.damage?.some(d=>d.hex)) continue;
      const token=await foundry.utils.fromUuid(t.tokenUuid);
      if (!token?.object || !spells.hexOn(srcTokenDoc,token)) {
        ui.notifications.warn("Метка Сглаза изменилась. Сверьте залп вручную.");
        return false;
      }
    }
    // ── урон и общие эффекты ──
    const use=blast && card.itemUse ? {id:"blast",itemId:card.itemUse.itemId,turn:card.itemUse.turn,resource:card.itemUse.resource,level:0} : null;
    const allMissed=use && card.targets.every(t=>!t.damage?.length);
    if (!checked.size && !allMissed) { ui.notifications.info("Нет отмеченных целей."); return false; }
    if (game.users.activeGM?.id !== game.user.id) return false;
    if (use) {
      if (!srcTokenDoc?.actor || srcTokenDoc.actor.uuid!==card.sourceActorUuid ||
          !msg.author || !srcTokenDoc.actor.testUserPermission(msg.author,"OWNER"))
        throw new Error("Проверьте заклинателя Разряда и права автора.");
      spells.itemCost(use,srcTokenDoc);
    }
    const pending=reactions.blocked(messageId);
    if(pending){ui.notifications.warn(pending);return false;}
    if(msg.getFlag(SCOPE,"startedApply") || msg.getFlag(SCOPE,KEY)?.applied) return false;
    if(JSON.stringify(card)!==JSON.stringify(msg.getFlag(SCOPE,KEY))) {
      ui.notifications.warn("Карточка обновилась. Проверьте цели повторно.");return false;
    }
    let attacks;
    try { attacks=reactions.prepare(msg,card,checked,report); }
    catch(e){ui.notifications.warn(e.message);return false;}
    await msg.update({"flags.gm-hub.startedApply":{gm:game.user.id,at:Date.now(),attacks}});
    if (use) {
      await spells.payItem(use,srcTokenDoc);
      await spells.expireOnUse(srcTokenDoc.actor,"1Attack","1Spell");
      if (allMissed) report.push("Все лучи прошли мимо");
    }
    const step=stepJournal(msg);
    for (const [i,t] of (card.targets ?? []).entries()) {
      if (!checked.has(t.key)) continue;
      const a = await resolveActor(t.tokenUuid ?? t.actorUuid);
      if (!a || (attacks.length && a.uuid!==t.actorUuid)) { report.push(`${t.name}: актор не найден`); continue; }

      const parts = (t.damage ?? []).filter(d => Number(d.value) > 0 || (t.blast && d.hex));
      if (parts.length) {
        const hpBefore = a.system?.attributes?.hp?.value ?? null;
        const damage = parts.map(d => ({
          value: view?.amount(d.value,factor(i,d.type))??Number(d.value), type: d.type, properties: new Set(d.properties ?? [])
        }));
        // Сопротивление и округление отдельно для каждого попадания.
        if (t.blast) {
          for (const [index,part] of damage.entries()) {
            try {
              if (part.value>0) await step(t.name+" · урон "+part.value,()=>a.applyDamage([part]));
              const hex=parts[index].hex;
              if (hex && factor(i,"necrotic")) {
                const token=await foundry.utils.fromUuid(t.tokenUuid);
                await step(t.name+" · Сглаз",()=>spells.bonus(srcTokenDoc,token,hex,factor(i,"necrotic")));
                report.push(t.name+" · Сглаз передан MIDI, сверьте применение");
              }
            }
            catch (err) { WARN("урон луча", err); report.push(`${t.name}: проверьте урон луча (${part.value}) вручную`); }
          }
        } else if (damage.some(d=>d.value)) await step(t.name+" · урон",()=>a.applyDamage(damage.filter(d=>d.value)));
        const hpAfter = a.system?.attributes?.hp?.value ?? null;
        const lost = (hpBefore !== null && hpAfter !== null) ? hpBefore - hpAfter : null;
        report.push(`${t.name}: −${lost ?? parts.reduce((s, d) => s + Number(d.value), 0)} ПЗ`);
        LOG(`${t.name}: урон`, parts, lost !== null ? `(снято ${lost})` : "");
      }
      if (t.blast?.moves?.length) {
        try { await blastMoves(srcTokenDoc,t,report,step); }
        catch (err) { WARN("перемещение", err); report.push(`${t.name}: проверьте перемещение вручную`); }
      }
      for (const e of t.effects ?? []) {
        await step(t.name+" · "+e.name,()=>a.createEmbeddedDocuments("ActiveEffect",[linkEffect(e,srcTokenDoc)]));
        report.push(`${t.name}: «${e.name}»`);
      }
    }

    // ── выборы «одному» (Копьё летаргии и т. п.) ──
    for (const ch of card.choices ?? []) {
      const key = picks[ch.group];
      if (!key) continue;
      const t = card.targets.find(x => x.key === key);
      const data = ch.perTarget?.[key];
      if (!t || !data) continue;
      if (!checked.has(key)) { report.push(`${ch.label}: ${t.name} не отмечен — пропуск`); continue; }

      const src = ch.once?.actorUuid ? await resolveActor(ch.once.actorUuid) : null;
      if (blast && (!src || !blastTurnValid(srcTokenDoc, ch.once?.turnKey))) {
        report.push(`${ch.label}: ход изменился, пропуск`);
        continue;
      }
      if (ch.once && src && ch.once.turnKey && ch.once.turnKey !== "nc") {
        const used = src.getFlag(ch.once.scope ?? "world", ch.once.key);
        if (used?.turnKey === ch.once.turnKey) { report.push(`${ch.label}: уже было в этот ход`); continue; }
      }

      const a = await resolveActor(t.tokenUuid ?? t.actorUuid);
      if (!a || (attacks.length && a.uuid!==t.actorUuid)) { report.push(`${ch.label}: ${t.name} не найден`); continue; }

      try {
        if (ch.replace?.path) {
          const old = a.effects.filter(e => foundry.utils.getProperty(e.flags ?? {}, ch.replace.path) === ch.replace.value).map(e => e.id);
          if (old.length) await step(t.name+" · замена прежнего эффекта", () => a.deleteEmbeddedDocuments("ActiveEffect", old));
        }
        await step(t.name+" · "+ch.label,()=>a.createEmbeddedDocuments("ActiveEffect",[linkEffect(data,srcTokenDoc)]));
        if (ch.once && src && ch.once.turnKey !== "nc") await step(ch.label+" · расход в этот ход", () => src.setFlag(ch.once.scope ?? "world", ch.once.key, { turnKey: ch.once.turnKey, at: Date.now() }));
        report.push(`${ch.label}: ${t.name}`);
        LOG(`${ch.label} → ${t.name}`);
      } catch (err) {
        if (!blast) throw err;
        WARN("эффект", err);
        report.push(`${ch.label}: проверьте эффект вручную`);
      }
    }

    const adjustments=factor.note?.(card.targets,card.targets.map(t=>checked.has(t.key)));
    if (adjustments) report.push("Множители"+adjustments);
    // ── отметка в сообщении ──
    card.review = Object.values(msg.getFlag(SCOPE,"progress")??{}).some(p=>p.state!=="done") || report.some(v=>/вручную|не найден/.test(v));
    card.applied = true;
    card.appliedBy = game.user.name;
    card.appliedAt = Date.now();
    card.report = report;
    const status = `<div class="gmhub-card-status" style="margin-top:4px;padding:3px 6px;border-radius:4px;background:rgba(46,125,50,.12);font-size:12px;">
      <b>${card.review ? "Нужна сверка" : "Применено"}</b> (${game.user.name})${report.length ? ": " + report.map(v => foundry.utils.escapeHTML(v)).join(" · ") : " — ничего не отмечено"}</div>`;
    const content = /<div class="gmhub-card-status"[^>]*>[\s\S]*?<\/div>/.test(msg.content)
      ? msg.content.replace(/<div class="gmhub-card-status"[^>]*>[\s\S]*?<\/div>/, status)
      : msg.content + status;
    done.add(messageId);
    await msg.update({ content, [`flags.${SCOPE}.${KEY}`]: card });
    LOG(`карточка «${card.label ?? messageId}» применена:`, report);
    return true;
  } finally {
    if (blast) blastBusy.delete(card.sourceActorUuid);
    busy.delete(messageId);
  }
}

// ═══ регистрация ═════════════════════════════════════════
GMHub.register({
  name: "cards",
  local: {
    version: () => VERSION,
    apply: (messageId) => apply(messageId),
  },
  onReady: () => LOG(`готов v${VERSION}`),
});
