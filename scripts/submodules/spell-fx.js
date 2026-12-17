import GMHub from "../core.js";
const kit=()=>GMHub.lib("kit");
const warn=e=>console.warn("gm-hub/spell-fx |",e);
// Параметры из чата — только данные. Имена методов, пути, скрипты и UUID не принимаются.
export function loopName(t,anchor) { return "hub-spell-"+anchor.id+"-"+t.id; }
export function animate(p,src,t,result,anchor) {
  if (!globalThis.Sequence || !t.object || !Array.isArray(p.fx)) return;
  const clamp=(n,min,max,base)=>Number.isFinite(n)?Math.min(max,Math.max(min,n)):base;
  const target=t.object, caster=src.object, w=t.width||1;
  const loop=anchor && loopName(t,anchor);
  for (const layer of p.fx.slice(0,14)) {
    try {
      if (!layer || (layer.failOnly && result.pass)) continue;
      if (layer.loop && (!loop || !["protect","hold","hex","transfer","fire","aura"].includes(p.id))) continue;
      if (layer.beam && (!caster || src===t)) continue;
      const files=Array.isArray(layer.files)?layer.files.slice(0,6):[];
      const file=kit().pickFile(files.filter(k=>typeof k==="string" &&
        /^(jb2a|blfx|eskie-free|animated-spell-effects-cartoon)\.[a-z0-9_ .-]{1,110}$/i.test(k) && !k.includes("..") && !/\.sound(?:\.|$)/i.test(k)));
      if (!file && !layer.glow) continue;
      const s=new Sequence();
      const f=s.effect();
      if (layer.glow) {
        f.from(target).attachTo(target).filter("Glow",{color:clamp(layer.glow,0,0xffffff,0xd3eb6a),distance:20})
          .filter("ColorMatrix",{brightness:1.5}).tint(clamp(layer.glow,0,0xffffff,0xd3eb6a));
      } else {
        f.file(file);
        const offset={x:clamp(layer.x,-2,2,0)*w,y:clamp(layer.y,-2,2,0)*w};
        if (layer.beam) f.atLocation(caster).stretchTo(target);
        else if (layer.loop || layer.follow) f.attachTo(target,{bindAlpha:false,bindRotation:false,bindVisibility:true,
          local:false,offset:{x:offset.x*canvas.grid.size,y:offset.y*canvas.grid.size}});
        else f.atLocation(target,{offset,gridUnits:true});
      }
      if (!layer.beam) {
        if (layer.absolute) f.scale(clamp(layer.absolute,0.05,2,0.25)*w);
        else if (layer.radius && p.id==="aura") f.size(60/(canvas.scene.grid.distance||5),{gridUnits:true});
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
        f.animateProperty("sprite","position.y",{from:0,to:0.6*w,duration:3000,gridUnits:true,delay:800});
        for (const axis of ["x","y"]) f.animateProperty("sprite","scale."+axis,{from:0,to:0.15,duration:3000,delay:800});
      }
      if (layer.loop) f.persist().name(loop);
      else f.duration(clamp(layer.ms,250,6500,1600));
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
