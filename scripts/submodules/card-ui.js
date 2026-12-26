import GMHub from "../core.js";

// Только представление и выбор ГМа. Исходные броски в сообщении не меняются.
const scope="gm-hub", factors=[0,0.25,0.5,1,2], labels=["0","¼","½","1","2"];
const types={acid:"Кислота",cold:"Холод",fire:"Огонь",force:"Силовое поле",lightning:"Электричество",
  necrotic:"Некротический",poison:"Яд",psychic:"Психический",radiant:"Излучение",thunder:"Звук",
  bludgeoning:"Дробящий",piercing:"Колющий",slashing:"Рубящий"};
const node=(tag,cls,text)=>{
  const el=document.createElement(tag);
  el.className=cls;
  if (text!=null) el.textContent=String(text);
  return el;
};
const getDoc=id=>{try {return id && foundry.utils.fromUuidSync(id);} catch {return null;}};
const picks=new WeakMap();
function amount(value,factor=1) {
  return Math.floor(Number(value)*(factors.includes(factor)?factor:1));
}
function pick(root,i,type) {
  return picks.get(root)?.get(i)?.get(type)??1;
}
function icon(path) {
  const img=node("img","gh-icon");
  img.src=path;img.alt="";
  return img;
}
function snapshot(root) {
  const values=new Map();
  for (const [i,group] of picks.get(root)??[]) values.set(i,new Map(group));
  const factor=(i,type)=>values.get(i)?.get(type)??1;
  factor.note=(targets,selected)=>{
    const notes=[];
    for (const [i,group] of values) {
      if (!targets[i] || selected[i]===false) continue;
      for (const [type,f] of group) if (f!==1)
        notes.push(targets[i].name+" · "+(types[type]??type)+" ×"+labels[factors.indexOf(f)]);
    }
    return notes.length?" · "+notes.join(" · "):"";
  };
  return factor;
}
function skin(box,p) {
  if (!box || box.classList.contains("gh-card")) return;
  box.classList.add("gh-card");
  const src=getDoc(p?.src??p?.sourceTokenUuid);
  const item=src?.actor?.items?.get(p?.itemId??p?.itemUse?.itemId);
  if (item?.img) box.prepend(icon(item.img));
}
function details(roll) {
  const dice=roll?.dice?.flatMap(d=>d.results?.filter(r=>r.active!==false).map(r=>r.result)??[])??[];
  return [roll?.formula,dice.length?"["+dice.join(", ")+"]":""].filter(Boolean).join(" ");
}
// Снимок уже вычисленного Roll. Не пересчитываем формулу и не читаем лист при рендере.
function breakdown(roll,{abl,mod,prof,bonus="",penalty="",nat}) {
  const abilities={str:"Сила",dex:"Ловкость",con:"Телосложение",int:"Интеллект",wis:"Мудрость",cha:"Харизма"};
  const [die,...other]=roll.dice??[];
  const kept=r=>r.active!==false && !r.discarded;
  const signed=n=>n<0?"−"+Math.abs(n):"+"+n;
  const parts=[];
  const results=die?.results??[];
  const natural=nat??results.find(kept)?.result??die?.total;
  const rejected=results.filter(r=>!kept(r)).map(r=>r.result);
  parts.push("d20 · "+natural+(rejected.length?" · отброшено "+rejected.join(", "):""));
  parts.push((abilities[abl]??abl)+" "+signed(mod),"Бонус владения "+signed(prof));
  const penalties=penalty.match(/1d\d+/gi)??[];
  const split=Math.max(0,other.length-penalties.length);
  const penaltyDice=other.slice(split);
  const extra=roll.total-natural-mod-prof+penaltyDice.reduce((n,d)=>n+d.total,0);
  const values=other.slice(0,split).flatMap(d=>d.results?.filter(kept).map(r=>r.result)??[d.total]);
  if (bonus || extra) parts.push("Бонус атаки "+signed(extra)+(bonus?" · "+bonus:"")+
    (values.length?" ["+values.join(", ")+"]":""));
  penaltyDice.forEach((d,i)=>parts.push("Штраф "+penalties[i]+" · −"+d.total));
  parts.push((roll.formula??"d20")+" = "+roll.total);
  return {total:roll.total,parts};
}
// Публикуем только итог уже брошенных костей. У служебной карточки остаются
// её адресаты, ссылки на документы и кнопки применения.
async function publishRolls(title,entries,source=null,parent=null) {
  if (!game.user.isGM || game.users.activeGM?.id!==game.user.id || !entries.length) return;
  try {
    const esc=value=>foundry.utils.escapeHTML(String(value));
    const hidden=t=>t?.hidden || t?.actor?.statuses?.has("invisible");
    const names={str:"Сила",dex:"Ловкость",con:"Телосложение",int:"Интеллект",wis:"Мудрость",cha:"Харизма"};
    const rows=[];
    for (const {token,die,ability,dc,hit,crit,info,protectArea} of entries) {
      if (!Number.isFinite(die?.total)) continue;
      if (protectArea && hidden(token)) continue;
      const name=hidden(token)?"Скрытая цель":token?.name??"Цель";
      const save=!!ability, success=save?die.total>=dc:hit;
      if (typeof success!=="boolean") continue;
      const label=save?"Спасбросок · "+(names[ability]??ability):"Атака "+(rows.length+1);
      const mark=save?(success?"Успех":"Провал"):(crit?"Крит":hit?"Попадание":"Промах");
      const d20=die.dice?.find(d=>d.faces===20);
      const values=d20?.results??[];
      const natural=values.find(r=>r.active!==false && !r.discarded)?.result??d20?.total;
      const discarded=values.filter(r=>r.active===false || r.discarded).map(r=>r.result);
      const delta=die.total-natural;
      const detail=Number.isFinite(natural)?"d20 · "+natural+(discarded.length?" · отброшено "+discarded.join(", "):"")+
        " · модификаторы "+(delta>=0?"+":"")+delta:"";
      const parts=!save && !hidden(source) && !hidden(token) && info?.total===die.total && Array.isArray(info.parts)
        ?info.parts:[detail].filter(Boolean);
      rows.push('<div class="gh-part">'+esc(name)+(save?" · СЛ "+esc(dc):"")+'</div>'+
        '<details class="gh-detail gh-roll"><summary class="'+outcomeClass(success)+'"><span>'+
        esc(label+" · "+mark)+'</span><strong>'+esc(die.total)+'</strong></summary>'+
        parts.map(part=>'<div class="gh-part">'+esc(part)+'</div>').join("")+'</details>');
    }
    if (!rows.length) return;
    const heading=hidden(source)?"Броски ГМа":(source?.name?source.name+" · ":"")+title;
    const group=parent?.id;
    const existing=group!=null && game.messages.find(m=>m.author?.isGM && m.flags?.[scope]?.publicFor===group);
    if (existing) return await existing.update({content:existing.content+rows.join("")});
    return await ChatMessage.create({whisper:[],blind:false,speaker:{alias:game.user.name},
      content:"<h3>"+esc(heading)+"</h3>"+rows.join(""),
      flags:{[scope]:{notice:true,...(group!=null?{publicFor:group}:{})}}});
  } catch (error) {
    console.warn("gm-hub | публикация бросков",error);
    ui.notifications.warn("Не удалось показать бросок всем. Результат сохранён у ГМа.");
  }
}
function outcomeClass(success) {
  return success===true?"gh-good":success===false?"gh-bad":"";
}
function attackRow(parent,info,label,hit) {
  if (!Number.isFinite(info?.total) || !Array.isArray(info.parts)) return;
  const detail=node("details","gh-detail gh-roll"),summary=node("summary",outcomeClass(hit));
  summary.append(node("span","",label),node("strong","",info.total));
  detail.append(summary);
  for (const line of info.parts) detail.append(node("div","gh-part",line));
  parent.append(detail);
}
async function reportAttack(prompt,attacks) {
  try {await prompt.setFlag(scope,"attackResults",attacks);}
  catch (err) {console.warn("gm-hub/attack | карточка заклинателя",err);}
}
function target(row,t,result,save) {
  row.classList.add("gh-target");
  const token=getDoc(t.uuid??t.tokenUuid);
  if (token?.texture?.src && !/\.(webm|mp4)(\?|$)/i.test(token.texture.src)) row.prepend(icon(token.texture.src));
  const ac=token?.actor?.system?.attributes?.ac?.value;
  if (!save && Number.isFinite(ac) && !result?.hits?.some(h=>h.text)) row.append(node("span","gh-ac","КД "+ac));
  if (!result) return;
  const hits=result.hits;
  const landed=hits?.filter(h=>h.hit).length;
  const mark=result.waiting?"Ждём":hits?landed?(hits.some(h=>h.crit)?"Крит":"Попадание")+
    (hits.length>1?" "+landed+"/"+hits.length:""):"Промах":
    /иммунитет/i.test(result.text)?"Иммунитет":save?result.pass?"Успех":"Провал":"";
  if (mark) {
    const tone=result.waiting?"gh-wait":mark==="Иммунитет"?"":outcomeClass(hits?landed>0:result.pass);
    if (tone) row.classList.add(tone);
    row.append(node("strong","gh-mark",mark));
  }
}
function volley(root,parent,i,shots,locked=false) {
  const parts=shots.flatMap((s,shot)=>(s.parts??[]).map(part=>({...part,shot})));
  controls(root,parent,i,parts,locked,shots);
}
function controls(root,parent,i,parts,locked=false,shots=null) {
  const groups=new Map();
  for (const part of parts) {
    if (!part.type || !(part.value>0) || !Number.isFinite(Number(part.value))) continue;
    const key=shots?part.shot+"/"+part.type:part.type;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(part);
  }
  if (!groups.size && !shots) return;
  if (!picks.has(root)) picks.set(root,new Map());
  const choices=new Map(),refreshers=new Map();
  if (!locked) picks.get(root).set(i,choices);
  const block=node("div","gh-damage");
  if (!shots) block.append(node("div","gh-title","Урон"));
  parent.append(block);
  const rows=shots?.map((s,j)=>{
    const row=node("div","gh-shot");
    const label="Атака "+(j+1)+" · "+(s.name??(s.crit?"крит":s.hit?"попадание":"промах"));
    const hit=s.pending?undefined:s.hit;
    if (s.info) attackRow(row,s.info,label,hit);
    else row.append(node("div","gh-part "+outcomeClass(hit),s.text??label));
    if (s.hit===false) row.append(node("div","gh-part","Урон · 0"));
    block.append(row);
    return row;
  });
  const total=node("div","gh-total");
  const update=()=>{
    const sum=parts.reduce((s,p)=>s+(p.value>0?amount(p.value,choices.get(p.type)):0),0);
    total.textContent="До сопротивлений · "+sum;
  };
  for (const list of groups.values()) {
    const {type,shot}=list[0];
    const container=rows?.[shot]??block;
    const title=types[type]??type;
    const detail=node("details","gh-detail"), summary=node("summary",""), value=node("strong","");
    summary.append(node("span","",rows?(shots[shot].pending?"При попадании":"Урон")+" · "+title:title),value);
    detail.append(summary);
    const lines=list.map(p=>node("div","gh-part"));
    detail.append(...lines);
    const bar=node("div","gh-bar");
    bar.append(node("small","","Урон ×"));
    const buttons=factors.map((f,j)=>{
      const btn=node("button","",labels[j]);
      btn.type="button";btn.title=title+" × "+labels[j];btn.disabled=locked;
      btn.onclick=ev=>{ev.preventDefault();ev.stopPropagation();select(f);};
      bar.append(btn);
      return btn;
    });
    function select(f) {
      choices.set(type,f);
      for (const refresh of refreshers.get(type)) refresh(f);
      update();
    }
    function refresh(f) {
      buttons.forEach((b,j)=>b.setAttribute("aria-pressed",String(factors[j]===f)));
      const base=list.reduce((s,p)=>s+Number(p.value),0);
      const adjusted=list.reduce((s,p,j)=>{
        const n=amount(p.value,f);
        lines[j].textContent=[p.label,p.dice,p.base!=null && p.base!==p.value?"Бросок "+p.base:"",p.value+" × "+f+" → "+n].filter(Boolean).join(" · ");
        return s+n;
      },0);
      value.textContent=f===1?String(base):base+" → "+adjusted;
    }
    if (!refreshers.has(type)) refreshers.set(type,[]);
    refreshers.get(type).push(refresh);
    container.append(detail);
    if (!locked) container.append(bar);
    refresh(1);
  }
  update();
  if (groups.size && !locked) block.append(total);
}
function result(root,panel,row,t,i,r,v,p) {
  target(row,t,v,r.save);
  if (!v || p.results.some(x=>x.waiting) || v.apply===false || ["word","pulse"].includes(p.id)) return;
  if (v.hits) return hitRows(root,panel,i,r,v,false);
  controls(root,panel,i,[{type:r.damage,value:v.amount??v.value,base:p.value??p.roll,dice:p.damageDice??p.dice,label:r.save?"После спасброска":"Урон"}]);
}
function hitRows(root,panel,i,r,v,locked) {
  volley(root,panel,i,v.hits.map(h=>({
    info:h.attack,text:h.text,hit:h.hit,crit:h.crit,
    parts:h.hit?[{type:r.damage,value:h.value,dice:h.dice},
      {type:"necrotic",value:h.bonus,label:"Сглаз",dice:h.hexDice}]:[]
  })),locked);
}
function blastRows(root,box,card,locked) {
  const slots=box.querySelectorAll(".gh-blast-series");
  if (!slots.length) return false;
  slots.forEach((slot,i)=>{
    const t=card.targets[i];
    if (!t?.blast?.hits) return;
    slot.replaceChildren();
    const shots=t.blast.hits.map((h,j)=>{
      const d=t.damage.find(d=>d.index===j+1);
      return {info:h.attack,hit:h.hit,crit:h.crit,parts:d?[
        {type:d.type,value:d.value,dice:d.dice},
        {type:"necrotic",value:d.hex,label:"Сглаз",dice:d.hexDice}
      ]:[]};
    });
    volley(root,slot,i,shots,locked);
  });
  return true;
}
function legacy(root,card,locked) {
  const box=root.querySelector(".message-content")??root;
  skin(box,card);
  if (!game.user.isGM || locked || box.querySelector(".gh-legacy")) return;
  if (blastRows(root,box,card,false)) return;
  const block=node("div","gh-legacy");
  block.append(node("div","gh-title","Цели"));
  for (const [i,t] of (card.targets??[]).entries()) {
    const row=node("div","",t.name);
    const check=[...box.querySelectorAll("[data-gmhub-target]")].find(el=>el.dataset.gmhubTarget===t.key);
    if (check) row.prepend(check);
    const hits=t.blast?.hits??(t.blast?[{hit:!!t.damage?.length}]:null);
    target(row,t,hits?{hits,pass:!hits.some(h=>h.hit)}:null,false);
    block.append(row);
    controls(root,block,i,(t.damage??[]).flatMap((d,j)=>[
      {...d,label:(t.blast?"Луч ":"Часть ")+(d.index??j+1)},
      {type:"necrotic",value:d.hex,label:"Сглаз "+(d.index??j+1),dice:d.hexDice}
    ]));
  }
  const btn=box.querySelector("[data-gmhub-apply]");
  if (btn) btn.before(block);else box.append(block);
}

