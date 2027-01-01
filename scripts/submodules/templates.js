import GMHub from "../core.js";

// GM Hub · локальные прицелы, без сетевых эффектов и записей в сцену.
function createTemplates(){
 const theme={invalid:0xff3737,valid:0x68efd9,highlight:0xffda73,selected:0x84f7dc,opacity:0.94};
 function key(shape,size){
  const prefix="eskielocal.dir_crosshair.dir_";
  if(shape==="cone")return prefix+"cone.dir_thin.dir_fantasy_01.fx_crosshair_cone_thin_fantasy_01_white_15ft";
  if(shape==="circle"){
   const n=[10,20,30,60].reduce((a,b)=>Math.abs(a-size)<=Math.abs(b-size)?a:b);
   return prefix+"circle.dir_fantasy_01.fx_crosshair_circle_fantasy_01_white_"+n+"ft";
  }
  const n=size<=5?"05":size<=10?"10":"20";
  return prefix+"rectangle.dir_fantasy_01.fx_crosshair_rectangle_fantasy_01_white_"+n+"x"+n+"ft";
 }
 function color(v){return typeof v==="string"?parseInt(v.replace("#",""),16):v??theme.valid;}
 function layer(){
  const nodes=new Map();
  function drop(n){
   if(!n||n.closed)return;
   n.closed=true;
   if(n.sprite&&!n.sprite.destroyed)n.sprite.destroy();
   n.texture?.destroy(true);
   n.video.pause();n.video.removeAttribute("src");n.video.load();
  }
  function show(g,shape,size,x,y,w,h,tint,angle=0,alpha=theme.opacity){
   const path=key(shape,size);
   let n=nodes.get(path);
   if(!n){
    const v=document.createElement("video");n={video:v,closed:false};nodes.set(path,n);
    try{
     const db=globalThis.Sequencer?.Database;
     const file=db?.entryExists(path)&&db.getAllFileEntries(path)?.find(p=>typeof p==="string"&&/\.webm$/i.test(p));
     if(!file){drop(n);return false;}
     v.muted=true;v.loop=true;v.playsInline=true;v.preload="auto";
     v.addEventListener("error",()=>drop(n),{once:true});
     v.src=foundry.utils.getRoute?.(file)??file;
     const texture=n.texture=PIXI.Texture.from(v);
     const sprite=n.sprite=new PIXI.Sprite(texture);
     sprite.eventMode="none";sprite.anchor.set(shape==="cone"?0:0.5,0.5);
     g.addChild(sprite);
     v.play().catch(()=>drop(n));
    }catch(error){drop(n);console.warn("GM Hub · Eskie",error);}
   }
   if(n.closed||!n.sprite||n.sprite.destroyed)return false;
   const sprite=n.sprite;
   n.paint=()=>{if(n.closed||sprite.destroyed)return;
    sprite.position.set(x,y);sprite.rotation=angle;sprite.tint=tint;sprite.alpha=alpha;
    sprite.width=w;sprite.height=h;};
   if(!n.listen){n.listen=true;n.video.addEventListener("loadeddata",()=>n.paint(),{once:true});n.texture.once?.('update',()=>n.paint());}
   n.paint();return true;
  }
  function ring(g,x,y,r,c,width=3){
   if(g.circle&&g.stroke)g.circle(x,y,r).stroke({color:c,width});
   else g.lineStyle(width,c).drawCircle(x,y,r);
  }
  function paint(g,r,valid,s){
   g.clear();
   const c=valid?color(s.color):theme.invalid,sz=canvas.scene.grid.size,ft=canvas.scene.grid.distance;
   if(s.shape==="cone"){
    const {cone:q,hits}=s.geometry(g.position);
    g.position.set(q.x,q.y);
    const x=q.length*q.ux,y=q.length*q.uy,p=[0,0,x-q.half*q.uy,y+q.half*q.ux,x+q.half*q.uy,y-q.half*q.ux];
    const ok=show(g,"cone",15,0,0,q.length,2*q.half,c,Math.atan2(q.uy,q.ux));
    if(g.poly&&g.stroke)g.poly(p).fill({color:c,alpha:ok?0.04:0.19}).stroke({width:2,color:c});
    else g.lineStyle(2,c).beginFill(c,ok?0.04:0.19).drawPolygon(p).endFill();
    for(const t of hits)ring(g,t.center.x-q.x,t.center.y-q.y,Math.max(t.w,t.h)*0.52,theme.highlight);
    return;
   }
   if(s.range){
    const x=s.origin.x-g.position.x,y=s.origin.y-g.position.y;
    show(g,"circle",s.range*ft/sz,x,y,2*s.range,2*s.range,color(s.color),0,0.47);
    ring(g,x,y,s.range,color(s.color),2);
   }
   if(s.shape==="circle"){
    show(g,"circle",r*ft/sz,0,0,r*2,r*2,c);
    ring(g,0,0,r,c,2);
   }else{
    const w=s.width??r*2,h=s.height??r*2;
    show(g,"square",w*ft/sz,0,0,w,h,c);
    if(g.rect&&g.stroke)g.rect(-w/2,-h/2,w,h).stroke({width:2,color:c});
    else g.lineStyle(2,c).drawRect(-w/2,-h/2,w,h);
   }
  }
  return {paint,ring,close(){for(const n of nodes.values())drop(n);nodes.clear();}};
 }
 async function pick(K,feet,{template,...options}){
  const l=layer();
  try{return await K.pickScenePoint(feet,{...options,draw:(g,r,valid)=>l.paint(g,r,valid,template)});}
  finally{l.close();}
 }
 function selection(point,radius,tokens){
  const g=new PIXI.Graphics(),l=layer();
  g.eventMode="none";canvas.stage.addChild(g);g.position.set(point.x,point.y);
  return {paint(selected,hover){
   if(g.destroyed)return;
   l.paint(g,radius,true,{shape:"square",color:0xb794ff});
   tokens.forEach((t,i)=>{if(hover===i||selected.has(i))l.ring(g,t.center.x-point.x,t.center.y-point.y,Math.max(t.w,t.h)*0.55,hover===i?theme.highlight:theme.selected,4);});
  },close(){l.close();if(!g.destroyed)g.destroy();}};
 }
 return {pick,selection,key,theme};
}
GMHub.register({name:"templates",local:createTemplates()});
