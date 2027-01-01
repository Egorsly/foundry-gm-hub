import GMHub from "../core.js";

// Клиенты воспроизводят один и тот же полёт по данным перемещения ГМа.
function checkSand(SAND) {
  const limits={
    cycles:[0,50,0.5],minCycles:[0,50,0.5],maxCycles:[0,50,0.5],
    amplitude:[0,5],wavelengthLimit:[0,5],direction:[-1,1,1],
    amplitudeRandom:[0,1],warp:[0,0.95],durationMs:[100,30000],flightSpeed:[0.05,20],
    easing:[0,1],streamWidth:[0.01,5],density:[1,512,1],maxGrains:[1,200000,1]
  };
  for (const [key,[min,max,step]] of Object.entries(limits)) {
    const n=SAND[key];
    if (n===null && (key==="cycles" || key==="wavelengthLimit")) continue;
    if (!Number.isFinite(n) || n<min || n>max || (step && !Number.isInteger(n/step))) return key;
  }
  if (SAND.cycles===null && SAND.minCycles>SAND.maxCycles) return "minCycles / maxCycles";
}

function checkAsh(v) {
  if (!v || typeof v.hide!=="boolean" || typeof v.npcAtZero!=="boolean") return "mode";
  for (const [k,min,max] of [["durationMs",500,10000],["windX",-8,8],["windY",-8,8],
    ["spread",0,2],["density",10,256],["maxGrains",100,80000],["emberChance",0,1],
    ["impactOverlapMs",0,1500],["burnMs",100,4000],["scale",0.1,6]]) {
    if (!Number.isFinite(v[k]) || v[k]<min || v[k]>max) return k;
  }
}
function animate(src,from,to,SAND,seed,ash=null) {
  function random() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  }
  showSand(src,from,to);

  function grainTime(elapsed) {
    if (SAND.flightSpeed===1 || elapsed<=0.18) return elapsed;
    const flying=0.64/SAND.flightSpeed;
    return elapsed<0.18+flying ? 0.18+(elapsed-0.18)*SAND.flightSpeed : elapsed-flying+0.64;
  }

  // Параметры выбираются один раз на весь поток. Фаза монотонна, нули точно в обеих клетках.
  function wavePath(size,length) {
    const choices=2*(SAND.maxCycles-SAND.minCycles)+1;
    const cycles=SAND.cycles??(SAND.minCycles+Math.floor(random()*choices)/2);
    if (!cycles || !SAND.amplitude) return ()=>0;
    const sign=SAND.direction || (random()<0.5?-1:1);
    const limit=SAND.wavelengthLimit===null?Infinity:length/cycles*SAND.wavelengthLimit;
    const amplitude=sign*Math.min(SAND.amplitude*size,limit)*(1-SAND.amplitudeRandom*(1-random()));
    const warp=(2*random()-1)*SAND.warp;
    return u=>{
      if (u<=0 || u>=1) return 0;
      const phase=u+warp*Math.sin(2*Math.PI*u)/(2*Math.PI);
      return amplitude*Math.sin(2*Math.PI*cycles*phase);
    };
  }

  // Готовим один небольшой растр. В игровую сцену попадает один спрайт на всю стаю.
  function makeSand(src,from,to) {
    const mesh=src.object?.mesh, image=mesh?.texture??src.object?.texture;
    const raw=image?.source?.resource??image?.baseTexture?.resource?.source;
    const resource=raw?.source??raw;
    const iw=resource?.videoWidth||resource?.naturalWidth||resource?.width;
    const ih=resource?.videoHeight||resource?.naturalHeight||resource?.height;
    if (!iw || !ih) throw Error("Нет доступной текстуры. Для теста выберите обычный токен с изображением.");
    const grid=src.parent.grid.size, unit=Math.max(src.width,src.height)*grid;
    const spec=src.texture??{}, sx=spec.scaleX??1, sy=spec.scaleY??1;
    const w=src.width*grid,h=src.height*grid;
    const fit=spec.fit??"contain",ratio=fit==="cover"?Math.max(w/iw,h/ih):Math.min(w/iw,h/ih);
    const dw=(fit==="fill"?w:iw*ratio)*sx, dh=(fit==="fill"?h:ih*ratio)*sy;
    const angle=spec.rotation??0;
    const rotation=(angle+(src.lockRotation?0:src.rotation??0))*Math.PI/180;
    const dim=Math.abs(Math.cos(rotation)),cross=Math.abs(Math.sin(rotation));
    const width=Math.abs(dw)*dim+Math.abs(dh)*cross,height=Math.abs(dh)*dim+Math.abs(dw)*cross;
    const margin=ash?1.5+ash.spread:Math.max(1.65,SAND.amplitude+SAND.streamWidth/2+0.5);
    const res=Math.min(SAND.density/grid,Math.sqrt(SAND.maxGrains/Math.max(1,width*height)),1600/(unit*(2*margin+0.1)+Math.max(width,height)+Math.hypot(to.x-from.x,to.y-from.y)));
    const cols=Math.ceil(width*res),rows=Math.ceil(height*res);
    const sample=document.createElement("canvas");
    sample.width=cols;sample.height=rows;
    const brush=sample.getContext("2d",{willReadFrequently:true});
    brush.translate(cols/2,rows/2);
    brush.rotate(rotation);
    brush.scale(Math.sign(dw),Math.sign(dh));
    brush.drawImage(resource,-Math.abs(dw)*res/2,-Math.abs(dh)*res/2,Math.abs(dw)*res,Math.abs(dh)*res);
    const data=brush.getImageData(0,0,cols,rows);
    const colors=new Uint32Array(data.data.buffer);
    const grains=[];
    const dx=(to.x-from.x)*res,dy=(to.y-from.y)*res;
    const length=Math.hypot(dx,dy)||1,ux=dx/length,uy=dy/length;
    const size=unit*res;
    const wave=ash?null:wavePath(size,length);
    // Независимые фазы выдувания, закручивания и осаждения. Край по ветру отрывается первым.
    for (let i=0;i<colors.length;i++) {
      if (data.data[i*4+3]<8) continue;
      const x=i%cols,y=Math.floor(i/cols),a=random()*Math.PI*2;
      const depth=((x-cols/2)*ux+(y-rows/2)*uy)/Math.hypot(cols,rows)+0.5;
      const radius=size*(0.05+0.52*Math.pow(random(),1.7));
      const lane=(random()-0.5)*0.8*size*SAND.streamWidth;
      grains.push({x,y,ink:colors[i],a,radius,lane,drift:(random()-0.5)*size,
        start:0.23*(1-depth)+random()*0.13,end:0.68+0.21*(1-depth)+random()*0.11,
        spin:3+random()*5,spark:random()<(ash?.emberChance??0.105)});
    }
    if (!grains.length) throw Error("Текстура полностью прозрачна.");
    const pad=Math.ceil(size*margin),ox=pad+Math.max(0,-Math.round(dx)),oy=pad+Math.max(0,-Math.round(dy));
    const surface=document.createElement("canvas");
    surface.width=cols+2*pad+Math.ceil(Math.abs(dx));
    surface.height=rows+2*pad+Math.ceil(Math.abs(dy));
    const context=surface.getContext("2d");
    const frame=context.createImageData(surface.width,surface.height), pixels=new Uint32Array(frame.data.buffer);
    const shades=new Uint32Array(new Uint8Array([221,187,255,255,174,118,255,240,255,245,219,255]).buffer);
    const smooth=t=>t*t*(3-2*t);
    const span=0.36+0.64/SAND.flightSpeed;
    const durationScale=SAND.flightSpeed===1?1:grains.reduce((latest,g)=>
      Math.max(latest,g.start+(g.end-g.start)*span),0);
    function paint(progress) {
      pixels.fill(0);
      for (const g of grains) {
        let x=ox+g.x,y=oy+g.y,color=g.ink;
        const t=grainTime((progress*durationScale-g.start)/(g.end-g.start));
        if (ash) {
          if (progress>=1 || t>=1) continue;
          if (t>0) {
            // Отрыв фронтом по ветру. Струйки ускоряются, закручиваются и гаснут в воздухе.
            const drift=t*(0.32+0.68*t)*(0.72+0.28*g.spin/8);
            const swirl=ash.spread*t*(g.drift+size*0.16*Math.sin(g.a+g.spin*t));
            x+=dx*drift-uy*swirl;
            y+=dy*drift+ux*swirl-size*0.32*t*t;
            const ember=g.spark && t<0.7;
            const value=40+Math.floor(85*g.radius/size+35*(1-t));
            const tint=ember ? (t<0.26?0x55caff:0x1556eb) : value*0x010101;
            const fade=1-smooth(Math.max(0,(t-0.25)/0.75));
            color=(Math.round((g.ink>>>24)*fade)<<24)|tint;
          }
        }
        else if (progress>=1 || t>=1) {x+=dx;y+=dy;}
        else if (t>0) {
          const flow=smooth(t);
          const linear=Math.max(0,Math.min(1,(t-0.18)/0.64));
          const travel=linear+SAND.easing*(smooth(linear)-linear);
          const loose=Math.sin(Math.PI*t),twist=g.a+g.spin*flow;
          // В полёте песок стягивается в струю, на концах сохраняет форму портрета.
          const stream=smooth(Math.min(1,Math.min(travel,1-travel)*12));
          const lateral=(g.y-rows/2)*ux-(g.x-cols/2)*uy;
          const forward=(g.x-cols/2)*ux+(g.y-rows/2)*uy;
          const along=(Math.cos(twist)*g.radius+g.drift*0.52)*loose*(1-0.8*stream)-forward*stream;
          // Вычисляем волну по фактической позиции песчинки вдоль маршрута.
          const u=travel+(forward+along)*stream/length;
          // Полоса шириной в токен. У каждой песчинки своё место и лёгкое поперечное движение.
          const spread=g.lane+Math.sin(twist)*size*SAND.streamWidth*0.1;
          const scatter=(Math.sin(twist)*g.radius+g.drift*0.38)*loose;
          const across=wave(u)+scatter*(1-stream)+(spread-lateral)*stream;
          x+=dx*travel+ux*along-uy*across;
          y+=dy*travel+uy*along+ux*across;
          if (g.spark && loose>0.28) color=shades[Math.floor(t*13+g.spin)%3];
        }
        pixels[Math.round(y)*surface.width+Math.round(x)]=color;
      }
      context.putImageData(frame,0,0);
    }
    paint(0);
    const texture=PIXI.Texture.from(surface);
    const sprite=new PIXI.Sprite(texture);
    sprite.eventMode="none";
    sprite.position.set(from.x-(ox+cols/2)/res,from.y-(oy+rows/2)/res);
    sprite.scale.set(1/res);
    sprite.alpha=src.alpha??1;
    const upload=()=>{if (texture.source?.update) texture.source.update();else texture.baseTexture.update();};
    return {sprite,durationScale,draw(t){paint(t);upload();},destroy(){
      sprite.parent?.removeChild(sprite);
      sprite.destroy();
      texture.destroy(true);
    }};
  }

  function showSand(src,from,to) {
    const obj=src.object,stage=canvas.stage;
    if (!obj || src.parent!==canvas.scene || !canvas.ready || !obj.isVisible) return;
    const slot=Symbol.for("gm-hub.mistySand.animation");
    obj[slot]?.();
    const fx=makeSand(src,from,to),mesh=obj.mesh;
    // renderable управляет Foundry. При телепортации его значение может быть временным.
    const image=mesh??obj;
    const originalAlpha=image.alpha??src.alpha??1;
    const started=performance.now(),duration=SAND.durationMs*fx.durationScale,hold=ash?0:35;
    let raf,timeout,teardown,done=false;
    const finish=()=>{
      if (done) return;
      done=true;
      if (obj[slot]===finish) delete obj[slot];
      cancelAnimationFrame(raf);
      clearTimeout(timeout);
      if (teardown!=null) Hooks.off("canvasTearDown",teardown);
      window.removeEventListener("keydown",key);
      try {
        if (!image.destroyed && image.alpha===0 && !(ash && src.hidden)) image.alpha=originalAlpha;
        const current=src.object;
        if (canvas.ready && canvas.stage===stage && current && !current.destroyed) {
          current.renderFlags?.set({refreshMesh:true,refreshState:true,refreshVisibility:true});
        }
      } finally {fx.destroy();}
    };
    const key=e=>{if(e.key==="Escape") finish();};
    const tick=()=>{
      try {
        const elapsed=performance.now()-started;
        if (elapsed>=duration+hold || canvas.stage!==stage || obj.destroyed || mesh?.destroyed) return finish();
        if (obj.mesh!==mesh || (ash && ((!src.hidden && !obj.isVisible) || src.flags?.["gm-hub"]?.scatter!==ash.id))) return finish();
        image.alpha=0;
        fx.draw(Math.min(1,elapsed/duration));
        raf=requestAnimationFrame(tick);
      } catch (error) {finish();console.warn("Misty Step | песок",error);}
    };
    try {
      obj[slot]=finish;
      stage.addChild(fx.sprite);
      teardown=Hooks.on("canvasTearDown",finish);
      window.addEventListener("keydown",key);
      timeout=setTimeout(finish,duration+hold+750);
      tick();
    } catch (error) {finish();throw error;}
  }
}

