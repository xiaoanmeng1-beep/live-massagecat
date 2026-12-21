import {tau,mat,group,orb,box,ring,cyl,tube,ink,line,panel,loft,pack,mint,ivory,orange} from './lib.mjs';
import {makeHead,ginger,cream} from './cat-face.mjs';
import {miniCar} from './car.mjs';
import {Mesh,MeshBasicMaterial,PlaneGeometry,SRGBColorSpace,Texture} from './three.mjs';
export const portraitView={x:-.037,y:.964,el:.048,az:.055,size:4.68};
const slate='#334968',denim='#263a58',night='#142339',sea='#17ccb7',brass=mat('#ffae34',.32,.39),steel=mat('#d3e3eb',.29,.63);
function tag(p){
 const g=group(p,'Nameplate',.431,-.359,.495);g.rotation.set(-.15,.258,.03);
 box(g,night,0,0,0,.478,.193,.037,.037);
 box(g,'#0c253c',0,0,.021,.427,.148,.016,.023);
 const glyphs=[[[0,.78],[.17,1],[.72,1],[.88,.82],[.84,.62],[0,0],[.9,0]],
 [[.9,.82],[.71,1],[.21,1],[0,.76],[0,.22],[.2,0],[.75,0],[.91,.14]],
 [[0,0],[.347,1],[.524,1],[.872,0]],[[0,1],[.87,1]]];
 glyphs.forEach((pts,k)=>{
  const color=k?ivory:mint;
  function pos(a){return [(k-1.5)*.097+(a[0]-.452)*.084,(a[1]-.5)*.093,.035]}
  const draw=(a,b)=>line(g,color,pos(a),pos(b),.009,7);
  for(let j=1;j<pts.length;j++)draw(pts[j-1],pts[j]);
  if(k===2)draw([.185,.323],[.727,.323]);
  if(k===3)draw([.43,1],[.43,0]);
 });
}
function wrench(p){
 const g=group(p,'Spanner',.635,-.641,.633);g.scale.setScalar(.534);g.rotation.set(-.024,.417,.106);
 const h=group(g,'Socket');
 box(h,steel,0,.078,0,.155,.865,.079,.039);
 box(h,'#6c96a7',0,.061,.036,.082,.65,.024,.012);
 ring(h,steel,0,-.348,0,.109,.049,21);
 // Open-ended spanner; the asymmetrical jaws stay visible at small sizes.
 const tip=group(h,'Jaw',0,.512,0);tip.rotation.z=-.23;
 panel(tip,steel,[[-.058,-.104],[-.156,-.031],[-.176,.084],[-.141,.167],[-.109,.17],[-.107,.035],[-.008,-.026],[.1,.035],[.107,.173],[.152,.148],[.178,.045],[.147,-.052],[.066,-.107]],0,0,-.034,.072,.018);
 box(g,night,0,.067,0,.247,.164,.186,.043);
 box(g,'#415777',0,.067,.068,.24,.121,.086,.017);
 cyl(g,brass,0,.068,.117,.033,.013,9);
}
function torso(p){
 loft(p,denim,[[-1.105,.045,.053],[-1.084,.516,.41,0,0,.837],[-1.025,.756,.486,0,0,.807],
 [-.957,.812,.516,.003,0,.83],[-.85,.864,.562,0,0,.85],[-.559,.87,.54,0,0,.88],[-.285,.857,.506,0,0,.93],[-.106,.872,.474,0,0,.956],[.058,.769,.43,0,0,.963],[.143,.509,.379],[.152,.01,.01]],36,30);
 // Work collar, piping and zip.
 loft(p,sea,[[-.069,.511,.352],[.013,.616,.467],[.19,.619,.484],[.267,.532,.41],[.33,.416,.316]],32,13);
 loft(p,night,[[.103,.593,.478],[.196,.651,.497],[.233,.636,.491],[.299,.514,.432]],32,8);
 loft(p,ginger,[[.126,.34,.316],[.267,.435,.386],[.5,.594,.406],[.605,.467,.382]],24,10);
 for(const s of [-1,1]){
   const lap=group(p,'Lapel'+(s<0?'R':'L'),0,.041,.417);lap.rotation.y=s*.178;
   panel(lap,slate,[[s*.023,-.302],[s*.291,-.106],[s*.568,-.014],[s*.495,.174],[s*.399,.18],[s*.239,.084]],0,0,.068,.084,.02);
   ink(lap,mint,[[s*.023,-.308,.159],[s*.238,-.152,.175],[s*.419,.005,.171],[s*.489,.159,.161]],.023,12);
   tube(p,night,[[s*.038,-.13,.494],[s*.043,-.31,.513],[s*.038,-.772,.57],[s*.042,-.959,.519]],.028,12);
   ink(p,sea,[[s*.346,-.785,.55],[s*.58,-.671,.455],[s*.66,-.631,.417]],.021,11);
 }
 tube(p,mat('#779ba7',.4,.23),[[0,-.133,.528],[0,-.398,.534],[0,-.78,.574],[0,-.96,.524]],.019,13);
 box(p,'#17283b',0,-.288,.556,.107,.147,.054,.023);
 box(p,brass,0,-.299,.59,.108,.084,.048,.018);
 box(p,orange,.007,-.411,.612,.101,.194,.035,.02).rotation.z=.124;
 box(p,ivory,.014,-.435,.634,.059,.025,.01,.005);
 tag(p);
 const racer=group(p,'Checker',-.427,-.37,.499);racer.rotation.y=-.297;
 box(racer,night,0,0,0,.397,.191,.043,.022);
 for(let i=0;i<5;i++)for(let j=0;j<2;j++)if((i+j)%2===0)box(racer,i===0?orange:ivory,(i-2)*.071,(j-.5)*.073,.026,.071,.073,.018,.002);
 loft(p,night,[[-1.113,.06,.051],[-1.105,.608,.399,0,0,.821],[-1.057,.8,.521,0,0,.83],[-.956,.837,.543,0,0,.86],[-.914,.801,.513,0,0,.861]],34,9);
 wrench(p);
}
function sleeve(arm,forearm){
 loft(arm,denim,[[-.301,.018,.018],[-.247,.191,.184],[-.061,.315,.318],[.165,.349,.356],[.366,.327,.328],[.643,.302,.309],[.741,.309,.32],[.837,.296,.319],[1.038,.279,.291],[1.226,.15,.15],[1.253,.005,.005]],23,23);
 loft(arm,sea,[[.318,.325,.329],[.348,.345,.349],[.478,.333,.34],[.509,.309,.31]],24,8);
 loft(arm,cream,[[.523,.307,.321],[.551,.329,.337],[.593,.329,.33],[.617,.308,.301]],24,8);
 loft(forearm,slate,[[-.259,.02,.02],[-.205,.181,.184],[-.11,.274,.268],[.094,.308,.306],
 [.393,.301,.303],[.542,.32,.323],[.643,.288,.286],[.758,.304,.306],[.929,.25,.247],[1,.148,.143]],23,21);
 loft(forearm,night,[[.629,.284,.283],[.697,.321,.317],[.873,.324,.324],[.951,.312,.313],[.978,.221,.221]],24,11);
 loft(forearm,'#1bd3ba',[[.773,.315,.317],[.807,.331,.332],[.884,.332,.33],[.901,.311,.31]],24,7);
}
function paw(g){
 const pink='#ff9a8b';
 orb(g,cream,0,.206,0,.306,.307,.211,18);
 for(const s of [-1,0,1]){
   const x=s*.193,y=.388+(s===0?.069:0);
   orb(g,cream,x,y,0,.139,.179,.169,15).rotation.z=-s*.43;
   orb(g,pink,x,y+.017,.148,.078,.096,.031,12).rotation.z=-s*.45;
 }
 orb(g,cream,-.268,.136,.004,.13,.161,.131,15).rotation.z=.747;
 orb(g,pink,-.284,.123,.113,.068,.084,.03,12).rotation.z=.747;
 orb(g,pink,.006,.174,.189,.164,.118,.041,16);
 orb(g,pink,.006,.233,.192,.116,.104,.041,15);
}
function carrier(g,rig){
 orb(g,cream,-.104,.015,.077,.363,.18,.307,20);
 for(let i=-1;i<=1;i++)orb(g,cream,-.342+.174*i,.052,.227-.111*i*i,.128,.137,.148,17);
 orb(g,cream,.14,.11,.251,.144,.148,.148,17);
 const car=rig.car=miniCar(g);
 car.position.set(-.214,.496,.04);car.scale.setScalar(.466);
}
function arms(root,rig){
 rig.arms=[];
 for(const s of [-1,1]){
  const id=s<0?'R':'L',upper=group(root,'Arm'+id),lower=group(root,'Sleeve'+id),hand=group(root,'Paw'+id);
  sleeve(upper,lower);
  if(s===1)paw(hand);else carrier(hand,rig);
  rig.arms.push({s,upper,lower,hand});
 }
 const heart=rig.heart=group(root,'Heart');
 const pts=[];
 for(let i=0;i<46;i++){
   let a=i/46*tau;
   pts.push([.016*Math.pow(Math.sin(a),3)*16,.016*(13*Math.cos(a)-5*Math.cos(2*a)-2*Math.cos(3*a)-Math.cos(4*a))]);
 }
 panel(heart,mat('#ff405a',.33,.05),pts,0,0,-.037,.076,.037);
 ink(heart,'#ffdac2',[[-.201,.063,.083],[-.178,.11,.089],[-.131,.132,.086]],.018,6);
}
export function makeMechanic(parent){
 const root=group(parent,'TwoCat');
 const upper=group(root,'Suit');
 const rig={root,upper};
 torso(upper);
 arms(upper,rig);
 makeHead(upper,rig);
 pack(root);
 return rig;
}

// The catalog provides a single view of the car, not a 3D vehicle model.
// Mount its transparent cutout on the same articulated palm as the toy.
export function holdVehicle(rig,bitmap){
 if(!rig.photo&&bitmap){
  const material=new MeshBasicMaterial({transparent:true,alphaTest:.025,toneMapped:false});
  rig.photo=new Mesh(new PlaneGeometry(1,1),material);
  rig.photo.name='FeaturedVehicle';
  rig.car.parent.add(rig.photo);
 }
 const photo=rig.photo;
 if(!photo)return;
 const old=photo.material.map;
 if(old){
  old.dispose();
  old.image.close();
  photo.material.map=null;
 }
 photo.visible=!!bitmap;
 rig.car.visible=!bitmap;
 if(!bitmap)return;
 const texture=new Texture(bitmap);
 texture.colorSpace=SRGBColorSpace;
 texture.flipY=false; // ImageBitmap orientation was set during its creation.
 texture.needsUpdate=true;
 photo.material.map=texture;
 const scale=Math.min(1.42/bitmap.width,.78/bitmap.height);
 photo.scale.set(bitmap.width*scale,bitmap.height*scale,1);
 photo.position.set(-.214,.164+photo.scale.y/2,.09);
}
