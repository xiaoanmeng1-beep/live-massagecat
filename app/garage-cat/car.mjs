import {pi,tau,mat,group,orb,box,ring,cyl,tube,ink,panel,loft,sweep,mint,ivory} from './lib.mjs';

export function twinkle(parent,name='Signal'){
 let g=group(parent,name);
 const xy=[];
 for(let i=0;i<48;i++){let th=i/48*tau,r=.56+.39*Math.pow(Math.cos(2*th),6);xy.push([Math.cos(th)*r,Math.sin(th)*r]);}
 const star=mat('#33edb2',.24,.08,'#00af7b',.24);
 panel(g,star,xy,0,0,-.09,.18,.07);
 orb(g,star,0,0,.11,.61,.61,.12,14);
 return g;
}
export function miniCar(parent,name='Mint'){
 const g=group(parent,name);
 const color=mat('#fff1cf',.32,.12), glass=mat('#172436',.24,.16),shadow=mat('#121622',.65,.0),al=mat('#a6b8bf',.38,.6), light=mat('#54ffbd',.22,.04,'#18efa8',.42);
 // The compact body, visor and antenna echo the 2CatPrice car icon.
 loft(g,color,[
  [-.55,.05,.08],[-.53,.62,.83,-.04,0,.64],[-.41,.84,1.055,-.02,0,.62],[-.19,.9,1.18,0,0,.66],[.07,.85,1.135,-.03,0,.68],[.19,.795,.955,-.106,0,.67],[.42,.71,.78,-.16,0,.67],[.64,.58,.58,-.22,0,.7],[.7,.38,.41,-.23,0,.78],[.71,.01,.01,-.23]],32,22);
 loft(g,glass,[[.131,.35,.45,-.046],[.162,.794,1.01,-.052,0,.64],[.284,.774,.91,-.112,0,.64],[.492,.694,.76,-.159,0,.68],[.603,.589,.599,-.17,0,.68],[.629,.398,.456,-.21,0,.7]],32,15);
 for(const s of [-1,1]){
  sweep(g,color,[[.792*s,.11,.59,.042],[.721*s,.3,.465,.045],[.61*s,.49,.36,.05],[.478*s,.63,.264,.05]],9,11);
  orb(g,color,.835*s,.227,.442,.151,.115,.126,13);
  orb(g,glass,.836*s,.227,.363,.132,.08,.071,11);
  for(const z of [-.704,.697]){
   const x=s*.817;
   orb(g,shadow,x,-.369,z,.21,.348,.348,18);
   const hub=cyl(g,al,x+s*.169,-.369,z,.179,.05,21);hub.rotation.set(0,s*pi/2,0);
   const tire=ring(g,shadow,x+s*.16,-.369,z,.239,.067,21);tire.rotation.y=s*pi/2;
   const cap=cyl(g,glass,x+s*.2,-.369,z,.115,.036,18);cap.rotation.set(0,s*pi/2,0);
   const button=cyl(g,light,x+s*.22,-.369,z,.042,.02,14);button.rotation.set(0,s*pi/2,0);
  }
  let e=orb(g,light,s*.282,.365,.748,.069,.13,.053,14);
  e.rotation.set(-.69,s*.17,-.08);
  orb(g,light,.53*s,-.106,1.014,.12,.087,.087,12).rotation.y=s*.45;
  box(g,'#fc5a27',s*.5,-.13,-1.064,.235,.092,.057,.027).rotation.y=-s*.2;
 }
 ink(g,light,[[.163,.473,.629],[.284,.492,.588],[.357,.523,.531]],.034,7);
 ink(g,'#192536',[[-.133,-.199,1.177],[0,-.231,1.185],[.133,-.199,1.177]],.022,9);
 box(g,glass,0,-.366,1.131,.46,.112,.04,.02);
 box(g,light,0,-.36,1.157,.31,.025,.01,.005);
 tube(g,color,[[.09,.688,-.2],[.13,.832,-.2],[.222,.91,-.2]],.033,7);
 const star=twinkle(g,'MintStar');star.position.set(.27,.98,-.19);star.scale.setScalar(.161);
 return g;
}
export function keyfob(parent){
 const g=group(parent,'CarKey');
 const silver=mat('#e7eaf2',.23,.68),gray=mat('#97b2b9',.33,.47),onyx=mat('#192336',.34,.18);
 ring(g,silver,0,.011,.0,.108,.017,32);
 ring(g,gray,0,-.097,.005,.04,.013,16).rotation.y=pi/2;
 box(g,silver,0,-.312,0,.24,.401,.105,.059);
 box(g,onyx,0,-.31,.017,.209,.37,.118,.049);
 box(g,mat('#364a56',.45,.1),0,-.251,.081,.158,.153,.029,.017);
 box(g,'#c7ffe9',0,-.308,.096,.062,.036,.008,.003);
 ring(g,'#c7ffe9',0,-.279,.099,.023,.004,14);
 box(g,mint,0,-.18,.082,.056,.013,.01,.003);
 box(g,'#57737d',0,-.387,.081,.15,.057,.015,.012);
 box(g,ivory,0,-.386,.095,.069,.012,.005,.003);
 return g;
}
