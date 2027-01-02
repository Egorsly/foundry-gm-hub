import GMHub from "../core.js";

const scope="gm-hub", key="speedBoots", limit=600, busy=new Set();
const state=e=>e.flags?.[scope]?.[key];
const spent=i=>Number(i.getFlag(scope,key)??0);
const worn=i=>i?.system.equipped&&i.system.attuned;
const active=a=>a.effects.find(e=>state(e));
// dnd5e 6.1 prepares walk as a number, but its FormulaField multiply
// returns a string. Only intercept the boots' own final-phase change.
function applyBoots(wrapped,model,change,...args){
  if(change.key!=="system.attributes.movement.speeds.walk"||change.phase!=="final"||
     change.type!=="multiply"||!state(change.effect??{}))return wrapped(model,change,...args);
  const mv=model.system?.attributes?.movement;
  const walk=Number(mv?.speeds?.walk);
  if(!Number.isFinite(walk))return wrapped(model,change,...args);
  const doubled=Math.max(0,walk*2);
  mv.speeds.walk=doubled;
  mv.speed=doubled;
  mv.max=Math.max(Number(mv.max)||0,doubled);
  return {[change.key]:doubled};
}
Hooks.once("init",()=>{
  if(globalThis.libWrapper){
    libWrapper.register(scope,"CONFIG.ActiveEffect.documentClass.applyChange",applyBoots,"MIXED");
  }else{
    const cls=CONFIG.ActiveEffect.documentClass, original=cls.applyChange;
    cls.applyChange=function(...args){return applyBoots(original.bind(this),...args);};
  }
});
const now=()=>game.time.worldTime;
const combat=a=>game.combat?.started&&game.combat.combatants.some(x=>x.actor?.uuid===a.uuid)?game.combat:null;
function elapsed(s){
  const c=game.combat;
  const rounds=c&&s.combat===c.id?Math.max(0,c.round-s.round)*6:0;
  return Math.min(limit,s.used+Math.max(0,now()-s.start,rounds));
}
const time=n=>Math.floor(n/60)+" мин "+Math.floor(n%60)+" сек";
const report=(on,n)=>ui.notifications.info("Сапоги скорости · "+(on?"включены":"выключены")+" · осталось "+time(limit-n));
async function stop(e,reset=false){
  const s=state(e), i=e.parent.items.get(s.item), used=reset?0:elapsed(s);
  if(i&&spent(i)!==used)await i.setFlag(scope,key,used);
  await e.delete({speedBootsSettled:true});
  if(!reset)report(false,used);
}
async function toggle(i){
  const a=i.actor;
  if(!a?.isOwner)throw Error("Выберите своего персонажа.");
  if(busy.has(a.uuid))return;
  busy.add(a.uuid);
  try{
    const e=active(a);
    if(e){
      if(state(e).item!==i.id)throw Error("Сначала выключите другую пару сапог.");
      return await stop(e);
    }
    if(!worn(i))throw Error("Наденьте сапоги и настройтесь на них.");
    const used=spent(i);
    if(used>=limit)throw Error("Магия сапог исчерпана до долгого отдыха.");
    const c=combat(a), hud=game.modules.get("bg3-hud")?.api?.economy;
    if(c&&c.combatant?.actor?.uuid!==a.uuid)throw Error("Дождитесь своего хода.");
    if(c&&(!hud?.canPay(a,"bonus")||!await hud.spend(a,"bonus",1)))throw Error("Нет бонусного действия BG3 HUD.");
    try{
      const data={item:i.id,start:now(),used,combat:c?.id??null,round:c?.round??0};
      const [created]=await a.createEmbeddedDocuments("ActiveEffect",[{
        name:"Сапоги скорости",img:i.img,origin:i.uuid,flags:{[scope]:{[key]:data}},
        system:{changes:[{key:"system.attributes.movement.speeds.walk",type:"multiply",value:"2",phase:"final",priority:80}]}
      }]);
      if(!created)throw Error("Не удалось включить сапоги.");
    }catch(err){if(c)await hud.restore(a,"bonus",1);throw err;}
    report(true,used);
  }finally{busy.delete(a.uuid);}
}
GMHub.register({name:key,local:{toggle}});
const run=p=>p.catch(err=>{console.error("GM Hub · Сапоги скорости",err);ui.notifications.warn(err.message);});
const primary=a=>game.users.activeGM?game.users.activeGM.id===game.user.id:a.isOwner&&game.users.find(u=>u.active&&a.testUserPermission(u,"OWNER"))?.id===game.user.id;
async function check(a,rest=false){
  if(!a||busy.has(a.uuid))return;
  const e=active(a);
  if(!e&&!rest)return;
  busy.add(a.uuid);
  try{
    if(e){
      const s=state(e);
      if(rest||e.disabled||!worn(a.items.get(s.item))||elapsed(s)>=limit)await stop(e,rest);
    }
    if(rest)for(const i of a.items)if(spent(i)>0)await i.setFlag(scope,key,0);
  }finally{busy.delete(a.uuid);}
}
function tick(){
  const actors=new Set([...game.actors,...(canvas.tokens?.placeables??[]).map(t=>t.actor),...(game.combat?.combatants??[]).map(x=>x.actor)]);
  for(const a of actors)if(a&&active(a)&&primary(a))run(check(a));
}
Hooks.once("ready",tick);
for(const event of ["canvasReady","updateWorldTime","updateCombat"])Hooks.on(event,tick);
for(const event of ["updateItem","deleteItem"])Hooks.on(event,i=>{
  if((event==="deleteItem"||!worn(i))&&i.actor&&primary(i.actor)&&state(active(i.actor)??{})?.item===i.id)run(check(i.actor));
});
Hooks.on("updateActiveEffect",e=>{if(state(e)&&e.disabled&&primary(e.parent))run(check(e.parent));});
Hooks.on("deleteActiveEffect",(e,opts)=>{
  const s=state(e);
  if(!s||opts?.speedBootsSettled||!primary(e.parent))return;
  const i=e.parent.items.get(s.item);
  if(i)run(i.setFlag(scope,key,elapsed(s)));
});
Hooks.on("dnd5e.restCompleted",(a,result)=>{
  if(result.longRest&&a.isOwner)run((async()=>{
    while(busy.has(a.uuid))await new Promise(resolve=>setTimeout(resolve,50));
    await check(a,true);
  })());
});
