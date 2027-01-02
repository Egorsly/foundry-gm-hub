import GMHub from "../core.js";

// Item Macro задаёт параметры. В чате передаются данные, никогда не код.
const scope="gm-hub", key="combatSpell";
const cards=()=>GMHub.lib("spellCards"), kit=()=>GMHub.lib("kit");
const gm=()=>game.user.isGM && game.users.activeGM?.id===game.user.id;
const resolve=id=>foundry.utils.fromUuid(id);
const esc=x=>foundry.utils.escapeHTML(String(x??""));
const fail=text=>{throw Error(text);};
const warn=e=>{console.warn("gm-hub/combatSpells |",e);ui.notifications.warn(e.message);};
const clone=x=>foundry.utils.deepClone(x);
const flag=d=>d?.flags?.[scope]?.[key];
const state=m=>m.getFlag(scope,"spellState");
const busy=new Set();
async function once(id,run) {
  if (busy.has(id)) return;
  busy.add(id);
  try {return await run();} catch(e){warn(e);} finally {busy.delete(id);}
}
const center=t=>({x:t.x+t.width*t.parent.grid.size/2,y:t.y+t.height*t.parent.grid.size/2});
const feet=(s,a,b)=>Math.hypot(a.x-b.x,a.y-b.y)*s.grid.distance/s.grid.size;
const diameter=(s,r)=>2*r.radius*s.grid.size/s.grid.distance;
function inside(t,point,r) {
  const d=t.parent.grid.size, c=center(t);
  const x=Math.max(0,Math.abs(c.x-point.x)-Math.max(0,t.width-1)*d/2);
  const y=Math.max(0,Math.abs(c.y-point.y)-Math.max(0,t.height-1)*d/2);
  return (r.square?Math.max(x,y):Math.hypot(x,y))<=diameter(t.parent,r)/2+0.01;
}
function areaTargets(src,p) {
  const r=p.rules.combat;
  return Array.from(src.parent.tokens).filter(t=>t.actor && (!r.excludeSelf || t.uuid!==src.uuid) && inside(t,p.point,r));
}
const ref=t=>({uuid:t.uuid,actor:t.actor.uuid,name:t.name});
const types=["psychic","fire","lightning","cold","acid","necrotic","force","bludgeoning"];
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
function validateRule(p) {
  if (p.id!=="combat" || p.anchor || p.repeat || p.revert) fail("Неверный запрос.");
  const r=cards().rule(p);
  if (r.ash && GMHub.lib("particleFlight").checkAsh(r.ash)) fail("Проверьте параметры рассеивания.");
  if (!integer(p.level,r.base,9) || !integer(r.range,0,1000) ||
    (r.radius && !integer(r.radius,1,100)) || !Array.isArray(r.fx) ||
    !r.fx.every(f=>/^(jb2a|blfx)\.[a-z0-9_.-]+$/i.test(f)) || r.fx.length>6 ||
    (r.damage && !types.includes(r.damage)) || (r.condition && !["restrained","incapacitated","blinded"].includes(r.condition)) ||
    !/^#[a-f0-9]{6}$/i.test(r.color) || !/^[^<>]{1,90}$/.test(r.name)) fail("Проверьте параметры заклинания.");
  return r;
}
function checkPoint(src,p) {
  const r=p.rules.combat, q=p.point;
  if (!q || ![q.x,q.y].every(Number.isFinite) || feet(src.parent,center(src),q)>r.range+0.1 ||
    !canvas.dimensions.sceneRect.contains(q.x,q.y)) fail("Точка вне дистанции или сцены.");
}
function armored(a) {
  return a.items.some(i=>i.type==="equipment" && i.system.equipped && ["light","medium","heavy"].includes(i.system.type?.value));
}
async function context(p,author) {
  const r=validateRule(p),src=await resolve(p.src);
  if (!src?.actor || src.parent!==canvas.scene || src.actor.uuid!==p.actor ||
      !src.actor.testUserPermission(author,"OWNER")) fail("Откройте сцену заклинателя и проверьте владельца.");
  const targets=await Promise.all(p.targets.map(x=>resolve(x.uuid)));
  if (targets.some((t,i)=>!t?.actor || t.parent!==src.parent || t.actor.uuid!==p.targets[i].actor)) fail("Цель изменилась.");
  if (p.trigger) {
    const link=await resolve(p.link);
    if (!author.isGM || !link || link.disabled || targets.length!==1 || p.turn!==cards().turn()) fail("Эффект или ход закончился.");
    const f=flag(link);
    if (!f || f.src!==p.src || (f.target && f.target!==targets[0].uuid)) fail("Связь с эффектом изменилась.");
    if (f.link && !(await resolve(f.link))) fail("Концентрация закончилась.");
    return {src,targets,link};
  }
  if (!p.itemId || p.level<r.base) fail("Проверьте Item Macro.");
  if (r.see) {
    if (!r.self || targets.length!==1 || targets[0]!==src || !integer(r.see,1,100000)) fail("Проверьте параметры обнаружения.");
    if (src.sight?.enabled===false) fail("Включите зрение токена заклинателя.");
    detectionId(r);
  }
  const cost=cards().itemCost(p,src);
  if (p.dc && p.dc!==kit().spellDC(src.actor)) fail("СЛ изменилась.");
  if (r.radius || r.teleport) checkPoint(src,p);
  if (r.particles) {
    if (!r.teleport || !r.self || r.transit || targets.length!==1 || targets[0]!==src ||
        GMHub.lib("particleFlight").checkSand(r.particles))
      fail("Проверьте параметры перемещения и частиц.");
  }
  if (r.portal) {
    const v=r.portal;
    if (!r.teleport || !r.self || r.transit || r.particles || targets.length>2 || r.fx.length!==2 ||
        ![v.openMs,v.walkMs,v.lagMs,v.tailMs,v.exitMs,v.hideMs,v.fadeInMs,v.fadeOutMs,v.scaleMs,
          v.overlapMs,v.collapseMs,v.collapseInMs,v.collapseOutMs].every(ms=>integer(ms,0,5000)) ||
        ![v.scale,v.opacity,v.rotation,v.overshoot].every(Number.isFinite) || Math.abs(v.rotation)>360 ||
        v.scale<=0 || v.scale>10 || v.opacity<=0 || v.opacity>1 || v.overshoot<0.71 || v.overshoot>5 ||
        ![v.offsetX??0,v.offsetY??0].every(n=>Number.isFinite(n) && Math.abs(n)<=5) ||
        !Number.isFinite(v.gapCells??0) || (v.gapCells??0)<0 || (v.gapCells??0)>3 ||
        !v.walkMs || !v.collapseMs || v.hideMs>=v.openMs || v.exitMs>=v.openMs)
      fail("Проверьте параметры порталов.");
  }
  if (r.transit) {
    const v=r.transit;
    if (!r.teleport || !r.self || targets.length!==1 || targets[0]!==src ||
        ![v.hideMs,v.arrivalFxMs,v.appearAfterFxMs,v.fadeInMs,v.fadeOutMs].every(ms=>integer(ms,0,5000)) ||
        v.hideMs>=v.arrivalFxMs+v.appearAfterFxMs || !Number.isFinite(v.scale) || v.scale<=0 || v.scale>10 ||
        !Number.isFinite(v.rate) || v.rate<=0 || v.rate>5) fail("Проверьте параметры анимации перемещения.");
  }
  if (r.excludeSelf && feet(src.parent,center(src),p.point)>0.1) fail("Заклинатель переместился.");
  if (r.radius && !r.zone) {
    const set=new Set(areaTargets(src,p).map(t=>t.uuid));
    if (targets.length!==set.size || targets.some(t=>!set.has(t.uuid))) fail("Состав области изменился. Повторите применение.");
  } else {
    if (!targets.length || targets.length>(r.limit??1) || new Set(targets).size!==targets.length ||
        (r.self && targets[0]!==src)) fail("Проверьте число целей.");
    for (const t of targets) {
      if (kit().reachFt(src,t)>(r.teleport?r.passenger??0:r.range)) fail("Цель вне дистанции.");
      if (r.armor && armored(t.actor)) fail("Цель носит доспех.");
    }
  }
  if (r.teleport) p.moves=destinations(src,targets,p);
  // Сохраняем привязку на стороне ГМа до расхода действия. Не берём её из запроса игрока.
  let binding;
  if (p.turn && r.until==="turnEnd" && !r.targetTurn) {
    binding=GMHub.lib("durations").sourceInfo(src);
    if (!binding.combatId || binding.combatId!==game.combat?.id || binding.combatantId!==game.combat.combatant?.id)
      fail("Не удалось привязать эффект к ходу заклинателя. Проверьте токен в трекере боя.");
  }
  return {src,targets,cost,binding};
}
function destinations(src,targets,p) {
  const r=p.rules.combat, scene=src.parent, size=scene.grid.size;
  if (targets.slice(1).some(t=>t.width>src.width || t.height>src.height)) fail("Спутник слишком велик.");
  const moves=targets.map(t=>({_id:t.id,x:Math.round(p.point.x-src.width*size/2+t.x-src.x),
    y:Math.round(p.point.y-src.height*size/2+t.y-src.y)}));
  for (const [i,m] of moves.entries()) {
    const right=m.x+targets[i].width*size,bottom=m.y+targets[i].height*size;
    if (!canvas.dimensions.sceneRect.contains(m.x,m.y) || !canvas.dimensions.sceneRect.contains(right-1,bottom-1)) fail("За границей сцены.");
    if (scene.tokens.some(t=>!targets.includes(t) && t.actor && t.x<right && t.y<bottom &&
      t.x+t.width*size>m.x && t.y+t.height*size>m.y)) {
      if (r.collision) return null;
      fail("Место занято.");
    }
  }
  return moves;
}
function frame(p) {
  const r=validateRule(p);
  const lines=[p.tag,r.name,p.source,r.hint,...(r.attack && p.shots?.every(s=>s.info)?[]:p.lines??[]),...(!p.results?p.targets.map(t=>t.name):[])];
  return '<section style="border-left:4px solid '+r.color+';padding:6px">'+lines.filter(Boolean)
    .map((l,i)=>i===1?"<h3>"+esc(l)+"</h3>":"<div>"+esc(l)+"</div>").join("")+'</section>';
}
async function send(p,rolls=[],prompt=null) {
  const data={whisper:game.users.filter(u=>u.isGM).map(u=>u.id),content:frame(p),rolls,flags:{[scope]:{[key]:p}}};
  const reactionTo=GMHub.lib("hitReaction").reactionTo(p);
  if(reactionTo) data.flags[scope][key]={...p,reactionTo};
  if (game.user.isGM && prompt?.getFlag?.(scope,"attackPrompt") && prompt.author?.id===game.user.id) {
    await prompt.update({...data,["flags."+scope+".-=attackPrompt"]:null,["flags."+scope+".-=attackResults"]:null});
    return prompt;
  }
  return ChatMessage.create(data);
}
// Только вызывающий клиент хранит функцию. Через чат передаётся решение ГМа.
const pending=new Map();
function forget(id) {
  const entry=pending.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(id);
  return entry;
}
async function sendConfirmed(p,rolls,onConfirmed) {
  const request=await send({...p,notify:true},rolls);
  if (request && typeof onConfirmed==="function")
    pending.set(request.id,{onConfirmed,timer:setTimeout(()=>forget(request.id),15*60*1000)});
  return request;
}
Hooks.on("deleteChatMessage",msg=>{forget(msg.id);});
Hooks.on("updateChatMessage",(msg,changes,options,userId)=>{
  if (!pending.has(msg.id) || !game.users.get(userId)?.isGM) return;
  const decision=changes.flags?.[scope]?.castDecision??changes["flags."+scope+".castDecision"];
  if (state(msg)==="Отклонено" || decision?.ok===false) {forget(msg.id);return;}
  if (decision?.ok!==true) return;
  const entry=forget(msg.id);
  Promise.resolve().then(()=>entry.onConfirmed(decision.skip??[])).catch(warn);
});
async function notifyCaster(p,ok,skip=[]) {
  if (!p.results || p.requestId==null || !gm()) return;
  const request=game.messages.get(p.requestId);
  if (flag(request)?.notify && flag(request).src===p.src && flag(request).itemId===p.itemId)
    await request.setFlag(scope,"castDecision",{ok,skip});
}
function outcome(p,total,who="") {
  const r=p.rules.combat, pass=total!==null && total>=p.dc;
  const amount=pass && !r.full?(r.half?Math.floor(p.value/2):0):p.value;
  return {pass,amount,text:[who,total===null?"":total+(pass?" · успех":" · провал"),
    r.damage?amount+" "+r.damage:"",!pass?r.effect:""].filter(Boolean).join(" · ") || "Подтвердить"};
}
async function acceptSave(msg,q,die,by) {
  const p=clone(flag(msg)), w=p?.results?.[q.index]?.waiting;
  if (!w || w.user!==q.user || w.token!==q.token || w.actor!==q.actor || q.ability!==w.ability || q.dc!==w.dc) return false;
  p.results[q.index]=outcome(p,die.total,by);
  await msg.update({["flags."+scope+"."+key+".results"]:p.results});
  return true;
}
function attackResult(src,t,p,rolls) {
  const r=p.rules.combat, ac=kit().getAC(t), hits=[];
  if (!Number.isFinite(ac)) fail("Нет КД цели.");
  for (const shot of p.shots.filter(x=>x.target===t.uuid)) {
    const attack=rolls[shot.attack],nat=kit().getNaturalD20(attack);
    if (!nat || !Number.isFinite(attack.total)) fail("Нет броска атаки.");
    const hit=nat===20 || (nat!==1 && attack.total>=ac),crit=nat===20;
    const value=hit?rolls[shot.damage]?.total:0;
    if (!integer(value,0,1000)) fail("Нет урона атаки.");
    const bonus=hit && shot.hex!=null && cards().hexOn(src,t)?rolls[shot.hex]?.total:0;
    hits.push({hit,crit,value,bonus,ac,total:attack.total,attack:shot.info?{...shot.info,total:attack.total}:null,dice:GMHub.lib("cardUI")?.details(rolls[shot.damage]),
      hexDice:GMHub.lib("cardUI")?.details(rolls[shot.hex]),text:attack.total+" против КД "+ac+" · "+(crit?"крит":hit?"попадание":"промах")+
      (hit?" · "+value+" "+r.damage+(bonus?" + "+bonus+" некротического":""):"")});
  }
  return {hits,pass:!hits.some(h=>h.hit),text:hits.map(h=>h.text).join(" / ")};
}
async function calculate(msg,p,modes) {
  if (flag(msg)?.results || state(msg)) return;
  const {src,targets}=await context(p,msg.author),r=p.rules.combat;
  p.source=src.name;p.targets=targets.map(ref);
  if (!gm() || state(msg)) return;
  if (r.seconds && !p.trigger) p.previous=cards().concentrationIds(src.actor);
  if (r.attack && (!Array.isArray(p.shots) || p.shots.length!==r.rays+(p.level-r.base)*(r.extra??0) ||
      p.shots.some(s=>!targets.some(t=>t.uuid===s.target)))) fail("Проверьте распределение атак.");
  if (!r.attack && r.damage && (!r.teleport || p.moves===null)) {
    if (msg.rolls[0]?.total!==p.value || !integer(p.value,0,1000)) fail("Проверьте бросок урона.");
  }
  const publicRolls=[];
  p.results=[];
  if (!r.attack && r.damage) p.damageDice=GMHub.lib("cardUI")?.details(msg.rolls[0]);
  for (const [i,t] of targets.entries()) {
    if (r.attack) {
      const result=attackResult(src,t,p,msg.rolls);
      p.results.push(result);
      if (msg.author?.isGM) {
        const shots=p.shots.filter(s=>s.target===t.uuid);
        result.hits.forEach(({hit,crit},j)=>publicRolls.push({token:t,die:msg.rolls[shots[j].attack],hit,crit,info:shots[j].info,index:shots[j].attack}));
      }
      continue;
    }
    if (r.teleport && p.moves) {p.results.push({text:"Перенос",amount:0});continue;}
    if (r.minInt && t.actor.system.abilities.int.value<r.minInt) {
      p.results.push({text:"Иммунитет",pass:true,amount:0});continue;
    }
    if (r.autoImmune && t.actor.system.traits?.ci?.value?.has(r.autoImmune)) {
      p.results.push(outcome(p,p.dc,"Автоуспех"));continue;
    }
    if (r.save) {
      const mode=modes[i]??"normal",user=cards().saves.owner(t.actor);
      if (!integer(p.dc,1,100)) fail("Нет СЛ.");
      if (["str","dex"].includes(r.save) && ["stunned","paralyzed","unconscious","petrified"].some(k=>t.actor.statuses.has(k))) {
        p.results.push(outcome(p,null,"Автопровал"));continue;
      }
      if (user) {
        const waiting={kind:"combat",index:i,user:user.id,token:t.uuid,actor:t.actor.uuid,ability:r.save,dc:p.dc,mode};
        p.results.push({waiting,text:"Ждём · "+user.name});continue;
      }
      const die=await cards().saves.roll(t.actor,r.save,p.dc,mode);
      if (!die) return;
      publicRolls.push({token:t,die,ability:r.save,dc:p.dc});
      p.results.push(outcome(p,die.total,cards().saves.labels[mode]));continue;
    }
    p.results.push(outcome(p,null));
  }
  if (!gm() || state(msg)) return;
  if (p.notify) p.requestId=msg.id;
  const result=await cards().advance(msg,key,p,frame(p));
  if (r.attack) publicRolls.sort((a,b)=>a.index-b.index);
  if (result && publicRolls.length) await GMHub.lib("cardUI")?.publishRolls?.(r.name,publicRolls,src,result);
  for (const v of p.results) if (v.waiting) await cards().saves.ask(result,v.waiting,r.name,p.targets[v.waiting.index].name);
}
// Для атак броски уже в сообщении заклинателя. ГМ автоматически сверяет их с КД.
// calculate только публикует результат. Применение остаётся отдельной кнопкой ГМа.
function autoAttack(msg) {
  const p=flag(msg);
  if (!gm() || !p?.rules?.combat?.attack || p.results || p.trigger || state(msg)) return;
  if (foundry.utils.fromUuidSync(p.src)?.parent!==canvas.scene) return;
  return once("msg/"+msg.id,()=>calculate(msg,clone(p),[]));
}
Hooks.on("createChatMessage",autoAttack);
Hooks.on("updateChatMessage",(msg,d)=>{
  if (d.flags?.[scope]?.[key]?.shots) return autoAttack(msg);
});
Hooks.on("renderChatMessageHTML",function renderCombat(msg,html){
  if (!gm() || !flag(msg)) return;
  const p=clone(flag(msg)),r=validateRule(p);
  if (!msg.author?.isGM && p.trigger) return;
  const root=html.querySelector(".message-content")??html;
  if (root.querySelector(".combat-spells")) return;
  const panel=document.createElement("section");panel.className="combat-spells";root.append(panel);
  const line=text=>{const el=document.createElement("div");el.textContent=text;panel.append(el);return el;};
  const attackView=GMHub.lib("cardUI");
  if (r.attack && !p.results && p.shots?.every(s=>s.info)) {
    attackView?.volley(root,panel,0,p.shots.map(s=>({
      name:p.targets.find(t=>t.uuid===s.target)?.name??"",info:s.info,pending:true,
      parts:[{type:r.damage,value:msg.rolls[s.damage]?.total,dice:attackView.details(msg.rolls[s.damage])},
        {type:"necrotic",label:"Сглаз",value:msg.rolls[s.hex]?.total,dice:attackView.details(msg.rolls[s.hex])}]
    })),true);
  }
  function resultRow(t,v) {
    return line(t.name+(v?.hits?.length?(v.hits[0].ac?" · КД "+v.hits[0].ac:""):v?" · "+v.text:""));
  }
  if (state(msg)) {
    if (p.results && msg.author?.isGM) for (const [i,v] of p.results.entries()) {
      const row=resultRow(p.targets[i],v);
      attackView?.target(row,p.targets[i],v,r.save);
      if (v.hits) attackView?.hitRows(root,panel,i,r,v,true);
    }
    line(state(msg));
    if (String(state(msg)).startsWith("Подтверждено") && msg.author?.isGM && r.move && !p.trigger) {
      const button=document.createElement("button");button.type="button";button.textContent="Нарушена граница";
      button.onclick=()=>once("boundary/"+msg.id,async()=>{
        const t=await resolve(p.targets[0].uuid);
        const e=t?.actor?.effects.find(x=>flag(x)?.cast===msg.id);
        if (!e) fail("Эффект закончился.");
        await trigger(e,t,r.move);
      });
      panel.append(button);
    }
    return;
  }
  const controls=[],checks=[],view=GMHub.lib("cardUI");
  const button=(label,fn)=>{
    const b=document.createElement("button");b.type="button";b.textContent=label;panel.append(b);
    b.onclick=event=>{event.preventDefault();event.stopPropagation();return once("msg/"+msg.id,async()=>{if (gm() && !state(msg)) await fn();});};
  };
  if (p.results && !msg.author?.isGM) return;
  if (!p.results && r.radius && !r.zone && foundry.utils.fromUuidSync(p.src)?.parent!==canvas.scene) {
    line("Откройте сцену заклинателя для расчёта области.");
    button("Обновить",()=>{panel.remove();renderCombat(msg,html);});
    return;
  }
  if (!p.results && r.radius && !r.zone) {
    const src=foundry.utils.fromUuidSync(p.src);
    if (src?.parent===canvas.scene) p.targets=areaTargets(src,p).map(ref);
  }
  if (p.targets.length) line("Цели").className="gh-title";
  for (const [i,t] of p.targets.entries()) {
    const v=p.results?.[i], el=resultRow(t,v);
    view?.result(root,panel,el,t,i,r,v,p);
    if (!p.results && r.save) {
      const select=document.createElement("select");
      for (const [id,label] of Object.entries(cards().saves.labels)) select.add(new Option(label,id));
      el.append(select);controls.push(select);
    } else if (p.results && !r.teleport && !r.zone) {
      const check=document.createElement("input");check.type="checkbox";check.checked=true;
      el.prepend(check);checks[i]=check;
    }
  }
  if (!p.results && r.radius && !r.zone) button("Обновить цели",()=>{panel.remove();renderCombat(msg,html);});
  if (!p.results) button(r.save?"Бросить спасброски":r.attack?"Сверить атаки с КД":"Проверить",()=>calculate(msg,p,controls.map(s=>s.value)));
  else if (!p.results.some(v=>v.waiting)) button("Подтвердить применение",()=>once("cast/"+p.actor,()=>confirm(msg,p,checks.map(c=>c.checked),view?.snapshot(root))));
  button("Отклонить",async()=>{await msg.setFlag(scope,"spellState","Отклонено");if(p.results) {await notifyCaster(p,false);await cards().saves.cancel(msg);}});
});
async function confirm(msg,p,checks,factor=()=>1) {
  const view=GMHub.lib("cardUI");
  const adjusted=(i,value)=>view?.amount(value,factor(i,p.rules.combat.damage))??value;
  if (!gm() || state(msg) || !msg.author?.isGM || p.results.some(v=>v.waiting)) return;
  const priorMoves=JSON.stringify(p.moves);
  const {src,targets,cost,link,binding}=await context(p,msg.author),r=p.rules.combat;
  if (priorMoves!==JSON.stringify(p.moves)) fail("Место назначения изменилось.");
  if (!p.trigger && r.seconds && p.previous!==cards().concentrationIds(src.actor)) fail("Концентрация изменилась.");
  if (!gm() || state(msg)) return;
  const reactions=GMHub.lib("hitReaction");
  const block=reactions.blocked(msg.id);
  if(block) fail(block);
  const parent=p.reactionTo;
  if(parent) {
    const original=game.messages.get(parent);
    if(!original || state(original) || original.getFlag(scope,"startedApply") ||
      !reactions.attacks(original).some(h=>h.hit && h.tokenUuid===src.uuid))
      fail("Исходная атака завершена или цель изменилась. Отклоните реакцию.");
  }
  if(r.attack && (JSON.stringify(p.results)!==JSON.stringify(flag(msg)?.results) ||
    JSON.stringify(p.targets)!==JSON.stringify(flag(msg)?.targets))) fail("Карточка атаки обновилась. Проверьте цели повторно.");
  if(parent && game.combat?.started && (globalThis.MidiQOL?.hasUsedReaction?.(src.actor)===true ||
    game.modules.get("bg3-hud")?.api?.economy?.canPay?.(src.actor,"reaction")===false))
    fail("Реакция уже потрачена. Отклоните запрос.");
  const start={["flags."+scope+".spellState"]:"Применение начато. При ошибке сверить вручную."};
  if(r.attack) start["flags."+scope+".attackRecords"]=reactions.attacks(msg);
  await msg.update(start);
  p.cast=msg.id;
  let anchor=null;
  if (!p.trigger) {
    if (r.seconds) {
      const previous=src.actor.effects.filter(e=>e.statuses.has("concentrating") || cards().meta(e)?.anchor);
      if (!r.onlyFailure || p.results.some((v,i)=>!v.pass && checks[i]!==false)) {
        anchor=await cards().concentrate(p,src,targets.length?targets:[src],cost.activity);
      }
      for (const e of previous) if (src.actor.effects.get(e.id)) await cards().endConcentration(e);
    }
    try {await cards().payItem(p,src,cost);} catch(e){if(anchor) await cards().endConcentration(anchor);throw e;}
    await cards().expireOnUse(src.actor,"1Spell");
  }
  if (r.zone) {
    try {await zone(src,p,anchor);}
    catch(error) {if (anchor) await cards().endConcentration(anchor);throw error;}
  }
  else if (r.teleport && p.moves && r.particles) {
    const gmHubFlight={from:center(src),to:p.point,settings:r.particles,seed:Math.floor(Math.random()*4294967296)};
    await src.parent.updateEmbeddedDocuments("Token",p.moves,{animate:false,teleport:true,gmHubFlight});
  }
  else if (r.teleport && p.moves && r.portal) await portalTransit(src,targets,p);
  else if (r.teleport && p.moves && r.transit) await timedTeleport(src,p);
  else if (r.teleport && p.moves) {
    for (const t of targets) visual(r.fx[0],t.object,null,t.width*1.7);
    await src.parent.updateEmbeddedDocuments("Token",p.moves,{animate:false,teleport:true});
    for (const t of targets) visual(r.fx[1],t.object,null,t.width*1.7);
  } else {
    if (r.portal) await portalTransit(src,targets,p);
    if (r.radius) {
      if (r.fx[1]) visual(r.fx[1],src.object,p.point);
      visual(r.fx[0],p.point,null,diameter(src.parent,r)/src.parent.grid.size);
    }
    for (const [i,t] of targets.entries()) {
      if (checks[i]===false) continue;
      const v=p.results[i],a=t.actor;
      if (v.hits) {
        let landed=false;
        for (const [j,h] of v.hits.entries()) {
          const total=h.total??h.attack?.total, ac=kit().getAC(t);
          const hit=h.hit && (h.crit || !Number.isFinite(total) || !Number.isFinite(ac) || total>=ac);
          visual(r.fx[0],src.object,t.object,1,null,!hit,j*250);
          if (hit) {
            landed=true;
            await damage(a,adjusted(i,h.value),r.damage);
            if (h.bonus && cards().hexOn(src,t)) await cards().bonus(src,t,h.bonus,factor(i,"necrotic"));
          }
        }
        if (!landed) continue;
      } else {
        const ash=p.trigger?flag(link)?.r?.ash:r.ash;
        if (!(r.ash && !p.trigger) && !r.radius && !r.portal && !t.hidden) visual(r.fx[0],r.beam?src.object:t.object,r.beam?t.object:null,t.width*1.6);
        const amount=v.amount?adjusted(i,v.amount):0;
        const alive=ash && amount>0 && !defeated(a,ash);
        if (amount>0) await damage(a,amount,r.damage);
        if (alive && defeated(a,ash)) {
          const concentration=anchor??(flag(link)?.link?await resolve(flag(link).link):null);
          if (concentration) await cards().endConcentration(concentration);
          if (!p.trigger) await hitVisual(t,r,null,!v.pass);
          await scatter(t,ash);
          continue;
        }
        if (r.ash && !p.trigger && (v.pass || !r.effect || !r.loop)) await hitVisual(t,r);
      }
      if (p.trigger && (r.endAlways || (v.pass && r.endSave))) {
        if (cards().meta(link)?.anchor) await cards().endConcentration(link);
        else if (flag(link)?.link && (r.endAlways || r.endsCast)) {
          const e=await resolve(flag(link).link);if (e) await cards().endConcentration(e);
        } else await link.delete();
      }
      if (!v.pass && r.effect && !r.teleport) await applyEffect(src,t,p,anchor??link,binding);
    }
  }
  await msg.setFlag(scope,"spellState","Подтверждено"+(factor.note?.(p.targets,checks)??""));
  if (p.notify) await notifyCaster(p,true,targets.filter((t,i)=>checks[i]===false && !t.hidden).map(t=>t.id));

}
// Оба клипа привязаны к координатам. Все задержки считаются от одного старта.
// Оба среза одного прохода движутся одновременно. Координаты фиксируем до обновления документов.
async function portalTransit(src,targets,p) {
  const r=p.rules.combat,v=r.portal,scene=src.parent,grid=scene.grid.size;
  const transfer=async moves=>{
    const updated=await scene.updateEmbeddedDocuments("Token",moves,{animate:false,teleport:true});
    if (Array.isArray(updated) && updated.length!==moves.length) fail("Перемещение отменено.");
  };
  const fallback=()=>p.moves?transfer(p.moves):undefined;
  if (!globalThis.Sequence || targets.some(t=>t.hidden || !t.object || t.alpha===0) ||
      !r.fx.every(file=>kit().has(file))) return fallback();

  const starts=targets.map(center),alpha=targets.map(t=>({_id:t.id,alpha:t.alpha??1}));
  const offset=(a,n,k)=>({x:a.x+n.x*k,y:a.y+n.y*k});
  const delta=(a,b)=>({x:a.x-b.x,y:a.y-b.y});
  const length=a=>Math.hypot(a.x,a.y);
  const direction=delta(p.point,starts[0]);
  // Плоскость маски касается границы токена. Дополнительный зазор задаёт макрос.
  function gate(points,sign) {
    const options=[];
    for (let x=-1;x<=1;x++) for (let y=-1;y<=1;y++) {
      if (!x && !y) continue;
      const n={x:x/Math.hypot(x,y),y:y/Math.hypot(x,y)};
      const extent=t=>grid*(Math.abs(n.x)*t.width+Math.abs(n.y)*t.height)/2;
      const at=offset(points[0],n,extent(src)+grid*(v.gapCells??0));
      const clear=points.every((c,i)=>(at.x-c.x)*n.x+(at.y-c.y)*n.y+1e-6>=extent(targets[i]));
      if (clear) options.push({at,n,inside:canvas.dimensions.sceneRect.contains(at.x,at.y),
        score:sign*(direction.x*n.x+direction.y*n.y)});
    }
    const g=options.sort((a,b)=>b.inside-a.inside || b.score-a.score)[0];
    // Сдвигаем портал, маску и ориентир вместе после выбора направления.
    const shift={x:(v.offsetX??0)*src.width,y:(v.offsetY??0)*src.height};
    return {n:g.n,at:offset(g.at,shift,grid),face:offset(points[0],shift,grid)};
  }
  const ends=p.moves?.map((move,i)=>offset(starts[i],delta(move,targets[i]),1));
  const arrival=v.openMs+v.walkMs+(targets.length-1)*v.lagMs;
  const total=arrival+v.tailMs;
  const entry=gate(starts,1),exit=ends && gate(ends,-1);
  let start,failed=false;
  const simple=e=>{
    failed=true;
    console.warn("gm-hub/combatSpells | portal FX",e);
    visual(r.fx[0],entry.at,null,v.scale);
    if (exit) visual(r.fx[1],exit.at,null,v.scale,null,false,v.exitMs);
  };
  try {
    let seq=new globalThis.Sequence();
    for (const [i,g] of (ends?[entry,exit]:[entry]).entries()) {
      const delay=i*v.exitMs;
      seq=seq.effect().file(r.fx[i]).atLocation(g.at).size(grid*v.scale).opacity(v.opacity)
        .rotateTowards(g.face,{rotationOffset:v.rotation}).center() // Центр кольца на маске при любом повороте.
        .duration(ends?total-delay:v.collapseMs).delay(delay).zIndex(1);
      seq=ends?seq.fadeIn(v.fadeInMs).fadeOut(v.fadeOutMs).scaleIn(0,v.scaleMs,{ease:"easeOutBack"})
        :seq.fadeIn(v.collapseInMs).fadeOut(v.collapseOutMs).scaleOut(0,v.scaleMs,{ease:"easeInBack"});
    }
    if (ends) for (const [i,t] of targets.entries()) {
      const delay=v.openMs+i*v.lagMs;
      for (const [j,{at,n}] of [entry,exit].entries()) {
        const cell=delta(j?ends[i]:starts[i],at);
        const over=grid*Math.max(t.width,t.height)*v.overshoot;
        const extentOut=grid*(Math.abs(n.x)*t.width+Math.abs(n.y)*t.height)/2;
        const behind=offset({x:0,y:0},n,j?Math.max(extentOut,length(delta(starts[i],entry.at))):over);
        const base=j?behind:cell,move=delta(j?cell:behind,base);
        const span=2*(grid+length(cell)+length(behind));
        const edge={x:-n.y*span,y:n.x*span},other={x:-edge.x,y:-edge.y};
        const points=[edge,other,offset(other,n,-span),offset(edge,n,-span)];
        seq=seq.effect().copySprite(t.object).atLocation(at).spriteOffset(base)
          .shape("polygon",{points,isMask:true}).duration(arrival+v.overlapMs).zIndex(2);
        for (const axis of ["x","y"]) seq=seq.animateProperty("sprite","position."+axis,
          {from:0,to:move[axis],duration:v.walkMs,ease:"easeInOutSine",delay});
      }
    }
    start=Date.now();
    Promise.resolve(seq.play()).catch(simple);
  } catch(e) {
    start=Date.now();
    simple(e);
  }
  if (!ends) return;
  const until=ms=>kit().wait(Math.max(0,start+ms-Date.now()));
  await until(v.hideMs);
  // Переносим группу одной операцией, чтобы спутник не остался один при отмене.
  let hidden=false,moved=false;
  try {
    if (!failed) {
      hidden=true;
      await scene.updateEmbeddedDocuments("Token",targets.map(t=>({_id:t.id,alpha:0})),{animate:false});
    }
    await until(failed?v.openMs:arrival);
    if (canvas.scene!==scene || targets.some((t,i)=>length(delta(center(t),starts[i])) || t.hidden) ||
        !destinations(src,targets,p)) fail("Условия перемещения изменились.");
    await transfer(p.moves.map((move,i)=>({...move,alpha:alpha[i].alpha})));
    moved=true;
  } finally {
    if (hidden && !moved) await scene.updateEmbeddedDocuments("Token",alpha,{animate:false});
  }
}

async function timedTeleport(src,p) {
  const r=p.rules.combat,v=r.transit,scene=src.parent,move=p.moves[0];
  const alpha=src.alpha??1,origin=center(src),dest=center({...move,width:src.width,height:src.height,parent:scene});
  const transfer=()=>scene.updateEmbeddedDocuments("Token",[{...move,alpha}],{animate:false,teleport:true});
  if (src.hidden || !globalThis.Sequence || !r.fx.slice(0,2).some(file=>kit().has(file))) return transfer();
  const size=Math.max(src.width,src.height)*scene.grid.size*v.scale;
  const start=Date.now();
  const until=async ms=>{
    const left=ms-(Date.now()-start);
    if (left>0) await kit().wait(left);
  };
  try {
    let seq=new globalThis.Sequence();
    for (const [i,point] of [origin,dest].entries()) {
      if (!kit().has(r.fx[i])) continue;
      seq=seq.effect().file(r.fx[i]).atLocation(point).size(size).playbackRate(v.rate)
        .fadeIn(v.fadeInMs).fadeOut(v.fadeOutMs).delay(i?v.arrivalFxMs:0);
    }
    Promise.resolve(seq.play()).catch(e=>console.warn("gm-hub/combatSpells | teleport FX",e));
  } catch (e) {
    console.warn("gm-hub/combatSpells | teleport FX",e);
    return transfer();
  }
  await until(v.hideMs);
  let moved=false;
  try {
    await src.update({alpha:0},{animate:false});
    await until(v.arrivalFxMs+v.appearAfterFxMs);
    if (canvas.scene!==scene || center(src).x!==origin.x || center(src).y!==origin.y ||
        !destinations(src,[src],p)) fail("Условия перемещения изменились.");
    const updated=await transfer();
    if (Array.isArray(updated) && !updated.length) fail("Перемещение отменено.");
    moved=true;
  } finally {
    if (!moved) await src.update({alpha},{animate:false});
  }
}
// Последовательность задаёт макрос. Урон и решение о гибели проверяет ГМ.
async function hitVisual(t,r,loop=null,lethalBurn=false) {
  if (t.hidden || !t.object || !globalThis.Sequence) return;
  const file=kit().pickFile([r.fx[0],r.fx[2]]);
  const fire=(loop || lethalBurn) && r.fx[1] && kit().has(r.fx[1]);
  if (!file && !fire) return;
  try {
    const seq=new globalThis.Sequence({softFail:true});
    if (file) {
      const hit=seq.effect().file(file).atLocation(t.object).scaleToObject(r.ash.scale);
      if (fire) hit.waitUntilFinished(-r.ash.impactOverlapMs);
      else if (!loop) hit.waitUntilFinished();
    }
    if (fire) {
      const burn=seq.effect().file(r.fx[1]).attachTo(t.object).scaleToObject(r.ash.scale);
      if (loop) burn.persist().name(loop);
      else burn.duration(r.ash.burnMs).waitUntilFinished();
    }
    await seq.play({preload:true});
  } catch(e) {console.warn("gm-hub/combatSpells | impact",e);}
}
function defeated(a,v) {
  const hp=a.system.attributes.hp?.value;
  if (a.statuses?.has("dead")) return true;
  if (!Number.isFinite(hp) || hp>0) return false;
  return (v.npcAtZero && a.type==="npc" && !a.hasPlayerOwner) ||
    a.system.attributes.death?.failure>=3;
}
async function scatter(t,v) {
  if (t.hidden || !defeated(t.actor,v)) return;
  const id=foundry.utils.randomID(),seed=Math.floor(Math.random()*4294967296);
  // Одно событие на всех клиентах, без сдвига, удаления или изменения alpha документа.
  await t.update({"flags.gm-hub.scatter":id},{gmHubAsh:{settings:v,seed,id}});
  // Клиенты уже получили снимок. Скрытие не должно прерывать частицы.
  let concealed=false;
  const start=performance.now();
  try {
    if (!t.hidden && t.flags?.[scope]?.scatter===id && defeated(t.actor,v)) {
      await t.update({hidden:true});
      concealed=true;
    }
    await kit().wait(Math.max(0,v.durationMs-(performance.now()-start)));
  }
  finally {
    if (t.flags?.[scope]?.scatter===id) {
      const patch={"flags.gm-hub.-=scatter":null};
      if (concealed && t.hidden && (!v.hide || !defeated(t.actor,v))) patch.hidden=false;
      await t.update(patch);
    }
  }
}

async function damage(a,value,type) {
  if (value>0) await a.applyDamage([{value,type,properties:new Set(["mgc"])}]);
}
function visual(file,at,to,size=1,loop=null,miss=false,delay=0) {
  if (!file || !at || !globalThis.Sequence || !kit().has(file)) return;
  try {
    let v=new globalThis.Sequence().effect().file(file).atLocation(at).delay(delay);
    if (to) v=v.stretchTo(to).missed(miss);
    else v=v.size(size,{gridUnits:true});
    if (loop) {if (at.document) v=v.attachTo(at);v=v.persist().name(loop);}
    v.play().catch(warn);
  } catch(e){console.warn("gm-hub/combatSpells | FX",e);}
}

function changes(r) {
  const list=[];
  const add=(key,value,type="add")=>list.push({key,value:String(value),type,priority:20});
  if (Array.isArray(r.weaponResistance)) for (const type of new Set(r.weaponResistance)) {
    if (globalThis.CONFIG?.DND5E?.damageTypes?.[type]?.isPhysical)
      add("system.traits.dr.value",weaponKey(type));
  }
  if (r.ac) add("system.attributes.ac.bonus",Number(r.ac));
  if (r.armor) add("system.attributes.ac.calc","mage","override");
  if (r.noReaction) add("flags.bg3-hud.bonus.reaction",-1);
  // dnd5e 6.1: множитель применяется после прибавок к скорости.
  if (r.speed!=null) add("system.attributes.movement.multiplier",Number(r.speed),"multiply");
  if (r.actionBonus) add("flags.bg3-hud.bonus.action",Number(r.actionBonus));
  if (r.dexAdv) add("flags.midi-qol.advantage.ability.save.dex",1,"override");
  if (r.exhaust) for (const k of ["action","bonus","movement"]) add("flags.bg3-hud.cap."+k,0,"override");
  return list;
}
// В v14 режимы — словарь. Подготовленные значения могут включать чувства от листа.
function detectionId(r) {
  const modes=globalThis.CONFIG?.Canvas?.detectionModes??{};
  const id=r.detectionMode;
  if (typeof id==="string" && /^[a-z][a-z0-9_-]*$/i.test(id) && Object.hasOwn(modes,id)) return id;
  // Старый Item Macro не задавал ключ. Учитываем регистрацию режима под другим именем.
  const Mode=foundry.canvas?.perception?.DetectionModeInvisibility;
  const match=Object.keys(modes).find(k=>/^[a-z][a-z0-9_-]*$/i.test(k) &&
    (k==="seeInvisibility" || (typeof Mode==="function" && modes[k] instanceof Mode && modes[k].type===Mode.DETECTION_TYPES?.SIGHT)));
  if (!match) fail("В CONFIG.Canvas.detectionModes нет режима видения невидимого. Проверьте модули зрения.");
  return match;
}
function detectionPatch(t,r,old) {
  const id=detectionId(r), path="detectionModes."+id;
  const raw=(t._source??t).detectionModes?.[id];
  const previous=old?.flags?.[scope]?.dur?.restore?.find(x=>x.uuid===t.uuid)?.changes;
  const remove="detectionModes.-="+id;
  const changes=previous && (Object.hasOwn(previous,path) || Object.hasOwn(previous,remove))
    ?clone(previous):raw ? {[path]:clone(raw)} : {[remove]:null};
  const prior=t.detectionModes?.[id];
  const range=prior?.enabled?Math.max(r.see,Number(prior.range)||0):r.see;
  return {restore:[{uuid:t.uuid,changes}],update:{[path]:{enabled:true,range}}};
}
async function applyEffect(src,t,p,anchor,binding) {
  const r=p.rules.combat,a=t.actor,img=src.actor.items.get(p.itemId)?.img??"icons/svg/aura.svg";
  const opts={};
  if (anchor) Object.assign(opts,{concentration:src.actor,concentrationEffectId:anchor.id});
  if (r.until) Object.assign(opts,{expire:{source:r.targetTurn?t:src,on:r.until,next:r.until==="turnEnd",binding},seconds:binding?undefined:r.timeout});
  if (r.light) opts.restore=[{uuid:t.uuid,changes:{"light.bright":t.light?.bright??0,"light.dim":t.light?.dim??0}}];
  if (r.after) {
    opts.onEnd={effects:[{name:String(r.after.name),img,system:{changes:changes(r.after)},
      flags:{[scope]:{durTemplate:{expire:{self:true,on:"turnEnd"},seconds:r.after.timeout}}}}]};
  }
  const old=a.effects.filter(e=>flag(e)?.effect && flag(e).name===r.name && !e.disabled);
  const refresh=r.see && old.find(e=>flag(e).target===t.uuid && flag(e).r?.see);
  const vision=r.see?detectionPatch(t,r,refresh):null;
  if (vision) opts.restore=vision.restore;
  for (const e of old) if (e!==refresh) await e.delete();
  const loop="combat-"+foundry.utils.randomID();
  if (r.loop) opts.anims=[loop];
  if (r.outro) opts.outro={tokenUuid:t.uuid,files:r.fx.slice(2),random:true,attach:true,scale:1.6,
    overlapMs:Math.max(0,Number(r.outro.overlapMs)||0)};
  const info={effect:true,cast:p.cast,name:r.name,src:src.uuid,target:t.uuid,itemId:p.itemId,link:anchor?.uuid??null,
    level:p.level,dc:p.dc??kit().spellDC(src.actor),r,until:r.time?game.time.worldTime+r.time:null};
  const data={name:r.name,img,origin:anchor?.uuid??src.actor.items.get(p.itemId)?.uuid,
    statuses:r.condition?[r.condition]:[],system:{changes:changes(r)},flags:{[scope]:{[key]:info}}};
  if (r.time) data.duration={seconds:r.time,startTime:game.time.worldTime};
  if (refresh) {
    await refresh.update({"flags.gm-hub.combatSpell":info,"flags.gm-hub.dur.restore":vision.restore,
      "duration.startTime":game.time.worldTime,"duration.seconds":r.time});
  } else {
    const [created]=await a.createEmbeddedDocuments("ActiveEffect",[GMHub.lib("durations").link(data,opts)]);
    if (!created) return;
  }
  if (r.light) await t.update({"light.bright":r.light,"light.dim":r.light*2});
  if (vision) await t.update(vision.update);
  if (r.track) await reportPosition(info,t);
  if (r.loop && r.ash && !p.trigger) await hitVisual(t,r,loop);
  else if (r.loop && !t.hidden) visual(r.fx[1],t.object,null,t.width*(r.ash?.scale??1.6),loop);
}
async function terrain(region,r) {
  // У разных сборок v14 набор действий и ключи сложности задаёт система.
  try {
    const entry=Object.entries(globalThis.CONFIG?.RegionBehavior?.dataModels??{})
      .find(([id,model])=>id==="modifyMovementCost" || model.name==="ModifyMovementCostRegionBehaviorType");
    if (!entry) throw Error("Нет поведения стоимости движения");
    const [type,model]=entry,fields=model.schema.fields;
    const system={};
    if (fields.multiplier) system.multiplier=r.terrain;
    else if (fields.difficulty && fields.difficulty.constructor.name==="NumberField") system.difficulty=r.terrain-1;
    else throw Error("Неизвестный формат сложности местности");
    await region.createEmbeddedDocuments("RegionBehavior",[{name:r.name,type,system}]);
  } catch(e) {console.warn("gm-hub/combatSpells | terrain",e);ui.notifications.warn(r.name+" · учитывайте труднопроходимую местность вручную.");}
}
// Все лучи стартуют параллельно. Длина клипа может отличаться для каждого угла.
async function zoneCornerRays(src,point,rad,files,active) {
  const available=files.filter(file=>kit().has(file));
  if (!available.length) return;
  const loader=globalThis.Sequencer?.Preloader;
  if (loader?.preloadForClients) {
    try {await loader.preloadForClients(available);}
    catch(e) {console.warn("gm-hub/combatSpells | zone preload",e);}
  }
  if (!active() || src.hidden || !src.object) return;
  const origin=center(src);
  const corners=[[-1,-1],[1,-1],[1,1],[-1,1]];
  const results=await Promise.allSettled(corners.map(async ([dx,dy],i)=>{
    const to={x:point.x+dx*rad,y:point.y+dy*rad};
    if (origin.x===to.x && origin.y===to.y) return;
    const seq=new globalThis.Sequence({softFail:true});
    seq.effect().file(available[i%available.length]).atLocation(origin).stretchTo(to).waitUntilFinished();
    await seq.play();
  }));
  for (const result of results) if (result.status==="rejected")
    console.warn("gm-hub/combatSpells | zone ray",result.reason);
}
async function zone(src,p,anchor) {
  const r=p.rules.combat,s=src.parent,{x,y}=p.point,rad=diameter(s,r)/2;
  const info={zone:true,r,src:src.uuid,level:p.level,dc:p.dc,itemId:p.itemId,point:p.point};
  await anchor.update({["flags."+scope+"."+key]:info});
  const flags={[scope]:{combatLink:anchor.uuid}};
  const shape=r.square?{type:"rectangle",x:x-rad,y:y-rad,width:2*rad,height:2*rad,rotation:0}:
    {type:"circle",x,y,radius:rad};
  const region=(await s.createEmbeddedDocuments("Region",[{name:r.name,color:r.color,shapes:[shape],flags}]))[0];
  if (r.terrain && region) await terrain(region,r);
  if (r.dark) await s.createEmbeddedDocuments("AmbientLight",[{x:Math.round(x),y:Math.round(y),walls:true,
    config:{negative:true,bright:r.radius,dim:0},flags}]);
  if (r.cornerRays && r.square && globalThis.Sequence && !src.hidden && src.object) {
    const active=()=>canvas.scene===s && !!src.actor.effects.get(anchor.id) && !anchor.disabled;
    try {await zoneCornerRays(src,p.point,rad,r.fx.slice(1,-1),active);}
    catch(e) {console.warn("gm-hub/combatSpells | zone intro",e);}
    if (!active()) return;
  }
  visual(r.fx[0],p.point,null,rad*2/s.grid.size,"combat-"+anchor.uuid);
  if (r.blind) for (const t of s.tokens) if (t.actor) await syncBlind(anchor,t,info);

}
async function reportPosition(info,t) {
  const src=await resolve(info.src);
  if (!src?.actor) return;
  const point=center(t);
  const label=canvas.scene===t.parent?canvas.grid.getOffset(point):null;
  const last=game.messages.find?.(m=>m.author?.isGM && m.flags?.[scope]?.position===info.cast && m.flags?.[scope]?.target===t.uuid);
  const data={flags:{[scope]:{notice:true,position:info.cast,target:t.uuid}},whisper:game.users.filter(u=>u.isGM || src.actor.testUserPermission(u,"OWNER")).map(u=>u.id),
    content:"<b>"+esc(info.name)+"</b> · "+esc(t.name)+" · "+esc(t.parent.name)+
      (label?" · ряд "+(label.i+1)+", столбец "+(label.j+1):" · "+Math.round(point.x)+", "+Math.round(point.y))};
  if (last && info.cast) await last.update(data); else await ChatMessage.create(data);
}
async function syncBlind(e,t,f) {
  const d=t.parent.grid.size, c=center(t);
  const fits=Math.hypot(Math.abs(c.x-f.point.x)+t.width*d/2,Math.abs(c.y-f.point.y)+t.height*d/2)<=diameter(t.parent,f.r)/2;
  const old=t.actor.effects.find(x=>x.flags?.[scope]?.zoneBlind===e.uuid);
  if (!fits && old) return old.delete();
  if (!fits || old) return;
  const src=await resolve(f.src);
  if (!src?.actor) return;
  const data=GMHub.lib("durations").link({name:f.r.name,img:src.actor.items.get(f.itemId)?.img,statuses:["blinded"],
    flags:{[scope]:{zoneBlind:e.uuid}}},{concentration:src.actor,concentrationEffectId:e.id});
  await t.actor.createEmbeddedDocuments("ActiveEffect",[data]);
}
async function removeZone(e) {
  for (const scene of game.scenes) for (const [type,list] of [["Region",scene.regions],["AmbientLight",scene.lights]]) {
    const ids=list.filter(d=>d.flags?.[scope]?.combatLink===e.uuid).map(d=>d.id);
    if (ids.length) await scene.deleteEmbeddedDocuments(type,ids);
  }
  await globalThis.Sequencer?.EffectManager?.endEffects({name:"combat-"+e.uuid});
}
Hooks.on("deleteActiveEffect",e=>{if(gm() && flag(e)?.zone) removeZone(e).catch(warn);});
async function trigger(e,t,spec) {
  const info=flag(e);
  if (!info || !spec || !gm() || !t?.actor) return;
  const src=await resolve(info.src);
  if (!src?.actor) return;
  const roll=spec.roll && /^\d{1,2}d(4|6|8|10|12)$/.test(spec.roll)?await new Roll(spec.roll).evaluate():null;
  const r={name:info.r.name,base:info.r.base,hint:spec.hint??info.r.hint,save:null,seconds:0,limit:1,
    range:0,action:"action",color:info.r.color,fx:info.r.fx.slice(-1),...spec};
  const p={id:"combat",rules:{combat:r},trigger:true,link:e.uuid,src:src.uuid,actor:src.actor.uuid,
    itemId:info.itemId,source:src.name,tag:"Продолжение · без расхода",level:info.level,targets:[ref(t)],
    turn:cards().turn(),value:roll?.total??0,dc:info.dc,lines:[roll?roll.formula+" = "+roll.total:"",r.save?r.save+" · СЛ "+info.dc:""]};
  await send(p,roll?[roll]:[]);
}
function* effects(scene) {
  const seen=new Set();
  for (const t of scene.tokens) for (const e of t.actor?.effects??[]) {
    if (e.disabled || seen.has(e.uuid) || !flag(e)) continue;
    seen.add(e.uuid);yield e;
  }
}
async function pulse(t,phase) {
  if (!gm() || !t?.actor) return;
  for (const e of effects(t.parent)) {
    const f=flag(e),r=f.r;
    if (f.effect && f.target===t.uuid && phase==="end") await trigger(e,t,r.repeat);
    if (!f.zone || !inside(t,f.point,r)) continue;
    const caught=t.actor.effects.find(v=>flag(v)?.link===e.uuid && !v.disabled);
    if (phase==="start" && caught && r.trapped) await trigger(e,t,r.trapped);
    else if (!caught || !r.trapped) await trigger(e,t,r[phase]);
  }
}
const turns=new Map();
function remember(c){turns.set(c.id,{key:c.round+"/"+c.turn,token:c.combatant?.token});}
Hooks.on("updateCombat",(c,delta)=>{
  if (!c.started || !("turn" in delta || "round" in delta)) return;
  const last=turns.get(c.id);remember(c);
  if (!gm() || last?.key===turns.get(c.id).key) return;
  pulse(last?.token??c.combatants.get(c.previous?.combatantId)?.token,"end").catch(warn);
  pulse(c.combatant?.token,"start").catch(warn);
});
Hooks.on("deleteCombat",c=>turns.delete(c.id));
const positions=new Map(),entries=new Map();
function rememberPosition(t){positions.set(t.uuid,{x:t.x,y:t.y});}
Hooks.on("createToken",rememberPosition);
Hooks.on("deleteToken",t=>positions.delete(t.uuid));
Hooks.on("preUpdateToken",(t,d)=>{
  if ("x" in d || "y" in d) positions.set(t.uuid,{x:t.x,y:t.y});
});
Hooks.on("updateToken",(t,d)=>{
  if (!gm() || !t.actor || !("x" in d || "y" in d)) return;
  const old=positions.get(t.uuid);
  rememberPosition(t);
  for (const e of effects(t.parent)) {
    const f=flag(e),r=f.r;
    if (f.zone && r.blind) syncBlind(e,t,f).catch(warn);
    if (f.effect && f.target===t.uuid && r.track) reportPosition(f,t).catch(warn);
    if (f.effect && f.target===t.uuid && r.move) trigger(e,t,r.move).catch(warn);
    if (!f.zone || !r.enter || !inside(t,f.point,r)) continue;
    const id=e.uuid+t.uuid,now=cards().turn();
    if (now && entries.get(id)===now || t.actor.effects.some(x=>flag(x)?.link===e.uuid)) continue;
    if (old && inside({...old,width:t.width,height:t.height,parent:t.parent},f.point,r)) continue;
    entries.set(id,now);trigger(e,t,r.enter).catch(warn);
  }
});
async function expire() {
  if (!gm()) return;
  for (const s of game.scenes) for (const e of effects(s)) {
    const f=flag(e);
    if (f.until && f.until<=game.time.worldTime) await e.delete();
  }
}
async function recoverZones() {
  if (!gm()) return;
  const links=new Set();
  for (const scene of game.scenes) for (const list of [scene.regions,scene.lights])
    for (const doc of list??[]) if (doc.flags?.[scope]?.combatLink) links.add(doc.flags[scope].combatLink);
  for (const uuid of links) if (!await resolve(uuid)) await removeZone({uuid});
}
Hooks.on("updateWorldTime",()=>expire().catch(warn));
Hooks.on("updateItem",item=>{
  if (!gm() || !item.actor || !armored(item.actor)) return;
  for (const e of item.actor.effects) if (flag(e)?.r?.armor) e.delete().catch(warn);
});

function modifiers(a) {
  return Array.from(a?.effects??[]).filter(e=>!e.disabled && !e.isSuppressed && flag(e)?.effect);
}
function penalty(a,kind) {
  return modifiers(a).map(e=>flag(e).r[kind]).filter(d=>/^1d(4|6|8|10|12)$/.test(d)).map(d=>" - "+d).join("");
}
for (const [hook,kind] of [["Attack","attackPenalty"],["AbilityCheck","checkPenalty"],["Skill","checkPenalty"],["SavingThrow","savePenalty"]]) {
  Hooks.on("dnd5e.preRoll"+hook,c=>{
    const a=c.subject?.actor??c.subject,roll=c.rolls?.[0];
    if (!roll?.parts) return;
    const value=penalty(a,kind)+(kind==="savePenalty" && (c.concentration || c.isConcentration)?penalty(a,"focusPenalty"):"");
    if (value) roll.parts.push("0"+value);
  });
}
Hooks.on("dnd5e.rollSavingThrow",(rolls,c)=>{
  if (!rolls?.length) return;
  const a=c.subject?.actor??c.subject;
  for (const e of modifiers(a)) if (flag(e).r.onceSave && e.isOwner) e.delete().catch(warn);
});
// Дополнительные типы сопротивления dnd5e. Система сама учитывает уже
// имеющееся сопротивление, иммунитет, уязвимость и округление.
const weaponKey=type=>"gmhubWeapon_"+type;
const weaponHits=new WeakSet();
function hasProperty(d,key) {
  return d.properties?.has?.(key) || d.properties?.includes?.(key);
}
function registerWeaponTypes() {
  const config=globalThis.CONFIG?.DND5E;
  if (!config?.damageResistanceTypes) return;
  for (const [type,info] of Object.entries(config.damageTypes)) {
    if (!info.isPhysical) continue;
    config.damageResistanceTypes[weaponKey(type)]??={
      label:game.i18n.localize(info.label)+" (оружие)",icon:info.icon,
      filter:{check:d=>d.type===type && !hasProperty(d,"falling") &&
        (weaponHits.has(d) || hasProperty(d,"weapon"))}
    };
  }
}
Hooks.on("setup",registerWeaponTypes);
function fromWeapon(options) {
  const msg=options.originatingMessage,midi=options.midi;
  const ref=midi?.workflow??options.workflow;
  const workflowId=typeof ref==="string"?ref:midi?.workflowId??options.workflowId;
  const workflow=workflowId?globalThis.MidiQOL?.Workflow?.getWorkflow?.(workflowId)??ref:ref;
  const sources=[options.subject,options.activity,options.item,workflow?.activity,workflow?.item,
    midi?.activity,midi?.item,midi,msg?.activity,msg?.item,msg?.system?.item];
  const matches=s=>s?.type==="weapon" || s?.item?.type==="weapon" ||
    ["mwak","rwak"].includes(s?.actionType) || s?.attack?.type?.classification==="weapon";
  if (sources.some(matches)) return true;
  if (msg) {
    try {
      if (matches(msg.getAssociatedItem?.()) || matches(msg.getAssociatedActivity?.())) return true;
    } catch (error) {console.warn("gm-hub/combatSpells | Источник урона недоступен",error);}
  }
  const uuid=midi?.itemUuid??options.itemUuid;
  return !!uuid && matches(foundry.utils.fromUuidSync(uuid,{strict:false}));
}
Hooks.on("dnd5e.preCalculateDamage",(a,damages,options={})=>{
  if (!Array.isArray(damages) || !Array.from(a.system.traits?.dr?.value??[]).some(k=>k.startsWith("gmhubWeapon_"))) return;
  // Метка действует только для копии пакета урона в текущем calculateDamage.
  if (fromWeapon(options)) for (const d of damages) weaponHits.add(d);
});
GMHub.register({name:"combatSpells",local:{send,sendConfirmed,inside,acceptSave,center,feet,penalty,armored},
  onReady(){registerWeaponTypes();for (const c of game.combats) remember(c);for(const s of game.scenes) for(const t of s.tokens) rememberPosition(t);recoverZones().catch(warn);expire().catch(warn);}});
