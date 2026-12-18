// Локальная отметка ГМа. Состояние берём с цели, таймеров на отдельных акторов нет.
const PERIOD = 8000;
const meta = e => e?.flags?.["gm-hub"]?.spell;
const clock = {
  files:["blfx.spell.cast.slow1.clock1.color1","jb2a.particles.swirl.purple.01.01"],
  follow:true, scale:1.55, ms:2100, opacity:0.85, fadeIn:200, fadeOut:550
};

function affected(token) {
  return token.actor?.effects?.find(effect=>{
    const m=meta(effect);
    if (m?.id!=="slow" || m.target!==token.document.uuid || effect.disabled || effect.active===false || !m.link)
      return false;
    const anchor=foundry.utils.fromUuidSync(m.link);
    const a=meta(anchor);
    return a?.anchor==="slow" && !anchor.disabled && anchor.active!==false &&
      !(a.seconds && game.time.worldTime>=a.started+a.seconds);
  });
}

function clockBadge(img) {
  const g=new PIXI.Graphics();
  g.eventMode="none";
  g.zIndex=10000;
  const modern=!!(g.circle && g.fill && g.stroke);
  function disk(r,color) {
    if (modern) g.circle(0,0,r).fill(color);
    else g.beginFill(color).drawCircle(0,0,r).endFill();
  }
  function line(x,y,u,v,width,color) {
    if (modern) g.moveTo(x,y).lineTo(u,v).stroke({width,color,cap:"round"});
    else g.lineStyle(width,color).moveTo(x,y).lineTo(u,v);
  }
  disk(18,0x211432);
  disk(16,0xf4deff);
  disk(14,0x6734ac);
  for (const [x,y] of [[1,0],[0,1],[-1,0],[0,-1]]) line(x*11,y*11,x*13,y*13,2,0xdac0ff);
  line(0,0,0,-9,3,0xffffff);
  line(0,0,7,4,3,0xffdb76);
  if (!modern) g.lineStyle(0);
  disk(2.5,0xffdb76);
  canvas.stage.addChild(g);
  if (img && img!=="modules/gm-hub/icons/slow.svg") {
    // Пока загружается изображение, виден резервный циферблат.
    Promise.resolve().then(()=>foundry.canvas.loadTexture(img)).then(texture=>{
      if (!texture || g.destroyed) return;
      const icon=new PIXI.Sprite(texture);
      icon.anchor.set(0.5);
      icon.width=icon.height=32;
      g.addChild(icon);
      g.clear();
      if (modern) g.rect(-17,-17,34,34).fill(0x211432).stroke({color:0xf4deff,width:2});
      else g.lineStyle(2,0xf4deff).beginFill(0x211432).drawRect(-17,-17,34,34).endFill();
    }).catch(error=>console.warn("gm-hub/slow | значок предмета",error));
  }
  return g;
}

export function installSlowVisuals(animate) {
  if (!game.user.isGM) return;
  const marks=new Map();
  let interval;
  function position(token) {
    const badge=marks.get(token)?.badge;
    if (!badge || badge.destroyed) return;
    badge.visible=token.visible && token.isVisible;
    badge.position.set(token.center.x+token.w*0.37,token.center.y-token.h*0.37);
    badge.scale.set(Math.min(token.w,token.h,canvas.grid.size)/100);
  }
  function remove(token) {
    const badge=marks.get(token)?.badge;
    if (badge && !badge.destroyed) badge.destroy({children:true});
    marks.delete(token);
  }
  function sync() {
    if (!canvas.ready) return;
    const now=performance.now(), live=new Set();
    for (const token of canvas.tokens.placeables) {
      const effect=affected(token);
      if (!effect) continue;
      live.add(token);
      if (marks.get(token)?.id!==effect.id) {
        remove(token);
        marks.set(token,{id:effect.id,badge:clockBadge(effect.img),next:now+PERIOD});
      }
      position(token);
      const mark=marks.get(token);
      if (now<mark.next || game.paused || game.users.activeGM?.id!==game.user.id) continue;
      mark.next=now+PERIOD;
      // Один сетевой показ для всех зрителей сцены. Привязка следует за токеном.
      const scale=meta(effect).repeatScale ?? clock.scale; // Для уже наложенных эффектов оставляем прежний размер.
      animate({id:"slow",fx:[{...clock,scale}]},token.document,token.document,{},null);
    }
    for (const token of marks.keys()) if (!live.has(token)) remove(token);
  }
  function refresh() {
    try { sync(); } catch(error) { console.warn("gm-hub/slow | часы",error); }
  }
  function stop() {
    clearInterval(interval);
    for (const token of marks.keys()) remove(token);
  }
  function start() {
    stop();
    refresh();
    interval=setInterval(refresh,1000);
  }
  Hooks.on("canvasTearDown",stop);
  Hooks.on("canvasReady",start);
  Hooks.on("refreshToken",position);
  Hooks.on("destroyToken",remove);
  for (const event of ["createActiveEffect","updateActiveEffect","deleteActiveEffect"])
    Hooks.on(event,e=>{if (meta(e)?.id==="slow" || meta(e)?.anchor==="slow") refresh();});
  if (canvas.ready) start();
}
