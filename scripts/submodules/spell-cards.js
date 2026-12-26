import { installSlowVisuals } from "./slow-visuals.js?v=3.2.10";
import { createSaveRequests } from "./save-requests.js?v=3.2.10";
// GM Hub 3.2.10 · PHB 2014 · запрос игрока → расчёт ГМа → отдельное подтверждение.
import GMHub from "../core.js";
import { animate, loopName } from "./spell-fx.js?v=3.2.10";

const scope = "gm-hub", key = "spellCard";
const kit = () => GMHub.lib("kit"), durations = () => GMHub.lib("durations");
const esc = v => foundry.utils.escapeHTML(String(v ?? ""));
const resolve = uuid => foundry.utils.fromUuid(uuid);
const gm = () => game.user.isGM && game.users.activeGM?.id === game.user.id;
const meta = e => e?.flags?.[scope]?.spell;
const busy = new Set();
const abilities = {str:"Сила", dex:"Ловкость", con:"Телосложение", int:"Интеллект", wis:"Мудрость", cha:"Харизма"};
// Только данные из Item Macro. Обработчики, пути изменений и пределы безопасности остаются здесь.
const operations=new Set(["combat","word","whisper","hands","protect","hex","transfer","bonus","fire","aura","pulse","slow","invisible","poly","hold"]);
function rule(p,id=p.id) {
  const r=p?.rules?.[id];
  const number=(x,min,max)=>Number.isFinite(x) && x>=min && x<=max;
  const integer=(x,min,max)=>Number.isInteger(x) && number(x,min,max);
  const tag=x=>typeof x==="string" && /^[a-z][a-z0-9_-]{0,40}$/i.test(x);
  const list=x=>Array.isArray(x) && x.length<=64 && x.every(tag);
  const ability=x=>Object.hasOwn(abilities,x);
  if (!operations.has(id) || !r || typeof r.name!=="string" || typeof r.hint!=="string" ||
      !integer(r.base,id==="combat"?0:1,9) || !integer(r.seconds,0,31536000) || !["action","bonus",...(id==="combat"?["reaction"]:[])].includes(r.action) ||
      (r.range!==null && !number(r.range,0,10000)) || (r.limit!==null && !integer(r.limit,1,500)) ||
      !integer(r.extraTargets??0,0,100) || (r.save!==null && !ability(r.save)) ||
      (r.tiers && (!Array.isArray(r.tiers) || !r.tiers.every(t=>integer(t[0],1,9) && integer(t[1],1,31536000)))) ||
      (r.properties && !list(r.properties)) || (r.exclude && !list(r.exclude)) || (r.immune && !list(r.immune)) ||
      (r.autoPass && !tag(r.autoPass)) || (r.status && !["hold","invisible"].includes(id)) ||
      (r.dice && !["word","hands","whisper","bonus","pulse"].includes(id)) ||
      (r.modifier && !ability(r.modifier)) || !integer(r.saveDivisor??1,1,100) ||
      (["word","hands","whisper","bonus","pulse"].includes(id) &&
       (!tag(r.damage) || !Array.isArray(r.dice) || !integer(r.dice[0],1,100) ||
        !integer(r.dice[1],2,100) || !integer(r.dice[2],0,20))) ||
      (["hold","invisible"].includes(id) && !tag(r.status)) ||
      (id==="protect" && (!list(r.types) || !list(r.block))) ||
      (r.specialDuration!=null && (id!=="invisible" || !Array.isArray(r.specialDuration) ||
       !r.specialDuration.every(k=>["1Attack","1Spell"].includes(k)))) ||
      (id==="fire" && (!number(r.dim,0,500) || !/^#[a-f0-9]{6}$/i.test(r.color))) ||
      (["slow","fire"].includes(id) && !number(r.side,1,1000)) ||
      (id==="slow" && (!number(r.speed,0,10) || !ability(r.penaltyAbility) ||
       ![r.penalty,r.ac,r.reactions,r.attacks,r.actions].every(n=>integer(n,-100,100)) ||
       !integer(r.delayDie,2,100) || !integer(r.delayAt,1,r.delayDie))))
    fail("Проверьте RULES в Item Macro и создайте новую карточку.");
  return r;
}
const typeOf = a => a.system.details?.type?.value ?? a.system.details?.type;
const active = (a,id) => a.effects.find(e => !e.disabled && meta(e)?.anchor === id);
const turn = () => game.combat?.started ? [game.combat.id,game.combat.round,game.combat.combatant?.id].join("/") : "";
const fail = text => { throw new Error(text); };
const warn = e => { console.warn("gm-hub/spellCards |",e); ui.notifications.warn(e.message); };
const single = async (id,fn) => {
  if (busy.has(id)) return;
  busy.add(id);
  try { return await fn(); } catch(e) { warn(e); } finally { busy.delete(id); }
};
function choose(title,options) {
  if (!options.length) fail("Нет подходящих вариантов.");
  return foundry.applications.api.DialogV2.wait({
    window:{title}, rejectClose:false,
    content:'<select name="pick">'+options.map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join("")+'</select>',
    buttons:[{action:"ok",label:"Выбрать",callback:(_e,_b,d)=>d.element.querySelector("select").value},
      {action:"cancel",label:"Отмена",callback:()=>null}]
  });
}
function validate(id,src,targets,level,rules,center=null) {
  if (id==="combat") fail("Используйте карточку боевого заклинания.");
  const r=rule({id,rules}), base=r.base, range=(r.range??Infinity)+(r.side??0);
  if (!Number.isInteger(level) || level<base || level>9) fail("Проверьте круг ячейки.");
  const max = (r.limit??Infinity)+(level-base)*(r.extraTargets??0);
  const cube=id==="fire" && center;
  if (cube && (src.parent!==canvas.scene || !cubeArea(src,center,r).valid))
    fail("Откройте сцену заклинателя и проверьте дальность куба.");
  if ((!targets.length && !cube) || targets.length>max || new Set(targets.map(t=>t.uuid)).size!==targets.length)
    fail("Выберите допустимые цели"+(Number.isFinite(max)?" (до "+max+")":"")+".");
  for (const t of targets) {
    if (!src.actor || !t.actor || t.parent!==src.parent || src.parent!==canvas.scene)
      fail("Откройте сцену заклинателя и проверьте цели.");
    if (Math.max(kit().reachFt(src,t),Math.abs((src.elevation??0)-(t.elevation??0)))>range)
      fail(t.name+" вне дистанции.");
    if (r.target==="self" && t.uuid!==src.uuid || r.target==="other" && t.uuid===src.uuid) fail("Недопустимая цель.");
    const type = typeOf(t.actor);
    if (r.exclude?.includes(type)) fail("Исцеляющее слово не действует на эту цель.");
    if (id==="poly" && (t.actor.isPolymorphed || t.actor.system.attributes.hp.value<=0)) fail("Проверьте форму и ОЗ цели.");
  }
}
function hexOn(src,t) {
  const e=active(src.actor,"hex");
  return e && !e.isSuppressed && meta(e).target===t.uuid &&
    t.actor.effects.some(x=>!x.disabled && !x.isSuppressed && meta(x)?.id==="hex" && meta(x).link===e.uuid) ? e : null;
}
// Для оружия с листа сохраняем результат последней атаки на случай,
// когда система бросает урон отдельно и не передаёт workflow MIDI.
const nativeAttacks=new WeakMap();
const pendingHits=new WeakSet();
function tokenDocs(...groups) {
  const docs=new Map();
  for (const group of groups) for (const t of group?.documents??group??[]) {
    const doc=t?.document??t;
    if (doc?.uuid && doc.actor) docs.set(doc.uuid,doc);
  }
  return docs;
}
Hooks.on("dnd5e.rollAttack",(rolls,{subject}={})=>{
  const actor=subject?.item?.actor??subject?.actor;
  if (!actor?.effects) return;
  nativeAttacks.delete(actor);
  const anchor=active(actor,"hex");
  if (!anchor || rolls?.length!==1 || !subject.uuid) return;
  const targets=tokenDocs(game.user.targets);
  if (targets.size!==1 || !targets.has(meta(anchor).target)) return;
  nativeAttacks.set(actor,{activity:subject.uuid,roll:rolls[0],anchor:anchor.uuid,
    target:meta(anchor).target,turn:turn(),at:Date.now()});
});
function markedTarget(actor,anchor,wf,activity) {
  if (wf?.aborted || wf?.cancelled || wf?.isFumble || wf?.damageOnly) return;
  const uuid=meta(anchor).target;
  const hits=tokenDocs(wf?.hitTargets,wf?.hitTargetsEC);
  const attack=wf && kit().getAttackRoll(wf);
  if (hits.size) {
    if (!attack || !hits.has(uuid)) return;
    if (hits.size===1) return hits.get(uuid);
    ui.notifications.warn("Сглаз · общий урон по нескольким целям. Бросьте атаки по целям отдельно.");
    return;
  }
  // При включённой автопроверке пустой набор попаданий означает промах.
  if (wf?.hitTargets!=null && globalThis.MidiQOL?.configSettings?.()?.autoCheckHit!=="none") return;
  const targets=tokenDocs(wf?.targets??game.user.targets);
  if (targets.size!==1 || !targets.has(uuid)) return;
  const target=targets.get(uuid);
  let roll=attack;
  if (!wf) {
    const last=nativeAttacks.get(actor);
    if (!last || last.activity!==activity?.uuid || last.anchor!==anchor.uuid ||
        last.target!==uuid || last.turn!==turn() || Date.now()-last.at>90000) return;
    roll=last.roll;
  }
  if (!roll || !Number.isFinite(roll.total)) return;
  return kit().attackOutcome({attackRoll:roll},[target]).state==="hit"?target:null;
}
function markFor(actor,wf,activity,rolls) {
  if (!actor?.effects || !rolls?.length || rolls.some(r=>r.options?.gmHubMark)) return;
  const anchor=active(actor,"hex"), m=meta(anchor);
  if (!m?.rules?.bonus || anchor.isSuppressed) return;
  const target=markedTarget(actor,anchor,wf,activity);
  if (!target || hexOn({actor},target)?.uuid!==anchor.uuid) return;
  return {anchor,target,m};
}

// dnd5e собирает все части до диалога, броска, показа костей и подтверждения MIDI.
// Передаём базовую формулу: критом управляет тот же диалог, что и у оружия.
Hooks.on("dnd5e.preRollDamage",config=>{
  try {
    const activity=config?.subject, wf=config?.workflow;
    if (activity?.type!=="attack" || config.midiOptions?.updateWorkflow===false) return;
    const actor=wf?.actor??activity.item?.actor??activity.actor;
    const mark=markFor(actor,wf,activity,config.rolls);
    if (!mark) return;
    const p={...mark.m,id:"bonus",crit:false}, r=rule(p);
    const base=config.rolls[0].data??{}, properties=[...(r.properties??[])];
    const part=formula(p,actor);
    config.rolls.push({
      parts:[part],
      data:{...base,roll:{...base.roll,properties,damage:{type:r.damage}}},
      options:{type:r.damage,types:[r.damage],properties,gmHubMark:mark.anchor.uuid}
    });
    console.info("gm-hub/hex | до броска",activity.item?.name,part,r.damage);
  } catch(error) { warn(error); }
});
Hooks.on("dnd5e.rollDamage",(rolls,{subject}={})=>{
  const actor=subject?.item?.actor??subject?.actor;
  if (actor && subject?.uuid && nativeAttacks.get(actor)?.activity===subject.uuid) nativeAttacks.delete(actor);
});

// Резерв для атак, пропустивших штатную подготовку урона dnd5e.
async function onMarkedHit(wf) {
  if (!wf || pendingHits.has(wf)) return;
  const actor=wf.actor??wf.item?.actor;
  const mark=markFor(actor,wf,wf.activity,wf.damageRolls);
  if (!mark) return;
  const {anchor,target,m}=mark;
  pendingHits.add(wf);
  try {
    const p={...m,id:"bonus",crit:kit().isCritHit(wf)};
    const r=rule(p);
    const properties=[...(r.properties??[])];
    const roll=await new CONFIG.Dice.DamageRoll(formula(p,actor),{},{
      type:r.damage,properties,isCritical:false
    }).evaluate();
    roll.options.gmHubMark=anchor.uuid;
    if (wf.aborted || wf.cancelled || hexOn({actor},target)!==anchor) return;
    if (typeof wf.addDamageRolls==="function") await wf.addDamageRolls([roll]);
    else if (typeof wf.setDamageRolls==="function") await wf.setDamageRolls([...wf.damageRolls,roll]);
    else fail("Сглаз · MIDI не поддерживает добавление броска урона.");
  } finally { pendingHits.delete(wf); }
}
Hooks.on("midi-qol.DamageRollComplete",wf=>onMarkedHit(wf).catch(warn));

// Общий вход. Макрос формирует собственный бросок, карточку и сценарий визуала.
async function cast(ctx,prepare) {
  const src=kit().resolveCaster(ctx)?.document;
  if (!src?.actor?.isOwner) return ui.notifications.warn("Выберите своего заклинателя.");
  return single(src.uuid,async()=>{
    const targets=kit().resolveTargets(ctx).map(t=>t.document);
    return prepare({src,targets,active:id=>active(src.actor,id)});
  });
}
async function slot(name,base) {
  const v=await choose(name+" · круг ячейки",Array.from({length:10-base},(_,i)=>[i+base,i+base]));
  return v?Number(v):null;
}
function save(src,ability) {
  const dc=kit().spellDC(src.actor);
  if (!dc) fail("Не удалось определить СЛ заклинаний.");
  return {ability,dc};
}
function draft(id,src,targets,level,options={}) {
  validate(id,src,targets,level,options.rules,options.center);
  return {id,rules:options.rules,level,ability:options.ability??null,crit:!!options.crit,
    anchor:options.anchor?.uuid??null,src:src.uuid,actor:src.actor.uuid,source:src.name,
    turn:turn(),targets:targets.map(t=>({uuid:t.uuid,actor:t.actor.uuid,name:t.name}))};
}
// Геометрия направленного слоя в координатах сцены. Через чат идут только числа.
function areaFx(from,to,width) {
  return {x:from.x,y:from.y,endX:to.x,endY:to.y,width};
}
async function post(p,{card,fx,roll,save}) {
  p.view=card;
  p.fx=fx;
  if (save) {
    if (save.ability!==rule(p).save) fail("Проверьте характеристику спасброска.");
    p.save=save.ability;
    p.dc=save.dc;
  }
  if (roll) {
    p.dice=roll.formula;
    p.roll=roll.total;
  }
  return send(p,roll?[roll]:[]);
}
function frame(p) {
  const v=p.view;
  if (!v) return summary(p);
  const color=/^#[0-9a-f]{6}$/i.test(v.color)?v.color:"#624684";
  const lines=Array.isArray(v.lines)?v.lines.slice(0,5):[];
  return '<section style="border-left:4px solid '+color+';padding:6px 9px">'+
    '<div style="font-size:11px;letter-spacing:1px">'+esc(v.tag)+'</div>'+
    '<h3 style="margin:3px 0">'+esc(rule(p).name)+'</h3>'+
    '<b>'+esc(p.source)+'</b> → '+(p.cubeCenter && !p.results?"область":p.targets.map(t=>esc(t.name)).join(", ")||"нет целей")+
    (p.anchor?" · без ячейки":" · круг "+esc(p.level))+
    (p.resource?"<br>"+(rule(p).action==="bonus"?"Бонусное действие":"Действие")+" · "+esc(p.resource.label):"")+
    (p.dc?"<br>"+esc(abilities[rule(p).save])+" · СЛ "+esc(p.dc):"")+
    (p.formName?"<br><b>Форма · "+esc(p.formName)+" · ПО "+esc(p.formCR)+"</b>":"")+
    (p.dice?"<br><b>"+esc(p.dice)+" = "+esc(p.roll)+"</b>":"")+
    lines.map(l=>"<div>"+esc(l)+"</div>").join("")+
    (duration(p)?"<small>Заменит концентрацию · "+duration(p)/60+" мин</small>":"")+
    "</section>";
}
function summary(p) {
  const {name,save,seconds,hint,range,limit,side,damage,dim,ac,speed}=rule(p);
  const details=[
    range!=null && range+" фт",side && "Куб "+side+" фт",
    limit && "Целей до "+(limit+(p.level-rule(p).base)*(rule(p).extraTargets??0)),
    damage,dim!=null && "Свет "+dim+" фт",
    ac!=null && "КД "+ac,speed!=null && "Скорость ×"+speed
  ].filter(Boolean).map(esc).join(" · ");
  const title=p.repeat?"Повторный спас · ":p.revert?"Возврат облика · ":"";
  const label=p.repeat||p.revert?"":p.anchor?" · без ячейки":" · круг "+p.level;
  return "<b>"+title+esc(name)+esc(label)+"</b><br>"+esc(p.source)+" → "+p.targets.map(t=>esc(t.name)).join(", ")+
    (p.ability?" · "+esc(abilities[p.ability]):"")+(p.crit?" · крит":"")+
    (p.formName?" · "+esc(p.formName):"")+
    (p.dc?" · "+abilities[save]+" СЛ "+esc(p.dc):"")+
    (p.revert?"<br>Остаток урона "+p.overflow:p.repeat?"<br>Успех снимает состояние.":"<br>"+details+"<br>"+esc(hint)+
    (seconds?" · концентрация "+duration(p)/60+" мин · заменит прежнюю концентрацию":""));
}
// Переносим проверенный расчёт под управление ГМа. Исходные кости остаются в сообщении.
async function advance(msg,field,p,content) {
  if (!gm() || status(msg) || msg.getFlag(scope,field)?.results) fail("Заявка уже обработана.");
  const changes={content,["flags."+scope+"."+field]:p,whisper:game.users.filter(u=>u.isGM).map(u=>u.id)};
  if (!msg.author?.isGM) {
    if (Object.keys(msg.flags?.[scope]??{}).some(k=>k!==field) || msg.flags?.world?.areaSave)
      fail("Лишние данные в заявке. Повторите макрос.");
    changes.author=game.user.id;
  }
  await msg.update(changes);
  if (!msg.author?.isGM) fail("Не удалось передать карточку ГМу.");
  return msg;
}
async function send(p,rolls=[]) {
  const users=game.users.filter(u=>u.isGM).map(u=>u.id);
  if (!users.length) fail("Нет получателя ГМ.");
  return ChatMessage.create({whisper:users,content:frame(p),rolls,flags:{[scope]:{[key]:p}}});
}
function duration(p) {
  const r=rule(p);
  return r.tiers?.find(([level])=>p.level>=level)?.[1]??r.seconds;
}
// Панельные карточки без предмета сохраняют ручной расход.
function spellSlots(actor,min,method="spell") {
  const slots=[], pools=actor.system.spells??{};
  const keys=Array.from({length:9},(_,i)=>"spell"+(i+1));
  if (method==="pact") keys.unshift("pact"); else keys.push("pact");
  for (const key of keys) {
    const pool=pools[key], level=key==="pact"?pool?.level:Number(key.slice(5));
    if (!Number.isInteger(level) || level<min || level>9 || !Number.isInteger(pool?.value) || pool.value<1) continue;
    const title=(key==="pact"?"Договор · ":"Обычная · ")+level+" круг";
    slots.push({key,level,value:pool.value,title,label:title+" · осталось "+pool.value});
  }
  return slots;
}

// В dnd5e 6.1 концентрацию создаёт активность принадлежащего актору заклинания.
function concentrationActivity(actor,item) {
  const activities=Array.from(item.system.activities?.values?.()??[]);
  const eligible=activities.filter(a=>a.duration?.concentration);
  const activity=eligible.find(a=>a.type==="utility")??eligible[0];
  if (!activity) fail("Включите концентрацию в заклинании и проверьте длительность его активности.");
  if (!actor.beginConcentrating || !actor.endConcentration)
    fail("Недоступна штатная концентрация dnd5e. Проверьте версию системы.");
  return activity;
}
// Способ сотворения читаем с принадлежащего актору предмета на обоих клиентах.
// В карточке храним выбор, а путь обновления строим заново только у ГМа.
function resourcePlan(item,r,activityId) {
  const s=item?.system, base=r.base;
  if (item?.type!=="spell" || Number(s.level)!==base) fail("Проверьте предмет и круг заклинания на листе.");
  const raw=s.method || s.preparation?.mode || "spell";
  const method=["prepared","always"].includes(raw)?"spell":raw;
  const fixed=(level,label,charge=null)=>({method,level,label,charge});
  if (method==="innate") {
    const activities=Array.from(s.activities?.values?.()??[]);
    const limited=activities.filter(a=>a.id && Number(a.uses?.max)>0);
    const active=activities.find(a=>a.id===activityId)??(!activityId && activities.length===1?activities[0]:null);
    if (activityId && !active) fail("Активность изменилась. Повторите запуск.");
    const own=Number(s.uses?.max)>0;
    const target=Array.from(active?.consumption?.targets??[]).find(t=>["activityUses","itemUses"].includes(t.type));
    if (target?.target && target.target!==(target.type==="activityUses"?active.id:item.id))
      fail("Врождённое заклинание ссылается на другой источник использования. Проверьте активность.");
    let act;
    if (target?.type==="activityUses" || (!target && limited.includes(active))) act=active;
    else if (!target && !own && !active && limited.length===1) act=limited[0];
    else if (!target && !active && limited.length) fail("Уточните активность врождённого заклинания.");
    const uses=act?act.uses:s.uses, spent=Number(uses?.spent??0), max=Number(uses?.max);
    if (!Number.isInteger(max) || max<1) {
      if (!base && !limited.length) return fixed(0,"Заговор · без расхода");
      fail("Укажите запас использований на врождённом заклинании или его активности.");
    }
    if (!Number.isInteger(spent) || spent<0 || spent>=max) fail("Нет использований врождённого заклинания.");
    const level=r.innateLevel??base;
    if (!Number.isInteger(level) || level<base || level>9) fail("Проверьте врождённый круг.");
    return fixed(level,"Врождённое · 1 использование "+(act?"активности":"предмета")+" · круг "+level,
      {item,activityId:act?.id??null,spent});
  }
  if (!base) return fixed(0,"Заговор · без расхода");
  if (method==="atwill") return fixed(base,"По желанию · без ячейки · круг "+base);
  if (method==="ritual") {
    if (game.combat?.started) fail("Ритуал требует дополнительного времени. Проверьте способ сотворения.");
    return fixed(base,"Ритуал · без ячейки · время проверяет ГМ");
  }
  if (!["spell","pact"].includes(method)) fail("Неизвестный способ сотворения. Проверьте предмет.");
  return {method,slots:spellSlots(item.actor,base,method)};
}
async function chooseResource(item,r,activity) {
  const activityId=activity?.id??activity?._id??null;
  const plan=resourcePlan(item,r,activityId);
  let level=plan.level,slotKey,label=plan.label;
  if (plan.slots) {
    if (!plan.slots.length) fail("Нет доступных ячеек от "+r.base+" круга.");
    const key=await choose(r.name+" · ячейка",plan.slots.map(s=>[s.key,s.label]));
    const pool=plan.slots.find(s=>s.key===key);
    if (!pool) return null;
    slotKey=pool.key;
    level=pool.level;
    label=pool.title;
  }
  const resource={method:plan.method,activityId,chargeId:plan.charge?(plan.charge.activityId??"item"):null,label};
  return {level,slotKey,resource};
}
function checkResource(p,item,r) {
  const choice=p.resource;
  const plan=resourcePlan(item,r,choice?.activityId);
  const slotKey=p.slotKey??p.auraSlot;
  const chargeId=plan.charge?(plan.charge.activityId??"item"):null;
  if (choice && (choice.method!==plan.method || (choice.chargeId??null)!==chargeId))
    fail("Способ сотворения или источник расхода изменился. Повторите запуск.");
  if (plan.slots) {
    const slot=plan.slots.find(s=>s.key===slotKey && s.level===p.level);
    if (!slot) fail("Выбранная ячейка недоступна. Повторите запуск.");
    return {slot};
  }
  if (slotKey || (p.level??0)!==plan.level) fail("Проверьте способ сотворения и круг заклинания.");
  return {charge:plan.charge};
}
function itemCost(p,src) {
  if (p.repeat || p.revert) return null;
  const itemId=p.itemId??(["aura","pulse"].includes(p.id)?p.auraItem:null);
  if (!itemId) return null;
  const actor=src.actor, item=actor.items.get(itemId);
  const base=p.id==="blast"?0:rule(p).base;
  if (item?.type!=="spell" || Number(item.system.level)!==base) fail("Проверьте предмет и круг заклинания на листе.");
  if (p.id==="bonus") return null;
  if (p.turn!==turn() || (p.turn && !(p.id==="combat" && rule(p).action==="reaction") && game.combat.combatant?.tokenId!==src.id))
    fail("Используйте заклинание в свой ход.");
  const kind=p.id==="blast"?"action":rule(p).action;
  const hud=game.modules?.get("bg3-hud")?.api?.economy;
  if (p.turn && hud?.canPay && game.settings.get("bg3-hud","economyMode")==="block" && !hud.canPay(actor,kind))
    fail("Нет доступного действия для заклинания.");
  if (["pulse","transfer"].includes(p.id)) return {kind};
  if (p.id==="aura" && active(actor,"aura")) fail("Аура уже действует. Повторите запуск для лечения.");
  const r=p.id==="blast"?{base}:rule(p);
  const payment=checkResource(p,item,r);
  return {kind,...payment,item,r,activity:p.id!=="blast" && duration(p)?concentrationActivity(actor,item):null};
}
async function payItem(p,src,cost=itemCost(p,src)) {
  if (!cost) return;
  const a=src.actor, hud=game.modules?.get("bg3-hud")?.api?.economy;
  const current=()=>cost.item?checkResource(p,a.items.get(cost.item.id),cost.r):{};
  current();
  if (hud?.payCost && p.turn) {
    const payment=await hud.payCost(a,cost.kind,{label:p.id==="blast"?a.items.get(p.itemId)?.name:rule(p).name});
    if (payment?.ok===false) fail("Не удалось учесть действие.");
  }
  const {charge,slot}=current();
  if (charge) {
    const path=charge.activityId?"system.activities."+charge.activityId+".uses.spent":"system.uses.spent";
    await charge.item.update({[path]:charge.spent+1});
  } else if (slot) await a.update({["system.spells."+slot.key+".value"]:slot.value-1});
}
// Общая проверка дальности и геометрии квадратного шаблона.
function cubeArea(src,point,r) {
  const {size,distance}=src.parent.grid;
  if (!(size>0 && distance>0) || !Number.isFinite(point?.x) || !Number.isFinite(point?.y))
    fail("Проверьте сетку и положение шаблона.");
  const radius=r.side/2*size/distance;
  const delta=t=>Math.max(Math.abs(t.x+t.width*size/2-point.x),Math.abs(t.y+t.height*size/2-point.y));
  return {radius,valid:delta(src)<=r.range*size/distance,contains:t=>t.parent===src.parent && delta(t)<=radius};
}
const slowArea=cubeArea; // Совместимость с установленными Slow.js.
function cubeTargets(src,p) {
  if (!gm() || !src?.actor || src.actor.uuid!==p.actor) fail("Проверьте заклинателя.");
  const area=cubeArea(src,p.cubeCenter,rule(p));
  if (!area.valid) fail("Центр куба вне дистанции. Разместите шаблон заново.");
  const {size}=src.parent.grid;
  // Для крупной цели достаточно центра одной занятой клетки по каждой оси.
  function inside(start,span,center) {
    const n=Math.max(1,Math.ceil(span)), step=span*size/n;
    const i=Math.max(0,Math.min(n-1,Math.floor((center-start)/step)));
    return Math.abs(start+(i+0.5)*step-center)<=area.radius;
  }
  return Array.from(src.parent.tokens.values()).filter(t=>t.actor &&
    inside(t.x,t.width,p.cubeCenter.x) && inside(t.y,t.height,p.cubeCenter.y));
}
function gmCubeRequest(p) {
  const src=foundry.utils.fromUuidSync(p.src);
  const tokens=cubeTargets(src,p);
  // Список существует только в локальной копии у ГМа. Исходный запрос виден его автору.
  return {...p,targets:tokens.map(t=>({uuid:t.uuid,actor:t.actor.uuid,name:t.name}))};
}
function checkSlow(src,targets,point,r) {
  const area=slowArea(src,point,r);
  if (!area.valid) fail("Центр Замедления дальше "+r.range+" фт. Разместите шаблон заново.");
  if (targets.some(t=>!area.contains(t))) fail("Цель вне шаблона Замедления. Повторите выбор.");
}
async function itemCast(ctx,prepare) {
  const item=ctx.item??ctx.workflow?.item;
  const pass=ctx.args0?.macroPass??ctx.workflow?.macroPass;
  if (pass && (!item || pass!=="preItemRoll")) {
    ui.notifications.warn("Укажите одну стадию ItemMacro — preItemRoll.");
    return false;
  }
  const run=()=>cast(ctx,async state=>{
    const {src}=state;
    if (item && (!item.id || item.actor?.uuid!==src.actor.uuid || item.type!=="spell"))
      fail("Запустите заклинание из листа своего персонажа.");
    const targets=item && game.user.targets?Array.from(game.user.targets,t=>t.document??t):state.targets;
    async function begin(id,anchor=null,area=null) {
      const r=rule(ctx,id), {name,base}=r;
      let level=anchor?meta(anchor).level:base, pool;
      if (!anchor && item) {
        pool=await chooseResource(item,r,ctx.workflow?.activity??ctx.args0?.activity);
        if (!pool) return null;
        level=pool.level;
      } else if (!anchor && (r.dice?.[2] || r.tiers || r.extraTargets)) {
        level=await slot(name,base);
        if (!level) return null;
      }
      const center=id==="fire" && area?.point ? {x:area.point.x,y:area.point.y}:null;
      const chosen=center?[]:id==="slow" && area ? area.targets : targets;
      const p=draft(id,src,chosen,level,{anchor,center,rules:meta(anchor)?.rules??ctx.rules});
      if (center) p.cubeCenter=center;
      if (id==="slow" && area) {
        p.slowCenter={x:area.point.x,y:area.point.y};
        checkSlow(src,chosen,p.slowCenter,rule(p));
      }
      if (item) {
        p.itemId=item.id;
        if (pool) Object.assign(p,pool);
        itemCost(p,src);
      }
      return p;
    }
    return prepare({...state,targets,begin});
  });
  const hud=game.modules.get("bg3-hud")?.api?.economy;
  try {
    if (item?.actor && hud?.suppress) await hud.suppress(item.actor,run);
    else await run();
  } catch (e) { warn(e); }
  return false;
}
async function context(p) {
  const src=await resolve(p.src), targets=await Promise.all(p.targets.map(t=>resolve(t.uuid)));
  if (!src?.actor || src.actor.uuid!==p.actor || targets.some((t,i)=>!t?.actor || t.actor.uuid!==p.targets[i].actor))
    fail("Участник изменился или исчез. Создайте новый запрос.");
  if (p.repeat) {
    if (!["slow","hold"].includes(p.id) || !rule(p).repeatSave || targets.length!==1) fail("Некорректный повтор.");
    const effect=targets[0].actor.effects.get(p.repeat);
    if (effect?.disabled || meta(effect)?.id!==p.id || meta(effect)?.src!==p.src) fail("Состояние уже снято.");
    return {src,targets,effect};
  }
  validate(p.id,src,targets,p.level,p.rules,p.cubeCenter);
  if (p.id==="fire" && p.cubeCenter) {
    const current=new Set(cubeTargets(src,p).map(t=>t.uuid));
    if (targets.some(t=>!current.has(t.uuid)) || (!p.results && targets.length!==current.size))
      fail("Цели в кубе изменились. Обновите список или разместите шаблон заново.");
  }
  if (p.id==="slow" && p.slowCenter) checkSlow(src,targets,p.slowCenter,rule(p));
  itemCost(p,src);
  const anchor=p.anchor && await resolve(p.anchor);
  if (["pulse","transfer","bonus"].includes(p.id)) {
    if (!anchor || anchor.disabled || anchor.parent.uuid!==src.actor.uuid ||
        meta(anchor)?.anchor!==(p.id==="pulse"?"aura":"hex")) fail("Концентрация закончилась.");
    if (p.turn!==turn()) fail("Ход изменился. Повторите запрос.");
    if (p.id==="pulse" && p.turn && (meta(anchor).pulse===p.turn || game.combat.combatant.tokenId!==src.id))
      fail("Лечение доступно один раз в свой ход.");
    if (p.id==="bonus" && hexOn(src,targets[0])?.uuid!==anchor.uuid) fail("На цели нет этого Сглаза.");
    if (p.id==="transfer") {
      const m=meta(anchor);
      if (anchor.isSuppressed || p.from && p.from!==m.target) fail("Метка изменилась. Повторите перенос.");
      if (targets[0].uuid===m.target) fail("Выберите другую цель Сглаза.");
      p.from=m.target;
      p.ability=m.ability;
      const old=await resolve(m.target);
      if (!m.down && old?.actor?.system.attributes?.hp?.value!==0) fail("Старая цель не падала до 0 ОЗ.");
      if (p.turn && (p.turn===(m.down || m.markedTurn) || game.combat.combatant?.tokenId!==src.id))
        fail("Перенос возможен в последующий свой ход.");
      if (p.turn && !m.down && p.view && !p.results) p.view.lines=["Нет отметки времени падения. Подтвердите, только если цель упала до начала этого хода.",...(p.view.lines??[]).slice(-3)];
    }
  }
  if (["hex","transfer"].includes(p.id) && !Object.hasOwn(abilities,p.ability)) fail("Не выбрана характеристика.");
  return {src,targets,anchor};
}
function dice(p,a) {
  const r=rule(p);
  const [base,faces,step]=r.dice;
  const count=(base+(p.level-r.base)*step)*(p.crit && p.id==="bonus"?2:1);
  const mod=r.modifier?a.system.abilities?.[r.modifier]?.mod??0:0;
  return {count,faces,mod};
}
function formula(p,a) {
  const {count,faces,mod}=dice(p,a);
  return count+"d"+faces+(rule(p).modifier?" + ("+mod+")":"");
}
function checkTotal(p,a) {
  if (!rule(p).dice) return null;
  const {count,faces,mod}=dice(p,a);
  if (!Number.isInteger(p.roll) || p.roll<count+mod || p.roll>count*faces+mod)
    fail("Нет корректного броска. Повторите макрос.");
  return p.roll;
}
function immune(p,a) {
  const r=rule(p);
  return !!(r.immune?.includes(typeOf(a)) || (r.status && a.system.traits?.ci?.value?.has?.(r.status)));
}
function concentrationIds(a) {
  return a.effects.filter(e=>e.statuses.has("concentrating") || meta(e)?.anchor).map(e=>e.id).sort().join("/");
}
const saves=createSaveRequests({scope,gm,esc,resolve,warn,complete:completeSave,
  publish:(title,entries,parent)=>GMHub.lib("cardUI")?.publishRolls?.(title,entries,null,parent)});
function outcome(p,rolled,total,skip=false,autoFail=false,deaf=false,mode=null,by=null) {
  const pass=deaf || (total!==null && total>=p.dc);
  const value=rolled!==null?Math.max(0,Math.floor(rolled/(pass?(rule(p).saveDivisor??1):1))):null;
  const apply=p.repeat?pass:!skip && (!pass || rolled!==null);
  const label=autoFail?"автопровал":skip?"иммунитет":deaf?"глухота · успех":total===null?"":total+(pass?" · успех":" · провал");
  const result=p.repeat?(pass?"снять":"оставить"):rolled!==null?value+" · "+({word:"лечение",pulse:"лечение",bonus:"некротический",whisper:"психический",hands:"огонь"})[p.id]:
    apply?"наложить":"без эффекта";
  return {apply,value,pass,text:[by,mode && saves.labels[mode],label,result].filter(Boolean).join(" · ")};
}
async function completeSave(msg,q,die,by) {
  if (q.kind==="combat") return GMHub.lib("combatSpells").acceptSave(msg,q,die,by);
  if (q.kind==="area") return GMHub.lib("areas").acceptSave(msg,q,die);
  const p=foundry.utils.deepClone(msg.getFlag(scope,key));
  const pending=p?.results?.[q.index]?.waiting;
  if (!pending || pending.user!==q.user || pending.token!==q.token || pending.actor!==q.actor ||
      pending.mode!==q.mode || p.dc!==q.dc || rule(p).save!==q.ability) return false;
  p.results[q.index]=outcome(p,pending.rolled,die.total,false,false,false,q.mode,by);
  await msg.update({["flags."+scope+"."+key+".results"]:p.results});
  return true;
}
async function calculate(p,modes=[],publicRolls=[]) {
  const {src,targets,effect}=await context(p);
  const save=p.save??rule(p).save;
  if (save!==rule(p).save) fail("Ошибка характеристики спаса.");
  if (!p.repeat && duration(p)) p.previous=concentrationIds(src.actor);
  if (save) {
    const dc=effect?meta(effect).dc:kit().spellDC(src.actor);
    if (p.dc!=null && dc!==p.dc) fail("СЛ изменилась, повторите запрос.");
    p.dc=dc;
    if (!p.dc) fail("Не удалось определить СЛ заклинаний.");
  }
  if (p.id==="poly") {
    const beast=await GMHub.lib("wildshape").polymorphBeast(targets[0].actor,p.form);
    p.formName=beast.name;
    p.formUuid=beast.uuid;
    p.formCR=beast.system.details.cr;
    const mode=await choose("Полиморф",[["save","Спасбросок"],["willing","Согласна"]]);
    if (!mode) return false;
    p.willing=mode==="willing";
  }
  const rolled=checkTotal(p,src.actor);
  p.results=[];
  for (const t of targets) {
    const a=t.actor, skip=!p.repeat && immune(p,a);
    const autoFail=save==="dex" && ["paralyzed","stunned","unconscious","petrified"].some(s=>a.statuses.has(s));
    let total=null, mode=null;
    const deaf=rule(p).autoPass && a.statuses.has(rule(p).autoPass);
    if (save && !skip && !autoFail && !deaf && !(p.id==="poly" && p.willing)) {
      const index=p.results.length;
      mode=Object.hasOwn(saves.labels,modes[index])?modes[index]:"normal";
      const user=saves.owner(a);
      if (user) {
        const waiting={index,user:user.id,token:t.uuid,actor:a.uuid,ability:save,dc:p.dc,mode,rolled,protectArea:!!p.cubeCenter};
        p.results.push({apply:false,waiting,text:"Ждём · "+user.name+" · "+saves.labels[mode]});
        continue;
      }
      const die=await saves.roll(a,save,p.dc,mode);
      if (!die) return false;
      total=die.total;
      publicRolls.push({token:t,die,ability:save,dc:p.dc,protectArea:!!p.cubeCenter});
    }
    p.results.push(outcome(p,rolled,total,skip,autoFail,deaf,mode));
  }
  return true;
}

// Только результаты, созданные самим ГМом. Действия восстанавливаются при F5.
function status(msg) { return msg.getFlag(scope,"spellState"); }
Hooks.on("renderChatMessageHTML",function renderSpellCard(msg,html){
  let p=msg.getFlag(scope,key);
  if (!p || !operations.has(p.id) || !p.rules?.[p.id] || !gm()) return;
  try { rule(p); } catch(error) { console.warn("gm-hub/spellCards | RULES",error); return; }
  const root=html[0]??html, box=root.querySelector(".message-content")??root;
  const ready=!!p.results && msg.author?.isGM;
  const panel=document.createElement("div");
  box.append(panel);
  if (!ready && !status(msg) && p.id==="fire" && p.cubeCenter) {
    try {
      p=gmCubeRequest(p);
      if (!p.targets.length) panel.append("В кубе нет существ.",document.createElement("br"));
    } catch (error) {
      panel.append(error.message);
      button("Отклонить",()=>msg.setFlag(scope,"spellState","Отклонено"));
      return;
    }
    button("Обновить список",()=>{
      panel.remove();
      renderSpellCard(msg,html);
    });
  }
  const checks=[], modes=[],view=GMHub.lib("cardUI");
  if (!ready && !status(msg) && rule(p).save) for (const t of p.targets) {
    const row=document.createElement("label"), select=document.createElement("select");
    for (const [value,text] of Object.entries(saves.labels)) {
      const option=document.createElement("option");
      option.value=value; option.textContent=text; select.append(option);
    }
    select.value="normal";
    modes.push(select);
    row.append(t.name+" · ",select);
    view?.target(row,t,null,true);
    panel.append(row,document.createElement("br"));
  }
  if (ready) for (const [i,r] of p.results.entries()) {
    const row=document.createElement("label");
    const cb=document.createElement("input");
    cb.type="checkbox"; cb.checked=r.apply; cb.disabled=!r.apply || !!status(msg);
    checks.push(cb);
    row.append(cb,p.targets[i].name+" · "+r.text);
    panel.append(row);
    if (!status(msg)) view?.result(box,panel,row,p.targets[i],i,rule(p),r,p);
    else view?.target(row,p.targets[i],r,rule(p).save);
  }
  if (status(msg)) {
    panel.append(String(status(msg)));
    if (p.id==="slow" && !p.repeat && ready && String(status(msg)).startsWith("Подтверждено")) delayButton(panel,p,msg);
    return;
  }
  function button(label,fn) {
    const b=document.createElement("button");
    b.type="button"; b.textContent=label;
    b.onclick=ev=>{
      ev.preventDefault(); ev.stopPropagation();
      single("chat/"+msg.id,async()=>{
        if (!gm() || status(msg)) return;
        await fn();
      });
    };
    panel.append(b);
  }
  if (ready && p.results.some(r=>r.waiting)) {
    panel.append("Применение доступно после всех ответов.");
    button("Отклонить",async()=>{
      await msg.setFlag(scope,"spellState","Отклонено");
      await saves.cancel(msg);
    });
    return;
  }
  const emptyCube=p.cubeCenter && !p.targets.length;
  const action=emptyCube?(ready?"Подтвердить расход":"Проверить область"):
    ready?"Подтвердить применение":p.id==="poly"?"Согласие или спасбросок":rule(p).save?"Бросить спасброски":"Проверить цели";
  button(action,async()=>{
    if (!ready) {
      if (p.revert || p.results) fail("Недопустимый запрос.");
      const copy=foundry.utils.deepClone(p);
      if (!msg.author?.isGM && copy.repeat) fail("Запрос повторного спасброска создаёт ГМ.");
      if (copy.roll!=null && (msg.rolls?.length!==1 || msg.rolls[0].total!==copy.roll || msg.rolls[0].formula!==copy.dice))
        fail("Числа не совпадают с броском сообщения. Отклоните запрос.");
      const source=await resolve(copy.src);
      if (!msg.author || !source?.actor?.testUserPermission(msg.author,"OWNER")) fail("Нет прав на заклинателя.");
      copy.source=source.name;
      for (const t of copy.targets) t.name=(await resolve(t.uuid))?.name;
      if (!["pulse","bonus","transfer"].includes(copy.id)) copy.anchor=null;
      if (copy.roll!=null) copy.damageDice=view?.details(msg.rolls?.[0]);
      const publicRolls=[];
      if (!await calculate(copy,modes.map(s=>s.value),publicRolls) || !gm() || status(msg)) return;
      const result=await advance(msg,key,copy,frame(copy));
      await view?.publishRolls?.(rule(copy).name,publicRolls,source,result);
      for (const r of copy.results) if (r.waiting) {
        const {rolled,...q}=r.waiting;
        await saves.ask(result,q,rule(copy).name,copy.targets[q.index].name);
      }
      return;
    }
    const selected=checks.map((c,i)=>c.checked && p.results[i].apply);
    if (!selected.some(Boolean) && p.results.some(r=>r.apply)) fail("Отметьте цели или отмените запрос.");
    await single("cast/"+p.actor,()=>confirmSpell(msg,p,selected,view?.snapshot(box)));
  });
  button("Отклонить",()=>msg.setFlag(scope,"spellState","Отклонено"));
});
async function confirmSpell(msg,p,selected,factor=()=>1) {
  if (!gm() || !msg.author?.isGM || status(msg)) return;
  if (p.results?.some(r=>r.waiting)) fail("Дождитесь всех спасбросков.");
  if (p.id==="bonus" && !globalThis.MidiQOL?.DamageOnlyWorkflow) fail("Включите MIDI для Сглаза.");
  const ctx=p.revert?null:await context(p);
  if (ctx && p.id==="poly" && selected[0]) {
    const beast=await GMHub.lib("wildshape").polymorphBeast(ctx.targets[0].actor,p.form);
    if (beast.uuid!==p.formUuid || beast.name!==p.formName || beast.system.details.cr!==p.formCR)
      fail("Форма изменилась после броска. Повторите выбор.");
    ctx.beast=beast;
  }
  if (ctx && !p.repeat && duration(p) && p.previous!==concentrationIds(ctx.src.actor))
    fail("Концентрация изменилась после броска. Отклоните старую карточку.");
  if (p.revert && (await resolve(p.targets[0].uuid))?.parent!==canvas.scene) fail("Откройте сцену формы.");
  if (!gm() || status(msg)) return;
  await msg.setFlag(scope,"spellState","Начато · при сбое сверить вручную, повтор заблокирован");
  if (!gm()) fail("Активный ГМ сменился.");
  if (p.revert) {
    await restore(p);
  }
  else if (p.repeat) {
    if (selected[0]) await ctx.effect.delete();
  } else {
    const {src,targets}=ctx;
    let anchor=ctx.anchor;
    const cost=itemCost(p,src);
    if (duration(p)) {
      const previous=src.actor.effects.filter(e=>e.statuses.has("concentrating") || meta(e)?.anchor);
      // Сначала проверяем, разрешила ли система создание. При отмене сохраняем прежний эффект и ячейку.
      anchor=selected.some(Boolean)?await concentrate(p,src,targets,cost?.activity):null;
      try {
        for (const e of previous) await endConcentration(e);
        await payItem(p,src,cost);
      } catch (error) {
        if (anchor) await endConcentration(anchor);
        throw error;
      }
    } else await payItem(p,src,cost);
    if (!p.anchor) await expireOnUse(src.actor,"1Spell");
    // Область показываем один раз даже при успешных спасах всех целей.
    const area=(p.id==="slow" && p.slowCenter) || p.fx?.[0]?.area;
    if (area && gm()) animate(p,src,src,{},anchor);
    for (const [i,t] of targets.entries()) {
      if (!selected[i]) continue;
      if (!gm()) fail("Активный ГМ сменился.");
      await applyOne(p,src,t,p.results[i],anchor,ctx.beast,factor(i,rule(p).damage));
      if (!area && !(p.cubeCenter && t.hidden)) animate(p,src,t,p.results[i],anchor);
    }

  }
  await msg.setFlag(scope,"spellState",selected.some(Boolean)?"Подтверждено · "+p.targets.filter((_,i)=>selected[i]).map(t=>t.name).join(", ")+(factor.note?.(p.targets,selected)??""):"Без эффекта");
}
async function endConcentration(effect) {
  const a=effect.parent;
  if (!a.effects.get(effect.id)) return;
  if (a.concentration?.effects?.has(effect) && a.endConcentration) {
    await a.endConcentration(effect);
    if (a.effects.get(effect.id)) fail("Система не разрешила завершить концентрацию.");
  } else await effect.delete();
}
async function concentrate(p,src,targets,activity) {
  const a=src.actor;
  const spell={rules:p.rules,started:game.time.worldTime,seconds:duration(p),anchor:p.id,src:p.src,level:p.level,ability:p.ability,target:targets[0].uuid};
  if (p.id==="hex") spell.markedTurn=turn();
  if (p.id==="invisible") spell.members=targets.map(t=>t.uuid);
  if (activity) {
    const units=spell.seconds%3600===0?"hours":spell.seconds%60===0?"minutes":"seconds";
    const effect=await a.beginConcentrating(activity,{
      "flags.dnd5e.scaling":p.level-rule(p).base,
      flags:{[scope]:{spell}},
      duration:{value:spell.seconds/({hours:3600,minutes:60,seconds:1})[units],units}
    });
    if (!effect) fail("dnd5e отменил концентрацию. Ячейка не списана.");
    try {
      const update=p.id==="aura"?durations().link({name:effect.name},{anims:[loopName(src,effect)]}):{};
      if (p.level!==rule(p).base) update["flags.dnd5e.spellLevel"]=p.level;
      if (Object.keys(update).length) await effect.update(update);
      return effect;
    } catch (error) {
      await endConcentration(effect);
      throw error;
    }
  }
  // Старый запуск с панели без предмета не имеет Activity.
  const [e]=await a.createEmbeddedDocuments("ActiveEffect",[{
    name:"Концентрация · "+rule(p).name,statuses:["concentrating"],
    img:"icons/svg/aura.svg",duration:{seconds:duration(p),startTime:game.time.worldTime},
    flags:{[scope]:{spell}}
  }]);
  if (!e) fail("Концентрация не создана.");
  if (p.id==="aura") await e.update(durations().link({name:e.name},{anims:[loopName(src,e)]}));
  return e;
}
const add=(key,value,type="add")=>({key,value:String(value),type,priority:20});
function changes(id,p) {
  const r=rule(p,id);
  switch(id) {
    case "slow": return [
      ...["walk","fly","swim","climb","burrow"].map(k=>add("system.attributes.movement."+k,r.speed,"multiply")),
      add("system.attributes.ac.bonus",r.ac),
      add("flags.bg3-hud.bonus.reaction",r.reactions),add("flags.bg3-hud.cap.attack",r.attacks,"override"),
      add("flags.bg3-hud.cap.actionOrBonus",r.actions,"override")];
    case "protect": return [add("flags.midi-qol.grants.disadvantage.attack.all",
      JSON.stringify(r.types)+".includes(raceOrType)","custom")];
    case "hex": return [add("flags.midi-qol.disadvantage.ability.check."+p.ability,1,"override")];
    case "fire": return [add("flags.midi-qol.grants.advantage.attack.all",1,"override")];
    default:return [];
  }
}
async function applyOne(p,src,t,r,anchor,beast,factor=1) {
  let id=p.id;
  const a=t.actor;
  if (id==="pulse" && p.turn) await anchor.update({"flags.gm-hub.spell.pulse":p.turn});
  if (id==="word" || id==="pulse") return a.applyDamage([{type:rule(p).damage,value:r.value}]);
  if (id==="hands" || id==="whisper") {
    const value=GMHub.lib("cardUI")?.amount(r.value,factor)??r.value;
    if (value>0) await a.applyDamage([{type:rule(p).damage,value,properties:new Set(["mgc"])}]);
    if (id==="whisper" && !r.pass) ui.notifications.info(t.name+" · если есть реакция, потратьте её на бегство.");
    return;
  }
  if (id==="bonus") return bonus(src,t,p.roll,factor);
  if (id==="aura") return;
  if (id==="poly") return transform(p,src,t,anchor,beast);
  const transfer=id==="transfer";
  const old=transfer?await resolve(p.from):null;
  const previous=old?.actor?.effects?.filter(e=>meta(e)?.link===anchor.uuid)??[];
  if (transfer) id="hex";
  const opts={concentration:src.actor,concentrationEffectId:anchor.id};
  if (["protect","hold","hex","fire"].includes(id)) opts.anims=[loopName(t,anchor)];
  const lit=isLit(a);
  if (id==="fire") opts.restore=[{uuid:t.uuid,changes:{"light.dim":t.light.dim,"light.color":t.light.color}}];
  const spell={id,rules:p.rules,ability:p.ability??null,src:p.src,link:anchor.uuid,dc:p.dc??null,target:t.uuid,level:p.level};
  // Берём картинку с предмета заклинателя на стороне ГМа.
  const itemImg=src.actor.items?.get(p.itemId)?.img;
  const flags={[scope]:{spell}};
  if (id==="invisible" && lit) flags[scope].suppressedInvisible=rule(p,id).status;
  const specialDuration=rule(p,id).specialDuration;
  if (specialDuration?.length) flags.dae={specialDuration};
  const data=durations().link({
    name:rule(p,id).name+(id==="hex"?" · "+abilities[p.ability]:""),origin:anchor.uuid,
    img:itemImg || (({hold:"icons/svg/paralysis.svg",invisible:"icons/svg/invisible.svg",slow:"modules/gm-hub/icons/slow.svg"})[id]??"icons/svg/aura.svg"),
    statuses:rule(p,id).status && (id!=="invisible" || !lit)?[rule(p,id).status]:[],
    system:{changes:changes(id,p)},flags
  },opts);
  const [e]=await a.createEmbeddedDocuments("ActiveEffect",[data]);
  if (!e) fail("Не удалось создать эффект.");
  if (transfer) {
    try {
      await anchor.update({"flags.gm-hub.spell.target":t.uuid,"flags.gm-hub.spell.down":null,
        "flags.gm-hub.spell.markedTurn":turn()});
    } catch (error) { await e.delete(); throw error; }
    for (const mark of previous) await mark.delete();
  }
  if (id==="fire") {
    await syncVisibility(a);
    await t.update({"light.dim":Math.max(rule(p).dim,t.light.dim),"light.color":rule(p).color});
  }
}
async function bonus(src,t,total,factor=1) {
  if (!globalThis.MidiQOL?.DamageOnlyWorkflow || !t.object) fail("Сглаз требует MIDI и открытую сцену цели.");
  const m=meta(hexOn(src,t));
  const r=rule(m,"bonus");
  const {count,faces}=dice({...m,id:"bonus",crit:true},src.actor);
  if (!Number.isInteger(total) || total<1 || total>count*faces) fail("Некорректный урон Сглаза.");
  total=GMHub.lib("cardUI")?.amount(total,factor)??total;
  if (!total) return;
  const RollClass=CONFIG.Dice?.DamageRoll??Roll;
  const roll=await new RollClass(String(total),{},{type:r.damage}).evaluate();
  new MidiQOL.DamageOnlyWorkflow(src.actor,src,roll.total,r.damage,[t.object],roll,
    {flavor:esc(r.name),itemCardId:"new"});
}
async function transform(p,src,t,anchor,beast) {
  const a=t.actor;
  const Settings=globalThis.dnd5e?.dataModels?.settings?.TransformationSetting ??
    (await import("/systems/dnd5e/module/data/settings/transformation-setting.mjs")).default;
  const settings=new Settings({preset:"polymorph",keep:[],merge:[],transformTokens:true});
  await a.transformInto(beast,settings,{renderSheet:false});
  const current=await resolve(t.uuid);
  if (!current.actor.isPolymorphed) fail("Система не подтвердила превращение.");
  if (src.uuid===t.uuid) {
    // При смене актора проверки концентрации выполняет новая форма.
    const copy=active(current.actor,"poly");
    if (copy) anchor=copy;
    else {
      const [created]=await current.actor.createEmbeddedDocuments("ActiveEffect",[anchor.toObject()]);
      anchor=created;
    }
  }
  await current.setFlag(scope,"poly",{rules:p.rules,level:p.level,link:anchor.uuid,original:p.actor,src:p.src,source:p.source,
    fx:p.fx??[],target:current.uuid,actor:current.actor.uuid,overflow:0,cast:foundry.utils.randomID()});
}
async function restore(p) {
  const t=await resolve(p.targets[0].uuid), f=t?.getFlag(scope,"poly");
  if (!f || f.cast!==p.cast || !t.actor.isPolymorphed || t.parent!==canvas.scene)
    fail("Откройте сцену и проверьте форму.");
  await t.actor.revertOriginalForm({renderSheet:false});
  const original=await resolve(t.uuid);
  if (!original.actor || original.actor.isPolymorphed) fail("Возврат не подтверждён.");
  await original.unsetFlag(scope,"poly");
  if (p.overflow>0) await original.actor.applyDamage(p.overflow);
  const e=await resolve(f.link);
  if (meta(e)?.anchor==="poly") await endConcentration(e);
  if (f.src===t.uuid) {
    const old=active(original.actor,"poly");
    if (old) await endConcentration(old);
  }
  animate(p,original,original,{},null);
}
async function checkForm(t,amount=0) {
  const f=t?.getFlag(scope,"poly");
  if (!gm() || !f || !t.actor?.isPolymorphed) return;
  await single("poly/"+f.cast,async()=>{
    const pending=f.message && game.messages.has(f.message);
    const down=t.actor.system.attributes.hp.value<=0;
    const lost=!await resolve(f.link);
    if (!down && !lost) return;
    const p={id:"poly",src:f.src,actor:f.actor,source:f.source,rules:f.rules,level:f.level,revert:true,
      cast:f.cast,fx:f.fx??[],overflow:amount,targets:[{uuid:t.uuid,actor:t.actor.uuid,name:t.name}],results:[{text:"Вернуть исходную форму",apply:true}]};
    // Потеря концентрации завершает уже подтверждённое превращение.
    // При 0 ОЗ сохраняем карточку для проверки переноса урона.
    if (lost && !down && !amount && !f.overflow) {
      if (gm() && t.parent===canvas.scene && t.getFlag(scope,"poly")?.cast===f.cast)
        await restore(p);
      return;
    }
    if (pending) return;
    const msg=await send(p);
    await t.setFlag(scope,"poly.message",msg.id);
  });
}
const excess=new WeakMap();
Hooks.on("dnd5e.preApplyDamage",(actor,amount,updates,options)=>{
  if (!options) return;
  const hp=actor.system.attributes.hp;
  excess.set(options,Math.max(0,amount-hp.value-(hp.temp??0)));
});
Hooks.on("dnd5e.applyDamage",(actor,amount,options)=>{
  const t=actor.token??actor.getActiveTokens()?.find(x=>x.document.getFlag(scope,"poly"))?.document;
  if (t?.getFlag(scope,"poly")) checkForm(t,excess.get(options)??0).catch(warn);
});
async function rememberDown(actor) {
  if (!gm() || actor?.system?.attributes?.hp?.value!==0) return;
  const stamp=turn()||"outside";
  for (const e of actor.effects) {
    const mark=meta(e);
    if (mark?.id!=="hex" || e.disabled) continue;
    const anchor=await resolve(mark.link), m=meta(anchor);
    if (m?.anchor==="hex" && !m.down && m.target===mark.target)
      await anchor.update({"flags.gm-hub.spell.down":stamp});
  }
}
Hooks.on("deleteToken",t=>rememberDown(t.actor).catch(warn));
Hooks.on("updateActor",actor=>rememberDown(actor).catch(warn));
Hooks.on("updateToken",(t,d)=>{
  if (d.delta || d.actorData || Object.keys(d).some(k=>k.startsWith("delta."))) return rememberDown(t.actor).catch(warn);
});
Hooks.on("dnd5e.applyDamage",actor=>rememberDown(actor).catch(warn));
function* actors() {
  yield* game.actors;
  for (const scene of game.scenes) for (const t of scene.tokens) if (!t.actorLink && t.actor) yield t.actor;
}
async function sweep() {
  if (!gm()) return;
  for (const a of actors()) {
    if (a.effects.some(e=>meta(e)?.id==="fire" || suppressedStatus(e))) await syncVisibility(a).catch(warn);
    for (const e of a.effects) {
      if (!meta(e)?.anchor) continue;
      if (game.time.worldTime-meta(e).started>=meta(e).seconds) await endConcentration(e);
    }
  }
  for (const scene of game.scenes) for (const t of scene.tokens)
    if (t.getFlag(scope,"poly")) await checkForm(t);
}
const turns=new Map();
function remember(c) { turns.set(c.id,{key:c.round+"/"+c.turn,id:c.combatant?.id}); }
Hooks.on("updateCombat",(c,changes)=>{
  if (!c.started || !("turn" in changes || "round" in changes)) return;
  const last=turns.get(c.id);
  remember(c);
  if (!gm() || last?.key===turns.get(c.id).key) return;
  const t=c.combatants.get(last?.id??c.previous?.combatantId)?.token;
  for (const e of t?.actor?.effects??[]) {
    const m=meta(e);
    if (!["slow","hold"].includes(m?.id) || !m.rules?.[m.id]?.repeatSave || e.disabled || m.target!==t.uuid) continue;
    resolve(m.src).then(src=>src?.actor && send({id:m.id,rules:m.rules,level:m.level,repeat:e.id,src:m.src,
      source:src.name,actor:src.actor.uuid,targets:[{uuid:t.uuid,actor:t.actor.uuid,name:t.name}]})).catch(warn);
  }
});
Hooks.on("deleteCombat",c=>turns.delete(c.id));
Hooks.on("canvasReady",()=>{
  if (!gm()) return;
  for (const t of canvas.scene?.tokens??[]) if (t.getFlag(scope,"poly")) checkForm(t).catch(warn);
});
Hooks.on("updateWorldTime",()=>single("sweep",sweep));
GMHub.register({
  name:"spellCards",local:{saves,advance,concentrate,endConcentration,concentrationIds,rule,onMarkedHit,areaFx,expireOnUse,cast,cubeArea,slowArea,itemCast,itemCost,payItem,turn,slot,choose,chooseResource,resourcePlan,spellSlots,formula,duration,save,draft,post,hexOn,bonus,meta,abilities},
  onReady:()=>{
    installSlowVisuals(animate);
    saves.recover();
    for (const c of game.combats) remember(c);
    if (game.user.isGM) {
      single("sweep",sweep);
      setInterval(()=>single("sweep",sweep),15000);
    }
  }
});

// Дополнительный к20 для произнесения за действие. ГМ решает, когда завершить каст.
function delayButton(panel,p,msg) {
  const b=document.createElement("button");
  b.textContent="Замедление · проверить заклинание за действие";
  b.type="button";
  b.onclick=()=>single("delay/"+p.src,async()=>{
    if (!gm()) return;
    const tokens=await Promise.all(p.targets.map(t=>resolve(t.uuid)));
    const affected=tokens.filter(t=>t?.actor?.effects.some(e=>!e.disabled && meta(e)?.id==="slow" && meta(e).src===p.src));
    const who=await choose("Кто произносит заклинание?",affected.map(t=>[t.uuid,t.name]));
    if (!who) return;
    const t=affected.find(t=>t.uuid===who);
    const roll=await new Roll("1d"+rule(p).delayDie).evaluate();
    const text=roll.total>=rule(p).delayAt?
      "Отложите подтверждение до следующего хода. Нужно снова потратить действие, иначе заклинание пропадает.":
      "Можно подтвердить заклинание сейчас.";
    await msg.update({content:frame(p)+"<b>Замедление · "+esc(t.name)+" · "+roll.total+"</b><br>"+text,
      rolls:[...msg.rolls,roll]});
  });
  panel.append(b);
}
function protectedFrom(a,origin,effect) {
  if (!origin || !a?.effects?.some(e=>!e.disabled && meta(e)?.id==="protect")) return false;
  const doc=foundry.utils.fromUuidSync(origin);
  const source=doc?.actor??doc?.item?.actor??(doc?.documentName==="Actor"?doc:null);
  return !!source && a.effects.some(e=>{
    const r=meta(e)?.rules?.protect;
    return !e.disabled && meta(e)?.id==="protect" && r?.types.includes(typeOf(source)) &&
      r.block.some(s=>effect.statuses?.has(s));
  });
}
Hooks.on("preCreateActiveEffect",e=>{
  if (!protectedFrom(e.parent,e.origin,e)) return;
  ui.notifications.info("Защита от зла и от добра · состояние заблокировано.");
  return false;
});

Hooks.on("dnd5e.preRollSavingThrow",config=>{
  const actor=config.subject;
  const slow=meta(actor?.effects?.find(e=>!e.disabled && meta(e)?.id==="slow"))?.rules?.slow;
  if (slow && config.ability===slow.penaltyAbility)
    config.rolls?.[0]?.parts?.push(String(slow.penalty));
  const origin=config.activity?.item?.uuid??config.item?.uuid;
  if (!origin || !actor?.effects) return;
  if (actor.effects.some(e=>!e.disabled && e.origin===origin &&
      protectedFrom(actor,origin,e))) {
    for (const roll of config.rolls??[]) (roll.options??={}).advantage=true;
  }
});
for (const hook of ["dnd5e.preRollAbilityCheck","dnd5e.preRollSkill"]) Hooks.on(hook,config=>{
  const a=config.subject;
  const ability=config.ability??a?.system?.skills?.[config.skill]?.ability;
  if (ability && a?.effects?.some(e=>!e.disabled && meta(e)?.id==="hex" && meta(e)?.ability===ability))
    for (const roll of config.rolls??[]) (roll.options??={}).disadvantage=true;
});

// Для штатных применений сроки обрабатывает DAE. Item Macro с preItemRoll
// останавливает workflow, поэтому учитываем его только при подтверждении ГМа.
async function expireOnUse(actor,...events) {
  if (!gm() || !actor) return;
  for (const effect of [...actor.effects]) {
    const m=meta(effect);
    if (m?.id!=="invisible" || effect.disabled || effect.isSuppressed) continue;
    const triggers=m.rules?.[m.id]?.specialDuration;
    if (events.some(event=>triggers?.includes(event)) && actor.effects.get(effect.id))
      await effect.delete();
  }
}

async function releaseIfLast(link) {
  const anchor=await resolve(link);
  const state=meta(anchor);
  if (state?.anchor!=="invisible" || !state.members) return;
  for (const uuid of state.members) {
    const token=await resolve(uuid);
    if (token?.actor?.effects.some(e=>meta(e)?.link===link)) return;
  }
  if (gm()) await endConcentration(anchor);
}

// Храним отметку на самом источнике. Истёкшие эффекты не создаём заново.
const suppressedStatus=e=>e.flags?.[scope]?.suppressedInvisible;
const isLit=a=>a.effects.some(e=>meta(e)?.id==="fire" && !e.disabled && !e.isSuppressed);
const visibilityJobs=new Map();
function syncVisibility(a) {
  const prior=visibilityJobs.get(a.uuid) ?? Promise.resolve();
  const job=prior.catch(warn).then(async()=>{
    const lit=isLit(a);
    for (const e of a.effects) {
      const m=meta(e), saved=suppressedStatus(e);
      const own=m?.id==="invisible" && m.rules?.invisible?.status;
      const status=own || CONFIG.specialStatusEffects?.INVISIBLE || "invisible";
      const statuses=new Set(e.statuses);
      if (lit) {
        if (e.disabled || e.isSuppressed || !statuses.delete(status)) continue;
        await e.update({statuses:[...statuses],"flags.gm-hub.suppressedInvisible":status});
      } else if (saved || (own && !statuses.has(own))) {
        // До 3.0.6 у наших заклинаний оставался пустой набор без отметки.
        statuses.add(saved || own);
        await e.update({statuses:[...statuses],"flags.gm-hub.-=suppressedInvisible":null});
      }
    }
  }).finally(()=>{if (visibilityJobs.get(a.uuid)===job) visibilityJobs.delete(a.uuid);});
  visibilityJobs.set(a.uuid,job);
  return job;
}
function visibilityChanged(e) {
  const a=e.parent;
  if (!gm() || !a?.effects || a.effects.get(e.id)!==e) return;
  if (meta(e)?.id==="fire" || (e.statuses?.has(CONFIG.specialStatusEffects?.INVISIBLE || "invisible") && isLit(a)))
    return syncVisibility(a).catch(warn);
}
Hooks.on("createActiveEffect",visibilityChanged);
Hooks.on("updateActiveEffect",visibilityChanged);
Hooks.on("deleteActiveEffect",e=>{
  if (!gm()) return;
  const m=meta(e);
  if (m?.anchor==="poly" && m.target) {
    return resolve(m.target).then(t=>{
      if (t?.getFlag(scope,"poly")?.link===e.uuid) return checkForm(t);
    }).catch(warn);
  }
  if (m?.id==="invisible" && m.link)
    return single("release/"+m.link,()=>releaseIfLast(m.link));
  if (m?.id!=="fire") return;
  return syncVisibility(e.parent).catch(warn);
});
