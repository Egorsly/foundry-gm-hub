// Многослойная анимация области. В сокет уходят только параметры показа.
// Каждый клиент сам проверяет видимость непосредственно перед отрисовкой.
export function createAreaBurst({hub,kit,inside}) {
  const channel="combatSpells.areaBurst";
  const inMotion=new WeakSet();
  const number=(x,min,max,fallback)=>Number.isFinite(x)?Math.max(min,Math.min(max,x)):fallback;
  const time=(x,fallback=0)=>number(x,0,5000,fallback);
  const size=x=>number(x,0.05,30,1);
  const ease=x=>["easeOutCubic","easeOutCirc","easeOutQuint","easeOutBack"].includes(x)?x:"linear";
  const file=key=>typeof key==="string" && /^(jb2a|blfx)\.[a-z0-9_.-]+$/i.test(key) && kit().has(key);
  const log=e=>console.warn("gm-hub/areaBurst |",e);
  const visible=t=>t?.isVisible && !t.document.hidden && !t.destroyed && t.document.actor;
  function layer(seq,s,at,scale) {
    if (!file(s?.file)) return;
    let v=seq.effect().file(s.file).atLocation(at);
    if (s.delay) v.delay(time(s.delay));
    if (s.below) v.belowTokens();
    if (s.random) v.randomRotation();
    if (s.z!=null) v.zIndex(number(s.z,-10,10,0));
    if (s.ms) v.duration(time(s.ms));
    if (s.rotate) v.rotateIn(number(s.rotate,-360,360,0),time(s.grow),{ease:ease(s.ease)});
    if (s.grow) v.scaleIn(0,time(s.grow),{ease:ease(s.ease)});
    if (s.fade) v.fadeOut(time(s.fade));
    if (s.brightness!=null || s.hue!=null) v.filter("ColorMatrix",{
      hue:number(s.hue,-360,360,0),brightness:number(s.brightness,-1,2,1)});
    v.size(size(s.units??s.scale*scale),{gridUnits:true});
    if (s.rise) v.animateProperty("spriteContainer","position.y",{
      from:0,to:-number(s.rise,0,5,0),gridUnits:true,duration:time(s.ms)});
    if (s.shrink) for (const axis of ["width","height"]) v.animateProperty("sprite",axis,{
      from:size(s.shrink.from),to:0,gridUnits:true,duration:time(s.shrink.ms),
      delay:time(s.shrink.delay),ease:ease(s.ease)});
    if (s.wait) v.waitUntilFinished();
  }

  // Двигаем только локальную графику. При движении самого токена не затираем новую позицию.
  function recoil(t,dx,dy,r) {
    const mesh=t.mesh, pos=mesh?.position;
    if (!pos || mesh.destroyed || inMotion.has(mesh)) return;
    const x=pos.x,y=pos.y,scene=canvas.scene;
    const out=time(r.out,500),back=time(r.back,600),start=performance.now();
    let lastX=x,lastY=y,frame,closed=false;
    const unchanged=()=>!mesh.destroyed && pos.x===lastX && pos.y===lastY;
    function finish() {
      if (closed) return;
      closed=true;
      clearTimeout(limit);
      cancelAnimationFrame(frame);
      inMotion.delete(mesh);
      if (unchanged()) pos.set(x,y);
    }
    function step(now) {
      try {
        const ms=Math.max(0,now-start);
        if (ms>=out+back || !unchanged() || scene!==canvas.scene || !visible(t) || t.mesh!==mesh) return finish();
        const u=(ms<out?ms/out:(ms-out)/back)-1;
        const f=1+2.70158*u*u*u+1.70158*u*u;
        const offset=ms<out?f:1-f;
        pos.set(x+dx*offset,y+dy*offset);
        lastX=pos.x;lastY=pos.y;
        frame=requestAnimationFrame(step);
      } catch(e) {finish();log(e);}
    }
    inMotion.add(mesh);
    const limit=setTimeout(finish,out+back+150);
    frame=requestAnimationFrame(step);
  }

  function impact(t,point,r) {
    const at={x:t.center.x,y:t.center.y},dist=canvas.grid.size*number(r.distance,0,1,0);
    const dx=Math.sign(at.x-point.x)*dist,dy=Math.sign(at.y-point.y)*dist;
    const to={x:at.x+dx,y:at.y+dy};
    const seq=new Sequence({softFail:true});
    const asset=r.files?.slice(0,4).find(file);
    if (asset) seq.effect().file(asset).atLocation(at)
      .size(size(t.document.width*r.scale),{gridUnits:true})
      .moveTowards(to,{rotate:true,ease:ease(r.ease)})
      .filter("ColorMatrix",{hue:number(r.hue,-360,360,0),brightness:number(r.brightness,-1,2,1)})
      .duration(time(r.out)).opacity(number(r.opacity,0,1,1));
    if (r.echo) seq.effect().copySprite(t).atLocation(t).scaleToObject(1)
      .moveTowards(to,{rotate:false,ease:ease(r.ease)}).duration(time(r.out))
      .loopProperty("sprite","position.x",{from:-number(r.shake,0,1,0),to:number(r.shake,0,1,0),
        duration:time(r.period),pingPong:true,gridUnits:true}).opacity(number(r.echo,0,1,0));
    seq.play({local:true}).catch(log);
    recoil(t,dx,dy,r);
  }

  async function play(data) {
    const {sceneId,point,scale,radius,sourceId,skip,burst}=data;
    if (!globalThis.Sequence || !canvas.ready || canvas.scene.id!==sceneId ||
        !Number.isFinite(point?.x) || !Number.isFinite(point?.y) || !Array.isArray(burst?.layers)) return;
    const seq=new Sequence({softFail:true});
    const eligible=t=>visible(t) && t.id!==sourceId && !skip.includes(t.id) &&
      inside(t.document,point,{radius:number(radius,0,100,0)});
    const targets=burst.impact?canvas.tokens.placeables.filter(eligible):[];
    for (const s of burst.layers.slice(0,12)) {
      if (s.pause) seq.wait(time(s.pause));
      layer(seq,s,point,size(scale));
    }
    if (burst.impact) seq.thenDo(()=>{
      if (!canvas.ready || canvas.scene.id!==sceneId) return;
      for (const t of targets) {
        if (!eligible(t)) continue;
        try {impact(t,point,burst.impact);} catch(e) {log(e);}
      }
    });
    await seq.play({local:true});
  }
  function register() {
    hub.getSocket?.()?.register(channel,function(data){
      const sender=this?.socketdata?.userId;
      if (sender && sender!==game.users.activeGM?.id) return;
      return play(data).catch(log);
    });
  }
  function broadcast(src,targets,checks,p) {
    const r=p.rules.combat;
    const data={sceneId:src.parent.id,point:{x:p.point.x,y:p.point.y},scale:src.width,radius:r.radius,
      sourceId:src.id,skip:targets.filter((t,i)=>checks[i]===false && !t.hidden).map(t=>t.id),burst:r.burst};
    play(data).catch(log);
    const socket=hub.getSocket?.();
    if (socket) {
      try {Promise.resolve(socket.executeForOthers(channel,data)).catch(log);} catch(e) {log(e);}
    }
  }
  return {broadcast,register};
}
