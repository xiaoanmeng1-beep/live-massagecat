import {box,cyl,group,line,mat,pack,ring} from './lib.mjs';

// Kept in the worker. Make one kit on the first appraisal only, and use
// geometry (including the icons) so the props work with an OffscreenCanvas.
export function makeTools(parent){
  const kit=group(parent,'EstimateKit'),paper='#fff4d7',ink='#162b43',teal='#087969',mint='#42ecbf';
  const copper=mat('#ff9139',.43,.18),gold=mat('#ffbc4c',.39,.25);
  const note=group(kit,'WorkOrder'),calc=group(kit,'Calculator'),done=group(kit,'PriceReady');
  box(note,teal,0,0,0,1.02,1.25,.14,.085);
  box(note,paper,0,0,.08,.885,1.07,.07,.05);
  box(note,copper,0,.49,.135,.53,.24,.09,.05);
  box(note,ink,0,.54,.182,.25,.055,.015,.007);
  for(let i=0;i<3;i++){
    const y=.185-i*.245;
    line(note,teal,[-.35,y,.13],[-.3,y-.055,.13],.033,7);
    line(note,teal,[-.3,y-.055,.13],[-.20,y+.064,.13],.033,7);
    box(note,ink,-.1+(.44-i*.053)/2,y,.13,.44-i*.053,.057,.028,.012);
  }

  box(calc,ink,0,0,0,1.04,1.32,.19,.095);
  box(calc,'#2d5463',0,.006,.052,.982,1.27,.125,.066);
  box(calc,'#072134',0,.371,.12,.867,.37,.058,.036);
  const bars=[];
  for(let i=0;i<5;i++){
    const bar=group(calc,'Graph'+i,-.305+i*.153,.238,.156);
    box(bar,i===4?gold:mint,0,.12,0,.091,.24,.025,.012);bars.push(bar);
  }
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
    box(calc,j===2?(i===2?copper:gold):i===0?mint:paper,(j-1)*.29,.029-i*.236,.152,
      .237,.18,.116,.044);
  }
  // An embossed tick, not a second (possibly incorrect) price.
  cyl(done,teal,0,0,0,.457,.135,32);
  ring(done,gold,0,0,.04,.456,.045,28);
  line(done,paper,[-.229,.011,.108],[-.066,-.135,.108],.062,10);
  line(done,paper,[-.066,-.135,.108],[.232,.168,.108],.062,10);
  pack(kit);
  return {note,calc,done,bars};
}

export function poseTools(tools,read,count,show,t){
  const {note,calc,done,bars}=tools;
  note.visible=read>.002;calc.visible=count>.002;done.visible=show>.002;
  if(note.visible){
    note.scale.setScalar(read);
    note.position.set(1.346,-.67+.52*read+.04*Math.sin(t*4),1.035);
    note.rotation.set(-.065,-.16,-.15+.062*Math.sin(t*4));
  }
  if(calc.visible){
    calc.scale.setScalar(count);
    calc.position.set(1.354,-.67+.52*count+.016*Math.sin(t*3),1.045);
    calc.rotation.set(-.037,-.231,-.094+.017*Math.cos(t*5));
    bars.forEach((bar,i)=>{bar.scale.y=.21+.113*i+.24*(1+Math.sin(t*5-i*1.34))});
  }
  if(done.visible){
    done.scale.setScalar(show);
    done.position.set(1.647,-.42+.65*show+.048*Math.sin(t*4),.996);
    done.rotation.set(.04,-.19+.23*Math.cos(t*4),.074+.068*Math.sin(t*4));
  }
}
