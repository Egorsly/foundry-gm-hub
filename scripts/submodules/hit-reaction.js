import GMHub from "../core.js";

const scope="gm-hub", route="hitReaction.offer";
const kit=()=>GMHub.lib("kit"), cards=()=>GMHub.lib("spellCards");
const recipient=a=>cards().saves.owner(a)??game.users.activeGM;
const warn=e=>console.warn("gm-hub/hitReaction |",e);
const turn=()=>game.combat?.started?[game.combat.id,game.combat.round,game.combat.turn,game.combat.combatant?.id].join("/"):"";
const waiting=new Map(), selections=new Map(), queues=new Map(), seen=new Map(), workflows=new WeakMap();
const sync=id=>id && foundry.utils.fromUuidSync(id);
const flags=m=>m?.flags?.[scope]??{};
const finished=m=>!m || flags(m).startedApply || flags(m).card?.applied || flags(m).spellState;
const attempt=(msg,uuid,index,h)=>({
  id:[msg.id,uuid,index].join("/"), tokenUuid:uuid, index,
  total:h.total??h.attack?.total, hit:!!h.hit, crit:!!h.crit
});

// Индекс относится к лучу внутри одной цели. У клинка первым идёт бросок атаки.
function attacks(msg) {
  const {card,combatSpell:p}=flags(msg);
  if(p?.rules?.combat?.attack) return (p.results??[]).flatMap((v,i)=>
    (v.hits??[]).map((h,j)=>attempt(msg,p.targets[i].uuid,j,h)));
  return (card?.targets??[]).flatMap(t=>{
    if(t.blast) return t.blast.hits.map((h,j)=>attempt(msg,t.tokenUuid,j,h));
    if(t.attack) return [attempt(msg,t.tokenUuid,0,t.attack)];
    const roll=msg.rolls?.[0];
    if(t.key!=="blade" || !Number.isFinite(roll?.total)) return [];
    const nat=kit().getNaturalD20(roll);
    return [attempt(msg,t.tokenUuid,0,{hit:t.checked,crit:nat>=(Number(roll.options?.criticalSuccess)||20),total:roll.total})];
  });
}
function blocked(id) {
  if(waiting.has(id)) return "Дождитесь решения владельца цели и повторите применение.";
  for(const m of game.messages.values()) {
    if(flags(m).combatSpell?.reactionTo===id && flags(m).combatSpell?.rules?.combat?.action==="reaction" && !/^(Подтверждено|Отклонено)/.test(flags(m).spellState??""))
      return "Сначала подтвердите или отклоните реакцию в чате.";
  }
  return "";
}
function prepare(msg,card,checked,report) {
  const records=attacks(msg);
  if(!records.length) return [];
  const source=sync(card.sourceTokenUuid);
  if(!source?.actor || source.actor.uuid!==card.sourceActorUuid ||
    !msg.author || !source.actor.testUserPermission(msg.author,"OWNER"))
    throw Error("Проверьте источник атаки и права автора.");
  const keys=new Set(), targets=new Set();
  for(const t of card.targets) {
    if(!checked.has(t.key)) continue;
    const token=sync(t.tokenUuid);
    if(!token?.actor || token.actor.uuid!==t.actorUuid || token.parent!==source.parent ||
       keys.has(t.key) || targets.has(t.tokenUuid)) throw Error("Цель атаки изменилась или повторяется.");
    keys.add(t.key);targets.add(t.tokenUuid);
    const rolls=records.filter(x=>x.tokenUuid===t.tokenUuid);
    if(!rolls.length) throw Error("Для цели нет броска атаки.");
    const ac=kit().getAC(token);
    for(const h of rolls) {
      h.actorUuid=t.actorUuid;
      h.landed=h.hit && (h.crit || !Number.isFinite(ac) || !Number.isFinite(h.total) || h.total>=ac);
      if(h.hit&&!h.landed) report.push(t.name+" · атака "+(h.index+1)+" не прошла КД "+ac);
    }
    const landed=rolls.filter(h=>h.landed);
    if(!landed.length) {checked.delete(t.key);continue;}
    if(t.blast) {
      const used=new Set();
      t.damage=t.damage.filter(part=>{
        const i=part.index-1;
        if(!rolls[i] || used.has(i)) throw Error("Проверьте номера лучей.");
        used.add(i);return rolls[i].landed;
      });
      if(rolls.some(h=>h.hit&&!h.landed) && t.blast.moves?.length) {
        t.blast.moves=[]; report.push(t.name+" · после изменения КД проверьте перемещение вручную");
      }
    }
  }
  return records;
}
function available(actor) {
  if(!actor?.isOwner || actor.system.attributes?.hp?.value<=0) return [];
  const economy=game.modules.get("bg3-hud")?.api?.economy;
  if(game.combat?.started && (economy?.canPay?.(actor,"reaction")===false ||
    globalThis.MidiQOL?.hasUsedReaction?.(actor)===true)) return [];
  if(["incapacitated","unconscious","stunned","paralyzed","petrified","dead"].some(s=>actor.statuses?.has(s))) return [];
  const options=[];
  for(const item of actor.items.values()) {
    if(!["spell","feat"].includes(item.type) || !JSON.stringify(item.flags??{}).includes("// gm-hub:offer-on-hit")) continue;
    if(actor.effects.some(e=>!e.disabled&&!e.isSuppressed&&(e.origin===item.uuid||e.flags?.[scope]?.combatSpell?.itemId===item.id))) continue;
    const activity=Array.from(item.system.activities?.values()??[]).find(a=>a.type==="utility");
    if(!activity) continue;
    try {
      if(item.type==="spell") {
        const plan=cards().resourcePlan(item,{base:Number(item.system.level)},activity.id);
        if(plan.slots?.length===0) continue;
      } else if(item.system.uses?.max && item.system.uses.value<=0) continue;
      options.push(activity);
    } catch { /* Нет доступных использований. */ }
  }
  return options;
}
async function offer(uuid,event,total,stamp,actorId,isCard=false) {
  const token=sync(uuid),a=token?.actor, key=event+"/"+actorId;
  const now=Date.now();
  for(const [k,end] of seen) if(now>=end) seen.delete(k);
  if(!a || a.uuid!==actorId || recipient(a)?.id!==game.user.id || seen.has(key)) return;
  seen.set(key,now+120000);
  const original=isCard && game.messages.get(event);
  const valid=()=>Date.now()-now<30000 && turn()===stamp && token.parent===canvas.scene &&
    sync(uuid)?.actor===a && recipient(a)?.id===game.user.id && (!original || !finished(game.messages.get(event)));
  const run=async()=>{
    if(!valid()) return;
    const options=available(a);
    if(!options.length) return;
    let timer;
    try {
      const chosen=await foundry.applications.api.DialogV2.wait({
        window:{title:"Попадание · "+token.name},
        content:"<p>Атака попала"+(Number.isFinite(total)?" · результат "+total:"")+". Использовать реакцию?</p><p>До 30 секунд. Применение подтвердит мастер.</p>",
        render:(event,app)=>{
          const dialog=app?.close?app:event.target;
          clearInterval(timer);
          timer=setInterval(()=>{
            if(!valid() || !available(a).some(x=>options.includes(x))) {
              clearInterval(timer);void dialog?.close?.();
            }
          },300);
        },
        buttons:[...options.map((act,i)=>({action:"use"+i,label:foundry.utils.escapeHTML(act.item.name),
          callback:()=>act})),{action:"skip",label:"Пропустить",default:true,callback:()=>null}],
        rejectClose:false
      });
      clearInterval(timer);
      if(!chosen || !valid() || !available(a).includes(chosen)) return;
      if(isCard) selections.set(uuid,{event,itemId:chosen.item.id,stamp});
      try { await chosen.use({legacy:false,token:token.object}); }
      finally { selections.delete(uuid); }
    } finally {clearInterval(timer);}
  };
  const chain=(queues.get(actorId)??Promise.resolve()).catch(warn).then(run);
  queues.set(actorId,chain);
  try {await chain;} finally {if(queues.get(actorId)===chain) queues.delete(actorId);}
}
async function dispatch(uuid,event,total,isCard=false) {
  const t=sync(uuid),user=t?.actor&&recipient(t.actor);
  if(!user) return;
  const args=[uuid,event,total,turn(),t.actor.uuid,isCard];
  if(user.id===game.user.id) return offer(...args);
  return GMHub.getSocket()?.executeAsUser(route,user.id,...args);
}
function incoming(wf) {
  const roll=kit().getAttackRoll(wf);
  if(!roll||wf.aborted||wf.cancelled||kit().getNaturalD20(roll)===1) return;
  const targets=wf.hitTargets?.documents??wf.hitTargets;
  const hits=Array.from(targets??[]);
  if(!hits.length && (targets==null||globalThis.MidiQOL?.configSettings?.()?.autoCheckHit==="none")) {
    for(const t of wf.targets?.documents??wf.targets??[]) {
      const ac=kit().getAC(t);
      if(kit().getNaturalD20(roll)===20||Number.isFinite(ac)&&roll.total>=ac) hits.push(t);
    }
  }
  if(!workflows.has(wf)) workflows.set(wf,foundry.utils.randomID());
  for(const t of hits) {
    const uuid=(t.document??t).uuid;
    if(uuid) dispatch(uuid,workflows.get(wf),roll.total).catch(warn);
  }
}
function messageHit(msg) {
  if(game.user.id!==game.users.activeGM?.id || finished(msg) || waiting.has(msg.id)) return;
  const {card,combatSpell:p}=flags(msg);
  if(p ? !msg.author?.isGM : !card || !sync(card.sourceActorUuid)?.testUserPermission(msg.author,"OWNER")) return;
  const hits=new Map();
  for(const h of attacks(msg)) if(h.hit&&!hits.has(h.tokenUuid)) hits.set(h.tokenUuid,h.total);
  if(!hits.size) return;
  const pending=new Set(hits.keys());
  waiting.set(msg.id,pending);
  for(const [uuid,total] of hits) {
    const release=()=>{pending.delete(uuid);if(!pending.size&&waiting.get(msg.id)===pending) waiting.delete(msg.id);};
    const limit=setTimeout(release,90000);
    dispatch(uuid,msg.id,total,true).catch(warn).finally(()=>{clearTimeout(limit);release();});
  }
}
function reactionTo(p) {
  const selected=selections.get(p.src);
  if(!selected || selected.itemId!==p.itemId) return;
  if(selected.stamp!==turn()) throw Error("Ход изменился. Реакция отменена.");
  return selected.event;
}
GMHub.register({name:"hitReaction",local:{attacks,prepare,blocked,reactionTo},onReady(){
  GMHub.getSocket()?.register(route,offer);
  for(const phase of ["AttackRollComplete","postCheckHits","preDamageRoll","DamageRollComplete","RollComplete"])
    Hooks.on("midi-qol."+phase,incoming);
  Hooks.on("createChatMessage",messageHit);
  Hooks.on("updateChatMessage",(msg,d)=>{
    const f=d.flags?.[scope];
    if(d["flags.gm-hub.combatSpell"]?.results || f?.combatSpell?.results || f?.card?.targets || d["flags.gm-hub.combatSpell.results"]) messageHit(msg);
  });
}});
