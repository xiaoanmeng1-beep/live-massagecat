import {pi,tau,C,mat,group,orb,box,ring,cyl,ink,line,grid,loft,sweep,gauss,smooth,spline} from './lib.mjs';
export const ginger='#ff9b38', cream='#fff1cf', stripe='#c65124', eyeInk='#331c23';
const shell=[
 [-1.057,.004,.004,.06,0,1],[-1.033,.335,.281,.073,0,.95],[-.953,.7,.515,.081,0,.946],
 [-.793,1.04,.717,.06,0,.904],[-.594,1.255,.863,.023,0,.894],[-.348,1.352,.944,.01,0,.895],
 [-.08,1.313,.974,-.015,0,.916],[.237,1.239,.959,-.046,0,.968],
 [.492,1.13,.884,-.061,0,.977],[.71,.97,.757,-.082,0,.974],[.91,.67,.562,-.11,0,1],
 [1.029,.336,.31,-.109,0,1],[1.067,.003,.003,-.106,0,1]];
function cheeks(x,y){
 const dx=Math.abs(x);
 return .061*gauss(dx-.815,.36)*gauss(y+.433,.255)-.067*gauss(dx-.526,.295)*gauss(y+.108,.264)+
  .114*gauss(x,.496)*gauss(y+.539,.336)+.062*gauss(x,.225)*gauss(y+.25,.228);
}
function front(x,y) {
 let lo=0,hi=1;
 for(let i=0;i<13;i++){let mid=(lo+hi)/2;if(spline(shell,mid)[0]<y)lo=mid;else hi=mid}
 const [,w,d,c,,e]=spline(shell,(lo+hi)/2);
 return c+d*Math.pow(Math.max(0,1-Math.pow(Math.abs(x/w),2/e)),e/2)+cheeks(x,y);
}
const point=(x,y,z=0)=>[x,y,front(x,y)+z];
function ears(head,rig){
 rig.ears=[];
 for(const s of [-1,1]){
  const g=group(head,'Ear'+(s<0?'R':'L'),s*.82,.615,-.111);rig.ears.push(g);
  g.rotation.set(.026,.226*s,-s*.22);g.scale.y=1.17;
  const rows=[[-.34,.24,.112],[-.108,.47,.211],[.148,.481,.22,0,.022*s],[.453,.346,.183,0,.094*s],
    [.785,.145,.106,-.011,.172*s],[.868,.069,.071,-.012,.18*s],[.889,.003,.02,-.01,.18*s]];
  loft(g,ginger,rows,28,20,{color:(x,y,z)=>C('#ffffff').lerp(C('#9c4f43'),.85*smooth(.52,.91,y))});
  loft(g,mat('#b7452c',.76),[[-.104,.06,.03,.16],[.043,.35,.092,.17],[.267,.311,.098,.149,.051*s],[.507,.203,.064,.128,.113*s],[.738,.047,.036,.102,.16*s],[.751,.002,.005,.1,.16*s]],26,19);
  loft(g,'#ff9083',[[-.038,.105,.034,.198],[.111,.283,.064,.204],[.286,.266,.077,.175,.063*s],[.502,.15,.059,.149,.116*s],[.673,.026,.019,.133,.154*s],[.675,.003,.005,.123,.154*s]],24,15);
  for(const k of [0,1])sweep(g,cream,[[s*(-.1+k*.15),-.092,.189,.02],[s*(-.007+k*.103),.046,.275,.1,.056],[s*(.076+k*.105),.185,.28,.075,.036],[s*(.104+k*.137),.319-.06*k,.261,.004]],9,14);
 }
}
function fur(head){
 const honey=C(ginger),warm=C('#ed701f'),latte=C(cream),rose=C('#ff6b54'),brown=C('#b54425');
 loft(head,mat('#ffffff',.83),shell,108,80,{
   offset(x,y,z,t){return [x,y,z+cheeks(x,y)*smooth(.1,.55,Math.cos(t))]},
   color(x,y,z,u){
     const dx=Math.abs(x),f=smooth(.26,.62,z);
     const patch=-.58 + .151*gauss(dx-.61,.36)+.73*gauss(dx,.204)+.155*gauss(dx-.24,.26);
     const v=honey.clone().lerp(warm,.38*smooth(.84,1.28,dx)+.42*smooth(.4,-.86,z));
     v.lerp(warm,.51*gauss(dx-.524,.391)*gauss(y-.063,.239)*f);
     v.lerp(latte,smooth(patch+.112,patch-.096,y)*smooth(.13,.42,z));
     v.lerp(rose,.7*gauss(dx-.87,.18)*gauss(y+.414,.123)*f);
     v.lerp(brown,.32*smooth(.27,.61,y)*f+.12*smooth(-.7,-1.0,y));
     const q=Math.abs((u>.5?u-1:u)*tau);
     if(q>1.89)v.lerp(brown,.67*(smooth(.14,.08,Math.abs(pi-q))*smooth(-.67,.31,y)+smooth(.117,.093,Math.abs(pi-q-.42-.08*y))*smooth(-.44,.42,y)));
     return v;
   }
 });
 for(const s of [-1,1]){
  // Fluffy cheek tufts follow the silhouette even at small stream sizes.
  for(const [i,y] of [-.27,-.53].entries()){
    sweep(head,i?cream:ginger,[[s*1.057,y-.04,.218,.012],[s*1.201,y-.047,.241,.204,.193],[s*1.339,y-.015,.225,.145,.116],
     [s*(1.527-.056*i),y+.086,.193,.031,.03],[s*(1.546-.061*i),y+.118,.184,.003]],12,14);
  }
  for(const k of [0,1]){
    const a=[[.914,-.236],[1.052,-.171],[1.158,-.11],[1.242,-.047],[1.283,-.015]];
    sweep(head,stripe,a.map(([x,y],i)=>[...point(s*(x+.034*k),y-.19*k,.002),[.002,.043,.066,.061,.003][i],.023]),9,16);
  }
  for(const k of [0,1])sweep(head,stripe,[[s*(.12+.177*k),.167+.099*k,0,.002],[s*(.155+.165*k),.337+.072*k,0,.049],[s*(.16+.182*k),.476+.127*k,0,.084],[s*(.195+.189*k),.597+.07*k,0,.005]].map(([x,y,z,r])=>[...point(x,y,.004),r,.024]),10,13);
 }
}
function eyes(head,rig){
 rig.eyes=[];
 for(const s of [-1,1]){
  const id=s===1?'L':'R',x=s*.559,y=-.107;
  const g=group(head,'Eye'+id,...point(x,y,.042));g.rotation.y=.31*s;
  const lid=group(g,'Open'+id),iris=group(lid,'Iris'+id);
  const brow=group(head,'Brow'+id,...point(s*.575,.278,.022));
  brow.rotation.y=s*.31;
  sweep(brow,'#73301b',[[-s*.152,-.016,.001,.002],[-s*.093,.03,.021,.039],[s*.002,.043,.018,.044],[s*.091,.029,.006,.033],[s*.163,-.022,-.009,.002]],10,12);
  const dark=mat('#2e1b21',.56),shine=mat('#fffef5',.24,.01,'#fff9f0',.49);
  orb(lid,dark,0,.016,-.011,.323,.344,.114,26);
  orb(lid,mat('#fff6de',.43),0,-.008,.012,.313,.328,.108,28);
  orb(iris,dark,-s*.022,-.001,.051,.273,.308,.136,26);
  orb(iris,mat('#087571',.43),-s*.022,-.015,.073,.245,.271,.125,28);
  orb(iris,mat('#62e4be',.38),-s*.022,-.123,.113,.198,.147,.084,25);
  orb(iris,mat('#121c2b',.35,.02),-s*.022,.012,.11,.213,.244,.123,26);
  orb(iris,shine,-s*.034-.085,.132,.216,.072,.076,.031,17);
  orb(iris,shine,-s*.034+.091,-.091,.213,.028,.03,.018,11);
  const shut=group(g,'Smile'+id);
  sweep(shut,eyeInk,[[-.268,-.021,.048,.009],[-.176,.076,.041,.033],[0,.117,.051,.046],[.172,.073,.04,.034],[.274,-.026,.034,.005]],10,16);
  shut.scale.setScalar(.0001);
  rig.eyes.push({brow,lid,iris,shut,s});
 }
}
function smile(head,rig){
 const lips=group(head,'Muzzle',0,-.494,1.026);rig.lips=lips;
 // The lower jaw pivots below two static cheek pads. No articulation seam across the nose.
 const jaw=rig.jaw=group(lips,'Mouth',0,.004,0);
 const inside=mat('#501c30',.77);
 orb(jaw,inside,0,-.091,.018,.278,.198,.034,28);
 orb(jaw,mat('#fb7073',.76),.004,-.206,.043,.16,.071,.023,20);
 for(const s of [-1,1]){
  const pad=orb(lips,cream,s*.207,.095,-.089,.313,.193,.169,25);pad.rotation.z=.22*s;
  sweep(lips,eyeInk,[[0,.027,.065,.024],[s*.08,-.033,.082,.024],[s*.185,-.054,.081,.025],
   [s*.292,-.028,.069,.021],[s*.399,.049,.015,.003]],10,15);
  for(const [x,y] of [[.282,.113],[.375,.081],[.312,.038]])orb(lips,'#b07759',s*x,y,.074-(x-.257)*.23,.016,.016,.013,8);
  for(const k of [0,1]){
   sweep(head,'#7b3f2b',[[s*.801,-.482-.1*k,.856,.009],[s*.989,-.46-.138*k,.802,.014],
    [s*1.23,-.419-.223*k,.68,.013],[s*(1.434-.056*k),-.411-.293*k,.55,.005]],7,10);
  }
 }
 const nose=mat('#542835',.37,.01);
 line(lips,eyeInk,[0,.018,.073],[0,.128,.081],.022,9);
 loft(lips,nose,[[.06,.001,.012,.103],[.08,.061,.048,.099],[.138,.134,.083,.091],[.196,.127,.073,.087],[.218,.054,.048,.082],[.218,.002,.007,.079]],21,14);
 orb(lips,'#ffb193',-.048,.178,.165,.035,.013,.009,10);
}