// Ожидание принадлежит только вкладке заклинателя. В чат не передаётся функция.
const pending=new Map();
function attack(title,lines) {
  const id=foundry.utils.randomID(),user=game.user.id;
  const esc=s=>foundry.utils.escapeHTML(String(s));
  return new Promise((resolve,reject)=>{
    const entry={user,finish:async(ok,label)=>{
      if (!pending.delete(id)) return;
      clearTimeout(entry.timer);
      resolve(ok?entry.msg:false);
      try {await entry.msg?.setFlag(scope,"attackStatus",label);} catch(e){console.warn("gm-hub/attack",e);}
    }};
    pending.set(id,entry);
    entry.timer=setTimeout(()=>entry.finish(false,"Время вышло"),180000);
    Promise.resolve().then(()=>ChatMessage.create({
      whisper:[user],content:"<h3>"+esc(title)+"</h3>"+lines.map(s=>"<div>"+esc(s)+"</div>").join(""),
      flags:{[scope]:{attackPrompt:id}}
    })).then(msg=>{
      entry.msg=msg;
      if (!msg) entry.finish(false,"Отменено");
    }).catch(err=>{clearTimeout(entry.timer);pending.delete(id);reject(err);});
  });
}
Hooks.on("deleteChatMessage",msg=>{
  const entry=pending.get(msg.getFlag(scope,"attackPrompt"));
  if (entry?.msg?.id===msg.id) {entry.msg=null;entry.finish(false);}
});
Hooks.on("renderChatMessageHTML",(msg,html)=>{
  const f=msg.flags?.[scope];
  if (msg.flags?.polymorph) skin((html[0]??html).querySelector(".message-content")??(html[0]??html));
  if (!f || !(f.notice || f.attackPrompt || f.saveRequest || f.saveReply || f.spellCard || f.combatSpell || f.card)) return;
  const root=html[0]??html,box=root.querySelector(".message-content")??root;
  // У мастера уже есть полный расчёт. Для игроков публикуется только безопасное представление.
  if ((f.attackPrompt && msg.author?.id!==game.user.id) ||
      (f.publicFor!=null && game.user.isGM && game.messages.get(f.publicFor)) ||
      (!game.user.isGM && (f.spellCard || f.combatSpell) && msg.whisper?.length)) {
    root.hidden=true;
    root.style?.setProperty("display","none","important");
    return;
  }
  skin(box,f.combatSpell??f.spellCard??f.card);
  if (f.saveReply) {
    const parent=game.messages.get(f.saveReply);
    const q=parent?.getFlag(scope,"saveRequest");
    const total=msg.rolls?.[0]?.total;
    if (q && Number.isFinite(total)) {
      const pass=total>=q.dc;
      const row=node("div","gh-target "+outcomeClass(pass));
      row.append(...box.childNodes,node("strong","gh-mark",pass?"✓ Успех":"× Провал"));
      box.append(row);
    }
  }
  if (f.card?.targets && (game.user.isGM || f.card.showAttacks)) {
    if (!game.user.isGM || f.card.applied || f.startedApply) blastRows(root,box,f.card,true);
    const beams=f.card.targets.flatMap(t=>t.blast?.hits??[]);
    box.querySelectorAll(".gh-blast-roll").forEach((el,i)=>{
      const h=beams[i];
      if (!h?.attack) return;
      el.replaceChildren();
      attackRow(el,h.attack,"Атака "+(i+1)+" · "+(h.crit?"крит":h.hit?"попадание":"промах"),h.hit);
    });
  }
  if (!f.attackPrompt || msg.author?.id!==game.user.id) return;
  if (Array.isArray(f.attackResults)) {
    volley(root,box,0,f.attackResults,true);
    return;
  }
  const entry=pending.get(f.attackPrompt);
  if (f.attackStatus || !entry) {box.append(node("div","gh-total",f.attackStatus??"Запустите предмет заново"));return;}
  for (const ok of [true,false]) {
    const btn=node("button","",ok?"Бросить атаку":"Отменить");
    btn.type="button";
    btn.onclick=ev=>{
      ev.preventDefault();ev.stopPropagation();
      if (entry.user===game.user.id && entry.msg?.id===msg.id) entry.finish(ok,ok?"Атака запрошена":"Отменено");
    };
    box.append(btn);
  }
});
GMHub.register({name:"cardUI",local:{publishRolls,attack,breakdown,reportAttack,attackRow,volley,hitRows,details,result,target,legacy,pick,amount,snapshot,skin,controls}});
