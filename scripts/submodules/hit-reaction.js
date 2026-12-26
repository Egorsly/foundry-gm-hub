import GMHub from "../core.js";

// Только предложение владельцу. Запускать можно лишь локальную Utility с явной пометкой Item Macro.
const route="hitReaction.offer";
const seen=new Map(), open=new Set();
const warn=e=>console.warn("gm-hub/hitReaction |",e);
const cards=()=>GMHub.lib("spellCards");
const recipient=a=>cards().saves.owner(a)??game.users.activeGM;
function available(actor) {
  if (!actor?.isOwner || actor.system.attributes?.hp?.value<=0) return [];
  const economy=game.modules.get("bg3-hud")?.api?.economy;
  if (game.combat?.started && economy?.canPay?.(actor,"reaction")===false) return [];
  if (["incapacitated","unconscious","stunned","paralyzed","petrified","dead"].some(s=>actor.statuses?.has(s))) return [];
  const options=[];
  for (const item of actor.items.values()) {
    if (item.type!=="spell" || !JSON.stringify(item.flags??{}).includes("// gm-hub:offer-on-hit")) continue;
    if (actor.effects.some(e=>!e.disabled && !e.isSuppressed &&
      (e.origin===item.uuid || e.flags?.["gm-hub"]?.combatSpell?.itemId===item.id))) continue;
    const activity=Array.from(item.system.activities?.values()??[]).find(a=>a.type==="utility");
    if (!activity) continue;
    try {
      const plan=cards().resourcePlan(item,{base:Number(item.system.level)},activity.id);
      if (plan.slots?.length!==0) options.push(activity);
    } catch { /* Нет доступных использований. */ }
  }
  return options;
}
async function offer(uuid,event,total) {
  const token=await foundry.utils.fromUuid(uuid), a=token?.actor;
  if (!a || token.parent!==canvas.scene || recipient(a)?.id!==game.user.id || open.has(a.uuid)) return;
  const key=uuid+"/"+event, now=Date.now();
  for (const [k,end] of seen) if (now>=end) seen.delete(k);
  if (seen.has(key)) return;
  seen.set(key,now+60000);
  const options=available(a);
  if (!options.length) return;
  open.add(a.uuid);
  try {
    const chosen=await foundry.applications.api.DialogV2.wait({
      window:{title:"Попадание · "+token.name},
      content:"<p>Атака попала"+(Number.isFinite(total)?" · результат "+total:"")+". Использовать реакцию?</p><p>Применение подтвердит мастер.</p>",
      buttons:[...options.map((act,i)=>({action:"use"+i,label:foundry.utils.escapeHTML(act.item.name),
        callback:()=>act})),{action:"skip",label:"Пропустить",default:true,callback:()=>null}],
      rejectClose:false
    });
    if (chosen && token.parent===canvas.scene && token.actor===a && available(a).includes(chosen))
      await chosen.use({legacy:false,token:token.object});
  } finally { open.delete(a.uuid); }
}
async function dispatch(uuid,event,total) {
  const t=await foundry.utils.fromUuid(uuid);
  if (!t?.actor) return;
  const user=recipient(t.actor);
  if (!user) return;
  if (user.id===game.user.id) return offer(uuid,event,total);
  return GMHub.getSocket()?.executeAsUser(route,user.id,uuid,event,total);
}

const workflows=new WeakMap();
function incoming(wf) {
  const kit=GMHub.lib("kit"), roll=kit.getAttackRoll(wf);
  if (!roll || wf.aborted || wf.cancelled || kit.getNaturalD20(roll)===1) return;
  const targets=wf.hitTargets?.documents??wf.hitTargets;
  const hits=Array.from(targets??[]);
  if (!hits.length && (targets==null || globalThis.MidiQOL?.configSettings?.()?.autoCheckHit==="none")) {
    for (const t of wf.targets?.documents??wf.targets??[]) {
      const ac=kit.getAC(t);
      if (kit.getNaturalD20(roll)===20 || Number.isFinite(ac) && roll.total>=ac) hits.push(t);
    }
  }
  if (!workflows.has(wf)) workflows.set(wf,foundry.utils.randomID());
  for (const t of hits) {
    const uuid=(t.document??t).uuid;
    if (uuid) dispatch(uuid,workflows.get(wf),roll.total).catch(warn);
  }
}
function messageHit(msg) {
  if (!game.user.isGM || game.user.id!==game.users.activeGM?.id) return;
  const flags=msg.flags?.["gm-hub"], p=flags?.combatSpell, card=flags?.card;
  if (msg.author?.isGM && p?.rules?.combat?.attack && p.results) {
    p.results.forEach((v,i)=>{
      const hit=v.hits?.find(h=>h.hit);
      if (hit) dispatch(p.targets[i].uuid,msg.id,hit.total??hit.attack?.total).catch(warn);
    });
  }
  for (const t of card?.targets??[]) {
    const hit=t.blast?.hits?.find(h=>h.hit);
    if (hit && foundry.utils.fromUuidSync(card.sourceActorUuid)?.testUserPermission(msg.author,"OWNER"))
      dispatch(t.tokenUuid,msg.id,hit.total??hit.attack?.total).catch(warn);
  }
}
GMHub.register({name:"hitReaction",onReady(){
  GMHub.getSocket()?.register(route,offer);
  for (const phase of ["AttackRollComplete","postCheckHits","preDamageRoll","DamageRollComplete","RollComplete"])
    Hooks.on("midi-qol."+phase,incoming);
  Hooks.on("createChatMessage",messageHit);
  Hooks.on("updateChatMessage",(msg,d)=>{
    const f=d.flags?.["gm-hub"];
    if (f?.combatSpell?.results || f?.card?.targets || d["flags.gm-hub.combatSpell"]?.results) messageHit(msg);
  });
}});