function goggles(head) {
 const leather=mat('#162435',.63),trim=mat('#384956',.41,.25),rubber=mat('#112137',.56,.13),steel=mat('#cadbe1',.27,.65), brass=mat('#ffb234',.35,.32),accent=mat('#45efca',.29,.22);
 const g=group(head,'GarageGoggles',0,.701,.11);
 g.rotation.x=-.235;
 const strap=(height,r,d,color)=>loft(g,color,[[height-d/2,r-.067,.785,-.117],[height-d/2,r,.918,-.141],[height,r+.007,.93,-.14],[height+d/2,r,.917,-.14],[height+d/2,r-.066,.79,-.14]],48);
 strap(0,1.213,.31,leather);strap(-.076,1.221,.046,accent);
 const sky=C('#49fadc'),night=C('#061733'),teal=C('#105c74');
 for(const s of [-1,1]){
  const a=group(g,'Lens'+(s===1?'L':'R'),s*.526,.061,.684);
  a.rotation.set(-.176,s*.353,s*.048,'YXZ');
  box(a,trim,s*.462,0,-.177,.235,.32,.175,.061);
  box(a,brass,s*.524,0,-.109,.118,.236,.107,.029);
  cyl(a,steel,s*.523,0,-.05,.045,.028,13);
  cyl(a,leather,0,0,-.085,.501,.171,36);
  ring(a,rubber,0,0,-.049,.444,.081,38);
  ring(a,trim,0,0,.042,.441,.059,36);
  ring(a,steel,0,0,.083,.422,.031,40);
  ring(a,leather,0,0,.084,.363,.041,36);
  const R=.367;
  const lensDepth=(x,y)=>.099+.11*(1-(x*x+y*y)/(R*R));
  grid(a,mat('#ffffff',.27,.22),42,15,(u,v)=>{
    const x=R*(1-v*.9999)*Math.cos(u*tau),y=R*(1-v*.9999)*Math.sin(u*tau);
    return [x,y,lensDepth(x,y)];
  },{color:(x,y)=>night.clone().lerp(teal,smooth(.25,-.098,y)).lerp(sky,smooth(.034,-.33,y))});
  for(const r of [-.187,-.079]){
    const dot=t=>{let x=r+t*.167,y=t*.193+.096;return [x,y,lensDepth(x,y)+.009]};
    sweep(a,mat('#bdfaff',.24,.08,'#8bffff',.11),[[-.72,.002],[-.58,.029],[.107,.035],[.672,.023],[.819,.001]].map(([t,w])=>[...dot(t),w*(r<-.12?1:.57),.008]),8,11);
  }
  for(let i=0;i<6;i++)orb(a,steel,.466*Math.cos(tau/6*i),.466*Math.sin(tau/6*i),.096,.021,.022,.017,8);
  ink(g,leather,[[s*.141,.02,.86],[s*.089,.048,.873],[0,.043,.88]],.069,8);
 }
 box(g,brass,0,.037,.951,.117,.116,.047,.03);
}
export function makeHead(parent,rig){
 const pivot=rig.neck=group(parent,'Neck',0,.515,-.008);
 const head=rig.head=group(pivot,'Head',0,.814,.012);
 ears(head,rig);fur(head);eyes(head,rig);smile(head,rig);goggles(head);
 return head;
}
