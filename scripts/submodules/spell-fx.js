import GMHub from "../core.js";
const kit=()=>GMHub.lib("kit");
const warn=e=>console.warn("gm-hub/spell-fx |",e);
// Параметры из чата — только данные. Имена методов, пути, скрипты и UUID не принимаются.
export function loopName(t,anchor) { return "hub-spell-"+anchor.id+"-"+t.id; }
// Для постоянного поля используем размер в пикселях сцены, как в areas.
async function auraField(target,files,loop,anchor,layer,clamp) {
  const diameter=2*clamp(layer.radius,1,1000,1)*canvas.grid.size/(canvas.scene.grid.distance||5);
  for (const file of files) {
    if (!kit().pickFile([file])) continue;
    try {
      const sequence=new Sequence();
      sequence.effect().file(file).size(diameter)
        .attachTo(target,{bindAlpha:false,bindRotation:false,bindVisibility:true})
        .belowTokens().opacity(clamp(layer.opacity,0.35,1,0.65))
        .fadeIn(clamp(layer.fadeIn,0,2000,750)).fadeOut(clamp(layer.fadeOut,0,2000,400))
        .persist().name(loop);
      await sequence.play();
    } catch (error) {
      console.warn("gm-hub/spell-fx | aura · ошибка поля",file,error);
      continue;
    }
    const current=await foundry.utils.fromUuid(anchor.uuid);
    if (!current || current.disabled) await Sequencer.EffectManager.endEffects({name:loop});
    else console.info("gm-hub/spell-fx | aura · поле",file,diameter,loop);
    return;
  }
  console.warn("gm-hub/spell-fx | aura · нет доступного поля",files);
  globalThis.ui?.notifications?.warn("Аура действует, но поле не запустилось. Проверьте BLFX и JB2A.");
}
export function animate(p,src,t,result,anchor) {
  const aura=p.id==="aura" || p.id==="pulse";
  const square=p.id==="slow" && p.slowCenter;
  const area=p.fx?.[0]?.area;
  if (!globalThis.Sequence || (!square && !area && !t.object) || !Array.isArray(p.fx)) {
    if (aura) console.warn("gm-hub/spell-fx | aura · нет анимации",{
      sequence:!!globalThis.Sequence,token:!!t.object,layers:p.fx?.length});
    return;
  }
  const clamp=(n,min,max,base)=>Number.isFinite(n)?Math.min(max,Math.max(min,n)):base;
  const target=t.object, caster=src.object, w=t.width||1;
  const loop=anchor && loopName(t,anchor);
  for (const layer of p.fx.slice(0,(square || area)?1:14)) {
    try {
      if (!layer || (layer.failOnly && result.pass)) continue;
      if (layer.loop && (!loop || !["protect","hold","hex","transfer","fire","aura"].includes(p.id))) continue;
      if (layer.beam && (!caster || src===t)) continue;
      const files=Array.isArray(layer.files)?layer.files.slice(0,6):[];
      const candidates=files.filter(k=>typeof k==="string" &&
        /^(jb2a|blfx|eskie-free|animated-spell-effects-cartoon)\.[a-z0-9_ .-]{1,110}$/i.test(k) && !k.includes("..") && !/\.sound(?:\.|$)/i.test(k));
      if (p.id==="aura" && layer.loop && layer.radius) {
        auraField(target,candidates,loop,anchor,layer,clamp).catch(warn);
        continue;
      }
      const file=kit().pickFile(candidates);
      if (!file && !layer.glow) {
        if (aura) console.warn("gm-hub/spell-fx | aura · пропущен слой",p.id,candidates);
        continue;
      }
      const s=new Sequence();
      const f=s.effect();
      if (square) {
        if (!file) continue;
        const diameter=p.rules.slow.side*canvas.grid.size/(canvas.scene.grid.distance||5);
        f.file(file).atLocation({x:square.x,y:square.y}).size(diameter*clamp(layer.scale,0.1,4,1));
      } else if (area) {
        const {x,y,endX,endY,width}=area;
        if (!file || layer.loop || ![x,y,endX,endY,width].every(Number.isFinite)) continue;
        const length=Math.hypot(endX-x,endY-y);
        const limit=canvas.grid.size*100;
        if (length<=0 || length>limit || width<=0 || width>limit) continue;
        f.file(file).atLocation({x,y}).anchor({x:0,y:0.5})
          .rotateTowards({x:endX,y:endY}).size({width:length,height:width});
      } else if (layer.glow) {
        f.from(target).attachTo(target,{bindVisibility:true}).filter("Glow",{color:clamp(layer.glow,0,0xffffff,0xffffff),distance:clamp(layer.glowDistance,1,100,1)})
          .filter("ColorMatrix",{brightness:clamp(layer.brightness,0,5,1)}).tint(clamp(layer.glow,0,0xffffff,0xffffff));
      } else {
        f.file(file);
        const offset={x:clamp(layer.x,-2,2,0)*w,y:clamp(layer.y,-2,2,0)*w};
        if (layer.beam) f.atLocation(caster).stretchTo(target);
        else if (layer.loop || layer.follow) f.attachTo(target,{bindAlpha:false,bindRotation:false,bindVisibility:true,
          local:false,offset:{x:offset.x*canvas.grid.size,y:offset.y*canvas.grid.size}});
        else f.atLocation(target,{offset,gridUnits:true});
      }
      if (!square && !area && !layer.beam) {
        if (layer.absolute) f.scale(clamp(layer.absolute,0.05,2,0.25)*w);
        else f.scaleToObject(clamp(layer.scale,0.1,4,1.5));
      }
      f.fadeIn(clamp(layer.fadeIn,0,2000,100)).fadeOut(clamp(layer.fadeOut,0,2000,400))
        .opacity(clamp(layer.opacity,0.05,1,1)).delay(clamp(layer.delay,0,4000,0));
      if (layer.rate) f.playbackRate(clamp(layer.rate,0.3,3,1));
      if (layer.rotate) f.rotate(clamp(layer.rotate,-360,360,0));
      if (layer.mirror) f.randomizeMirrorX();
      if (layer.below) f.belowTokens();
      if (layer.pop) f.scaleIn(0,clamp(layer.pop,100,1500,600),{ease:"easeOutBack"});
      if (layer.hue) f.filter("ColorMatrix",{hue:clamp(layer.hue,-360,360,0)});
      if (layer.drift) {
        const d=layer.drift, duration=clamp(d.ms,100,6500,1000), delay=clamp(d.delay,0,4000,0);
        f.animateProperty("sprite","position.y",{from:0,to:clamp(d.y,-4,4,0)*w,duration,gridUnits:true,delay});
        for (const axis of ["x","y"]) f.animateProperty("sprite","scale."+axis,{from:0,to:clamp(d.scale,0,4,1),duration,delay});
      }
      if (layer.loop) f.persist().name(loop);
      else if (!layer.fullClip) f.duration(clamp(layer.ms,250,6500,1600));
      Promise.resolve(s.play()).then(async()=>{
        if (!layer.loop) return;
        // Если концентрация снята или Сглаз перенесён во время вступления.
        const current=await foundry.utils.fromUuid(anchor.uuid);
        if (!current || (p.id!=="aura" && !t.actor?.effects.some(e=>e.flags?.["gm-hub"]?.spell?.link===anchor.uuid)))
          await Sequencer.EffectManager.endEffects({name:loop});
      }).catch(warn);
    } catch (e) { console.warn("gm-hub/spellCards | слой анимации",e); }
  }
}
