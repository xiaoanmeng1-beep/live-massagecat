import {V,smooth,clamp,gauss} from './lib.mjs';
const {sin,cos}=Math,up=V(0,1,0),direction=V();
function aim(node,a,b){
 direction.subVectors(b,a);
 node.position.copy(a);
 node.scale.y=direction.length();
 node.quaternion.setFromUnitVectors(up,direction.normalize());
}
export function pose(rig,t,action='idle',elapsed=0,level=0,weight=1){
 const f=elapsed;
 const k=smooth(0,.45,f)*smooth(2.91,2.26,f)*weight;
 const mood=id=>action===id?k:0;
 const wave=mood('wave'),price=mood('quote'),love=mood('love'),think=mood('think'),nod=mood('nod');
 const speak=clamp(level);
 const bob=sin(t*2.8),sw=sin(t*1.85+.82);
 rig.upper.position.y=.018*bob+.053*love+.013*speak;
 rig.upper.rotation.set(.012*sw+.029*nod*sin(f*6.57),.029*sw+.112*price-.089*wave,.018*sin(2*t)-.036*price+.045*love);
 rig.neck.rotation.set(
  -.015+.017*sin(t*1.79)+.079*price+.068*nod*(1+sin(f*6.57))-.079*think+.022*speak,
  .041*sin(t*1.453)-.286*price+.179*think+.075*wave,
  .043*sin(t*1.92+.179)+.122*wave-.149*think-.085*love-.066*price+.01*speak);
 rig.ears.forEach((ear,i)=>{
  const s=i===0?-1:1;
  ear.rotation.z=-s*(.201+.026*sin(t*3.463+i)+.202*gauss((t+i*2.24)%6.71-.84,.108)+.11*think*(1-i));
 });
 const blink=Math.max(gauss((t%3.86)-1.665,.068),gauss((t%5.33)-3.43,.072),love*smooth(.77,.998,f)*smooth(1.932,1.716,f));
 for(const {brow,iris,lid,shut,s} of rig.eyes){
   brow.position.y=.277+.023*sw+.037*wave+.049*love+.033*speak+(s<0?.084:-.018)*think;
   brow.rotation.z=s*(.023+.138*price+.137*think);
   lid.scale.y=.951*(1-.999*blink);
   lid.position.z=-.31*blink**2;
   shut.scale.setScalar(.0001+.9999*smooth(.55,.96,blink));shut.position.z=-.24*(1-smooth(.55,.94,blink));
   iris.position.set(.011*sw-.029*price+.023*think,.004*bob-.019*price+.026*think,0);
 }
 rig.jaw.scale.y=.062+1.078*speak;
 rig.jaw.scale.x=.891+.109*wave-.218*think-.097*speak;
 rig.lips.scale.x=1+.034*wave+.03*love-.045*speak;
 for(const {s,upper,lower,hand} of rig.arms){
  const shoulder=V(s*.804,-.203,-.02);
  let elbow=V(s*1.104,-.757,.092),wrist;
  if(s<0){
   elbow.x-=.183*price;
   wrist=V(-1.093-.252*price,-.756+.016*bob+.19*price-.048*wave,.895+.172*price);
   hand.rotation.set(.041-.035*price,.091,.046*price);
   rig.car.rotation.set(.097+.049*price,.489+.066*sw+.363*price*sin(f*2.8-.66),-.039);
   // Tilt the photo just enough to follow the presentation gesture without
   // turning a flat side view edge-on or stretching the vehicle.
   if(rig.photo?.visible)rig.photo.rotation.set(-.03,-.067+.051*sw+.16*price*sin(f*2.8-.66),-.018);
  } else {
   const greeting=wave+love;
   elbow.x+=.318*greeting+.042*think+.113*price;
   elbow.y+=.121*greeting;
   wrist=V(.908+.703*greeting+.113*greeting*sin(8*f)-.397*think-.56*price,
    -.772+1.128*greeting+.083*greeting*cos(8*f)+.615*think+.319*price+.136*nod,
    .908-.405*greeting+.167*think+.172*price+.041*nod);
   hand.rotation.set(.196-.249*greeting+.148*price-.31*think,-2.849+2.609*greeting+.19*price+.182*think,
     1.603-1.574*greeting+.41*wave*sin(8*f)+.07*love+.036*sw-1.227*think-.192*price,'ZXY');
   rig.heart.position.set(wrist.x+.074,wrist.y+.992+.127*sin(5*f),wrist.z+.161);
   rig.heart.rotation.set(.089,.293*sw,-.13+.089*sin(t*5));
   rig.heart.scale.setScalar(.0001+love*smooth(.432,.741,f)*smooth(2.24,1.949,f));
  }
  aim(upper,shoulder,elbow);aim(lower,elbow,wrist);hand.position.copy(wrist);
 }
}
