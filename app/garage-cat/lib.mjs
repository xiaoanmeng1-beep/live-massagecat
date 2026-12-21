import * as T from './three.mjs';
import {RoundedBoxGeometry} from './three.mjs';
import {mergeGeometries,mergeVertices} from './three.mjs';
export const pi=Math.PI,tau=2*pi;
export const C=x=>new T.Color(x);
export const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
export const clamp=(a,b=0,c=1)=>Math.min(c,Math.max(b,a));
export const smooth=(a,b,x)=>{const f=clamp((x-a)/(b-a));return f*f*(3-2*f)};
export const gauss=(q,w)=>Math.exp(-(q*q)/(w*w));
const materialCache=new Map();
export function mat(c,r=.56,m=0,em=0,ei=1){
 if(c?.isMaterial)return c;
 let k=[c,r,m,em,ei].join(':');
 if(!materialCache.has(k)){
  const M=new T.MeshStandardMaterial({color:c,roughness:r,metalness:m,emissive:em,emissiveIntensity:ei});
  M.name='Finish_'+M.color.getHexString()+'_'+String(r).replace('.','');
  materialCache.set(k,M);
 }
 return materialCache.get(k);
}
export function group(p,name,x=0,y=0,z=0){
 const a=new T.Group();a.name=name;a.position.set(x,y,z);p?.add(a);return a;
}
const geos=new Map();
function cache(key,build){if(!geos.has(key))geos.set(key,build());return geos.get(key)}
export function mesh(p,g,c,x=0,y=0,z=0,name=''){
 let a=new T.Mesh(g,mat(c));a.position.set(x,y,z);a.name=name;a.castShadow=true;a.receiveShadow=true;p.add(a);return a;
}
export function orb(p,c,x,y,z,w,h=w,d=w,n=22){
 n=Math.ceil(n*.85);
 const a=mesh(p,cache('o'+n,()=>new T.SphereGeometry(1,n,Math.max(7,Math.ceil(n*.64)))),c,x,y,z);
 a.scale.set(w,h,d);return a;
}
export function box(p,c,x,y,z,w,h,d,r=.02){
 const n=1;
 const key='box'+[w,h,d,r,n].join('_');
 return mesh(p,cache(key,()=>r===0?new T.BoxGeometry(w,h,d):new RoundedBoxGeometry(w,h,d,n,r)),c,x,y,z)
}
export function ring(p,c,x,y,z,r,b=.01,segments=34){
 return mesh(p,cache('tor'+[r,b,segments].join('_'),()=>new T.TorusGeometry(r,b,8,segments)),c,x,y,z);
}
export function cyl(p,c,x,y,z,r,h,n=32){
 let o=mesh(p,cache('cyl'+n,()=>new T.CylinderGeometry(1,1,1,n)),c,x,y,z);o.scale.set(r,h,r);o.rotation.x=pi/2;return o;
}
export function tube(p,c,ps,r=.01,n=16,m=7,closed=false){
 let cs=new T.CatmullRomCurve3(ps.map(v=>V(...v)),closed,'catmullrom',.46);
 return mesh(p,new T.TubeGeometry(cs,n,r,m,closed),c);
}
export function ink(p,c,ps,r=.01,n=15,m=7){
 let a=tube(p,c,ps,r,n,m);orb(p,c,...ps[0],r,r,r,8);orb(p,c,...ps[ps.length-1],r,r,r,8);return a;
}
export function segment(p,c,from,to,r1,r2=r1,n=14){
 let a=V(...from),b=V(...to);let g=new T.CylinderGeometry(r2,r1,a.distanceTo(b),n);
 let o=mesh(p,g,c,...a.clone().lerp(b,.5).toArray());o.quaternion.setFromUnitVectors(V(0,1),b.sub(a).normalize());return o;
}
export function line(p,c,from,to,r=.02,n=12){
 let o=segment(p,c,from,to,r,r,n);
 orb(p,c,...from,r,r,r,n);orb(p,c,...to,r,r,r,n);return o;
}
export function panel(p,c,xy,x=0,y=0,z=0,d=.015,b=.005){
 const s=new T.Shape(xy.map(([x,y])=>new T.Vector2(x,y)));
 s.closePath();
 const g=new T.ExtrudeGeometry(s,{steps:1,depth:d,bevelEnabled:b>0,bevelSize:b,bevelThickness:b,bevelSegments:3});
 return mesh(p,g,c,x,y,z);
}
export const spline=(ps,u)=>{
 const l=ps.length-1,t=clamp(u)*l,i=Math.min(l-1,Math.floor(t)), f=t-i, p=ps[Math.max(0,i-1)],q=ps[i],r=ps[i+1],s=ps[Math.min(l,i+2)];
 return q.map((v,a)=>v+.5*f*((r[a]-p[a])+f*((2*p[a]-5*v+4*r[a]-s[a])+f*(3*(v-r[a])+s[a]-p[a]))));
};
export const pw=(x,e)=>Math.sign(x)*Math.pow(Math.abs(x),e);
export function grid(p,c,n,m,fn,{wrap=true,reverse=false,color,side=false}={}){
 let a=[],index=[],col=[];const stride=wrap?n:n+1;
 for(let j=0;j<=m;j++) for(let i=0;i<stride;i++){
   const u=i/n,v=j/m,vec=fn(u,v);a.push(...vec);
   if(color)col.push(...color(...vec,u,v).toArray());
   if(j<m&&i<n){
    const k=j*stride+i,l=j*stride+(i+1)%stride;
    if(!reverse)index.push(k,l,k+stride, l,l+stride,k+stride);
    else index.push(k,k+stride,l,l,k+stride,l+stride);
   }
 }
 let geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(a,3));geo.setIndex(index);geo.computeVertexNormals();
 let M=mat(c);
 if(color){
   geo.setAttribute('color',new T.Float32BufferAttribute(col,3));M=M.clone();M.vertexColors=true;
 }
 if(side){M=M.clone();M.side=T.DoubleSide}
 return mesh(p,geo,M);
}
// Cross sections are authored bottom-up as [height, radius-x, radius-z, center-z, center-x, exponent].
export function loft(p,c,ps,n=32,m=0,opts={}){
 const rings=ps.map(([y,w,d,z=0,x=0,e=1])=>[y,w,d,z,x,e]);
 m=m||(ps.length-1)*3;
 let arr=Array.from({length:m+1},(_,i)=>spline(rings,i/m));
 return grid(p,c,n,m,(u,v)=>{
  let [y,w,d,z,x,e]=arr[Math.round(v*m)], t=tau*u;
  const X=x+pw(Math.sin(t),e)*Math.max(w,.0001),Z=z+pw(Math.cos(t),e)*Math.max(d,.0001);
  return opts.offset?opts.offset(X,y,Z,t,v):[X,y,Z];
 },opts);
}
// Variable width elliptical sweep along a hand drawn centre line. Width and depth are radii.
export function sweep(p,c,ps,n=12,m=0,axis=[0,0,1],opts={}){
 const path=ps.map(([x,y,z,r,d=r])=>[x,y,z,r,d]);
 m=m||Math.max(8,3*(ps.length-1));
 let rows=[],prev;
 for(let j=0;j<=m;j++){
  let t=j/m,l=spline(path,t),tangent=V(...spline(path,t+.0008)).sub(V(...spline(path,t-.0008))).normalize();
  let across=tangent.clone().cross(V(...axis));
  if(across.lengthSq()<1e-4)across=prev?prev.clone():tangent.clone().cross(V(0,1,0));
  across.normalize(); if(prev&&prev.dot(across)<0)across.negate(); prev=across;
  let depth=across.clone().cross(tangent).normalize();
  rows.push([V(...l),across,depth,Math.max(.00008,l[3]),Math.max(.00008,l[4])]);
 }
 return grid(p,c,n,m,(u,v)=>{
  const [o,s,d,w,h]=rows[Math.round(v*m)];let t=tau*u;
  return o.clone().addScaledVector(s,Math.sin(t)*w).addScaledVector(d,Math.cos(t)*h).toArray()
 },opts);
}
export function pack(root){
 let counter=0;
 // Bake stationary details; only articulation nodes remain separate.
 function bake(parent){
   for(const g of [...parent.children])if(g.isGroup)bake(g);
   const sets=new Map();
   for(const o of parent.children){
    if(!o.isMesh||o.name)continue;
    let m=o.material;
    const key=[m.roughness,m.metalness,m.emissive.getHexString(),m.emissiveIntensity,m.side,o.castShadow,o.receiveShadow].join('/');
    if(!sets.has(key))sets.set(key,[]);
    sets.get(key).push(o);
   }
   for(const a of sets.values()){
    const geos=a.map(o=>{
     const g=o.geometry.clone();o.updateMatrix();g.applyMatrix4(o.matrix);g.deleteAttribute('uv');g.deleteAttribute('uv1');g.deleteAttribute('tangent');
     const count=g.attributes.position.count;
     let ca=g.attributes.color;
     if(!ca){ca=new T.BufferAttribute(new Float32Array(count*3).fill(1),3);g.setAttribute('color',ca)}
     for(let j=0;j<count;j++)ca.setXYZ(j,ca.getX(j)*o.material.color.r,ca.getY(j)*o.material.color.g,ca.getZ(j)*o.material.color.b);
     return g.index?g:mergeVertices(g);
    });
    const g=mergeGeometries(geos,false);
    const mat=a[0].material.clone();mat.color.set(0xffffff);mat.vertexColors=true;mat.name='Finish_'+counter;
    const o=new T.Mesh(g,mat);o.name=(parent.name||'Character')+'_Geo_'+(counter++);
    o.castShadow=a[0].castShadow;o.receiveShadow=a[0].receiveShadow;parent.add(o);
    for(const src of a)parent.remove(src);
   }
 }
 bake(root);
 materialCache.clear();geos.clear();
}
export const mint='#46edc4',ivory='#fff3d9',orange='#ff623a';