function onMove(doc,delta,options,userId) {
  const ash=options?.gmHubAsh;
  if (ash && game.users.get(userId)?.isGM && canvas.ready && doc.parent===canvas.scene &&
      doc.object?.isVisible && !doc.hidden && ash.id && doc.flags?.["gm-hub"]?.scatter===ash.id &&
      Number.isInteger(ash.seed) && !checkAsh(ash.settings)) {
    const v=ash.settings,grid=doc.parent.grid.size,unit=grid*Math.max(doc.width,doc.height);
    const from={x:doc.x+doc.width*grid/2,y:doc.y+doc.height*grid/2};
    if (!game.user.isGM && !doc.actor?.isOwner && (doc.actor?.statuses?.has("invisible") ||
        !canvas.visibility.testVisibility(from,{object:doc.object}))) return;
    const to={x:from.x+unit*v.windX,y:from.y+unit*v.windY};
    try {animate(doc,from,to,{...v,flightSpeed:1,streamWidth:1},ash.seed,{...v,id:ash.id});}
    catch (error) {console.warn("gm-hub/particleFlight | ash",error);}
    return;
  }
  const flight=options?.gmHubFlight;
  if (!flight || !game.users.get(userId)?.isGM || !canvas.ready || doc.parent!==canvas.scene ||
      (!("x" in delta) && !("y" in delta)) || !doc.object?.isVisible || doc.hidden) return;
  const {from,to,settings,seed}=flight;
  if (!settings || checkSand(settings) || !Number.isInteger(seed) ||
      ![from?.x,from?.y,to?.x,to?.y].every(Number.isFinite)) return;
  const size=doc.parent.grid.size;
  if (Math.hypot(doc.x+doc.width*size/2-to.x,doc.y+doc.height*size/2-to.y)>1) return;
  if (!game.user.isGM && !doc.actor?.isOwner &&
      (doc.actor?.statuses?.has("invisible") || ![from,to].every(point=>
        canvas.visibility.testVisibility(point,{object:doc.object})))) return;
  try {animate(doc,from,to,settings,seed);}
  catch (error) {console.warn("gm-hub/particleFlight |",error);}
}
Hooks.on("updateToken",onMove);
GMHub.register({name:"particleFlight",local:{checkSand,checkAsh}});
