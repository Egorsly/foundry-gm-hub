// Шёпот игроку содержит только его собственный спас. Изменять итог может активный ГМ.
export function createSaveRequests({scope,gm,esc,resolve,warn,complete,publish}) {
  const labels={normal:"Обычно",adv:"С преимуществом",dis:"С помехой"};
  const abilityNames={str:"Сила",dex:"Ловкость",con:"Телосложение",int:"Интеллект",wis:"Мудрость",cha:"Харизма"};
  const request=m=>m?.getFlag(scope,"saveRequest");
  const reply=m=>m?.getFlag(scope,"saveReply");
  const closed=m=>m?.getFlag(scope,"saveClosed");
  const queue=new Map(), rolling=new Set();
  function owner(actor) {
    const users=game.users.filter(u=>u.active && !u.isGM && actor.testUserPermission(u,"OWNER"));
    return users.find(u=>u.character?.id && u.character.id===actor.id) ??
      (actor.type==="character" ? users[0]??null : null);
  }
  async function roll(actor,ability,dc,mode) {
    const result=await actor.rollSavingThrow({ability,target:dc,advantage:mode==="adv",disadvantage:mode==="dis"},
      {configure:false},{create:false});
    const die=Array.isArray(result)?result[0]:result;
    return Number.isFinite(die?.total)?die:null;
  }
  async function ask(parent,q,title,name) {
    if (!gm() || !parent.author?.isGM) return;
    const label=abilityNames[q.ability]??q.ability;
    const msg=await ChatMessage.create({
      whisper:[...game.users.filter(u=>u.isGM).map(u=>u.id),q.user],
      content:"<b>"+esc(name)+" · "+esc(title)+"</b><br>Спасбросок · "+esc(label)+" · СЛ "+esc(q.dc)+
        "<br>"+esc(labels[q.mode])+" · "+esc(game.users.get(q.user)?.name),
      flags:{[scope]:{saveRequest:{...q,parent:parent.id},inlineSave:true}}
    });
    if (msg) {
      await parent.setFlag(scope,"saveRevision",msg.id);
      await refreshOwner(msg);
    }
    return msg;
  }
  // Никаких UUID целей или владельцев в общей карточке.
  function publicCard(id) {
    return game.messages.find(m=>m.author?.isGM && m.flags?.[scope]?.publicFor===id);
  }
  function questions(id,user) {
    return game.messages.filter(m=>m.author?.isGM && m.flags?.[scope]?.inlineSave &&
      request(m)?.parent===id && (!user || request(m).user===user));
  }
  async function refreshOwner(msg) {
    const q=request(msg);
    if (!msg.flags?.[scope]?.inlineSave) return;
    const host=publicCard(q.parent)??questions(q.parent,q.user)[0];
    if (host && host.id!==msg.id) await host.setFlag(scope,"saveRevision",Date.now());
  }
  function answerFor(msg,q) {
    return game.messages.find(m=>m.author?.id===q.user && reply(m)===msg.id && validRoll(m,q));
  }
  function validRoll(m,q) {
    const r=m.rolls?.[0];
    if (m.rolls?.length!==1 || !Number.isFinite(r?.total) || !r.dice?.some(d=>d.faces===20)) return false;
    return !r.options?.ability || r.options.ability===q.ability;
  }
  // Два игрока могут ответить одновременно. Перечитываем родительскую карточку после каждого обновления.
  function receive(msg,asGM=false) {
    const q=request(msg);
    if (!gm() || !msg?.author?.isGM || !q || closed(msg)) return;
    const previous=queue.get(q.parent)??Promise.resolve();
    const task=previous.then(async()=>{
      if (!gm() || closed(msg)) return;
      const parent=game.messages.get(q.parent);
      if (!parent?.author?.isGM || parent.getFlag(scope,"spellState")) {
        await msg.setFlag(scope,"saveClosed","Запрос закрыт"); return;
      }
      const token=await resolve(q.token);
      if (!token?.actor || token.actor.uuid!==q.actor) throw Error("Цель спаса изменилась.");
      const answer=answerFor(msg,q);
      if (answer && !token.actor.testUserPermission(answer.author,"OWNER"))
        throw Error("У игрока больше нет прав на цель спаса.");
      const die=answer?.rolls[0]??(asGM?await roll(token.actor,q.ability,q.dc,q.mode):null);
      if (!die || !gm() || closed(msg) || parent.getFlag(scope,"spellState")) return;
      const ok=await complete(parent,q,die,answer?.author?.name??game.user.name);
      if (ok) {
        await msg.setFlag(scope,"saveClosed","Результат · "+die.total);
        if (!answer && asGM) {
          const existing=publicCard(parent.id);
          await publish?.("Спасбросок за игрока",[{token,die,ability:q.ability,dc:q.dc,protectArea:q.protectArea}],parent);
          if (!existing && publicCard(parent.id)) {
            for (const child of questions(parent.id)) await child.setFlag(scope,"saveRevision",Date.now());
          }
        }
        await refreshOwner(msg);
      }
    }).catch(warn).finally(()=>{if (queue.get(q.parent)===task) queue.delete(q.parent);});
    queue.set(q.parent,task);
    return task;
  }
  Hooks.on("createChatMessage",m=>{
    if (gm() && reply(m)) {
      const msg=game.messages.get(reply(m));
      if (msg && request(msg)?.user===m.author?.id) receive(msg);
    }
  });
  Hooks.on("renderChatMessageHTML",(msg,html)=>{
    const root=html[0]??html, box=root.querySelector(".message-content")??root;
    const hide=()=>{root.hidden=true;root.style?.setProperty("display","none","important");};
    const f=msg.flags?.[scope], q=request(msg);
    if (f?.saveReply && game.messages.get(f.saveReply)?.flags?.[scope]?.inlineSave) return hide();
    if (!msg.author?.isGM) return;
    if (q && !f?.inlineSave) {
      if (gm() || q.user===game.user.id) control(msg,box);
      return;
    }
    if (q) {
      if (game.user.isGM && game.messages.get(q.parent)) return hide();
      if (q.user!==game.user.id) return;
      const list=questions(q.parent,q.user);
      if (publicCard(q.parent) || list[0]?.id!==msg.id) return hide();
      for (const child of list) control(child,box,child!==msg);
    } else if (gm() && f?.saveRevision && f.publicFor==null && !f.spellState) {
      const results=(f.spellCard??f.combatSpell)?.results;
      for (const child of questions(msg.id)) {
        const save=request(child);
        if (!closed(child) && (results?.[save.index]?.waiting || (save.kind==="area" && !msg.flags.world?.areaSave?.done)))
          control(child,box,true);
      }
    } else if (!game.user.isGM && f?.publicFor!=null) {
      for (const child of questions(f.publicFor,game.user.id)) control(child,box,true);
    }
  });
  function control(msg,box,caption=false) {
    const q=request(msg);
    if (caption) {
      const row=document.createElement("div");
      row.textContent=(foundry.utils.fromUuidSync(q.token)?.name??"Цель")+" · "+abilityNames[q.ability]+
        " · СЛ "+q.dc+" · "+labels[q.mode];
      box.append(row);
    }
    if (closed(msg)) { box.append(String(closed(msg))); return; }
    const b=document.createElement("button");
    b.type="button";
    const answered=!!answerFor(msg,q);
    b.textContent=gm()?(answered?"Принять ответ":"Бросить за игрока"):answered?"Ответ отправлен":"Бросить спасбросок";
    b.disabled=!gm() && answered;
    b.onclick=async ev=>{
      ev.preventDefault(); ev.stopPropagation();
      if (rolling.has(msg.id) || closed(msg)) return;
      rolling.add(msg.id); b.disabled=true;
      try {
        if (gm()) return await receive(msg,true);
        if (q.user!==game.user.id || answerFor(msg,q)) return;
        const t=await resolve(q.token);
        if (!t?.actor || t.actor.uuid!==q.actor || !t.actor.testUserPermission(game.user,"OWNER"))
          throw Error("Нет доступа к персонажу для спасброска.");
        const die=await roll(t.actor,q.ability,q.dc,q.mode);
        if (!die || closed(msg)) return;
        await ChatMessage.create({whisper:[...game.users.filter(u=>u.isGM).map(u=>u.id),game.user.id],
          content:"<b>"+esc(t.name)+" · "+esc(abilityNames[q.ability]??q.ability)+"</b> · "+
            esc(labels[q.mode])+" · "+esc(die.total)+" против СЛ "+esc(q.dc),
          rolls:[die],flags:{[scope]:{saveReply:msg.id}}});
        b.textContent="Ответ отправлен";
      } catch(e) { warn(e); }
      finally { rolling.delete(msg.id); b.disabled=!!closed(msg) || (!gm() && !!answerFor(msg,q)); }
    };
    box.append(b);
  }
  function recover() {
    if (!gm()) return;
    for (const msg of game.messages) {
      const q=request(msg);
      if (q && !closed(msg) && msg.author?.isGM && answerFor(msg,q)) receive(msg);
    }
  }
  async function cancel(parent) {
    for (const msg of game.messages) if (request(msg)?.parent===parent.id && !closed(msg) && msg.author?.isGM)
      { await msg.setFlag(scope,"saveClosed","Отклонено ГМом"); await refreshOwner(msg); }
  }
  return {owner,roll,ask,labels,recover,cancel};
}
