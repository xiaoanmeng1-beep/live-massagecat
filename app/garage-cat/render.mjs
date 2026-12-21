import * as T from './three.mjs';
import {RoomEnvironment} from './three.mjs';
export function makeStage(canvas,quality=1){
 let renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:quality>1,powerPreference:'default'});
 renderer.setClearColor(0,0);
 renderer.outputColorSpace=T.SRGBColorSpace;
 renderer.shadowMap.enabled=quality>0;
 renderer.shadowMap.type=T.PCFShadowMap;
 const scene=new T.Scene();
 const camera=new T.OrthographicCamera(-2,2,2,-2,.1,60);
 const pm=new T.PMREMGenerator(renderer),room=new RoomEnvironment(),env=pm.fromScene(room,.04,.1,20,{size:64});
 scene.environment=env.texture;scene.environmentIntensity=.31;
 pm.dispose();room.dispose();
 const fill=new T.HemisphereLight(0xfff6e6,0xdbdafb,1.01);scene.add(fill);
 function sun(x,y,z,color,intensity,shadow){
  const l=new T.DirectionalLight(color,intensity);l.position.set(x,y,z);scene.add(l);
  l.castShadow=!!shadow;
  if(shadow){
    let c=l.shadow.camera;c.near=.2;c.far=27;c.left=c.bottom=-2.95;c.right=c.top=2.95;
    l.shadow.mapSize.setScalar(quality>1?2048:512);l.shadow.normalBias=quality>1?.012:.025;l.shadow.bias=-.00038;l.shadow.radius=quality>1?5.5:1.5;l.shadow.intensity=.42;
  }
  return l;
 }
 const main=sun(-4.2,6.4,5.5,0xffebd4,1.78,true);
 const rim=sun(4.3,4.3,-4,0xffe2b1,2.26);
 const edge=sun(-4,2.8,-4,0xb4edff,1.43);
 const soft=sun(4,.4,4.35,0xc9e8ff,.454);
 function frame(w,h,{x=0,y=.41,z=0,az=.035,el=.045,size=4.58}={}){
   if(canvas.width!==w||canvas.height!==h)renderer.setSize(w,h,false);
   const aspect=w/h;
   camera.left=-size*aspect/2;camera.right=size*aspect/2;camera.bottom=-size/2;camera.top=size/2;
   camera.position.set(x+12*Math.sin(az)*Math.cos(el),y+12*Math.sin(el),z+12*Math.cos(az)*Math.cos(el));
   camera.lookAt(x,y,z);camera.updateProjectionMatrix();
 }
 function draw(){renderer.render(scene,camera)}
 function clean(){scene.traverse(o=>{if(o.isMesh){o.geometry.dispose();o.material.dispose()}});env.dispose();renderer.dispose()}
 return {renderer,scene,camera,frame,draw,clean,main,fill,rim,soft,edge};
}
