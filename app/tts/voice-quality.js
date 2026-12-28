'use strict';
// Analyse the waveform, not the script or the assigned gender. All windows
// span 50ms; sampling at most 360 windows bounds work even on long replies.
const RATE=8000,N=400,MIN=15,MAX=120;
const windowFn=Float64Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(N-1)));
function dot(x,lag){
  let sum=0;
  for(let i=lag;i<N;i++)sum+=x[i]*x[i-lag];
  return sum;
}
const gain=Float64Array.from({length:MAX+2},(_,lag)=>dot(windowFn,0)/dot(windowFn,lag));
const bias=gain.map((_,lag)=>.045*Math.log2(Math.max(1,lag)/MIN));
const median=values=>{
  if(!values.length)return 0;
  values.sort((a,b)=>a-b);
  return (values[(values.length-1)>>1]+values[values.length>>1])/2;
};
const round=n=>Math.round(n*100)/100;

// Both resident engines emit PCM16. Also accept common stereo/float reference
// recordings with extra RIFF chunks; never modify the bytes used for playback.
function decode(b){
  if(!b||b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')return null;
  let type,channels,rate,bits,start,size;
  for(let off=12;off+8<=b.length;){
    const key=b.toString('ascii',off,off+4),len=b.readUInt32LE(off+4);
    off+=8;
    if(len>b.length-off)return null;
    if(key==='fmt '&&len>=16){
      type=b.readUInt16LE(off);channels=b.readUInt16LE(off+2);
      rate=b.readUInt32LE(off+4);bits=b.readUInt16LE(off+14);
      if(type===65534&&len>=40)type=b.readUInt16LE(off+24);
    }
    if(key==='data'){start=off;size=len;break}
    off+=len+(len&1);
  }
  if(!size||!(rate>=RATE&&rate<=192000)||![1,2].includes(channels)||
    !(type===1&&[16,24,32].includes(bits)||type===3&&bits===32))return null;
  const width=bits/8,step=channels*width,scale=2**(bits-1),frames=size/step;
  if(!Number.isInteger(frames))return null;
  const x=new Float32Array(Math.floor(frames*RATE/rate));
  let sum=0,clipped=0,index=0;
  for(let i=0;i<x.length;i++){
    const end=Math.floor((i+1)*rate/RATE),count=end-index;
    let block=0;
    for(;index<end;index++){
      let value=0;
      for(let c=0;c<channels;c++){
        const p=start+index*step+c*width;
        value+=type===3?b.readFloatLE(p):b.readIntLE(p,width)/scale;
      }
      value/=channels;
      sum+=value*value;
      if(Math.abs(value)>=.999)clipped++;
      block+=value;
    }
    x[i]=block/count;
  }
  if(!Number.isFinite(sum))return null;
  return {x,db:round(10*Math.log10(Math.max(1e-12,sum/frames))),clipped:clipped/frames};
}
// Measure the pitch span in semitones instead of comparing a particular
// speaker to a fixed Hz target. Ignore weak periodicity and octave errors.
function contour(voiced,hz){
  const reliable=voiced.filter(v=>v.score>=.53&&v.hz>hz*.62&&v.hz<hz*1.9);
  if(reliable.length<60)return null;
  const sorted=series=>series.map(v=>v.hz).sort((a,b)=>a-b);
  const quantile=(a,q)=>a[Math.floor((a.length-1)*q)];
  const all=sorted(reliable);
  // Time from first voiced frame, not the start of the WAV. The hop changes
  // with duration, so taking the first N frames would include the answer.
  const head=sorted(reliable.filter(v=>v.off-reliable[0].off<=.8*RATE));
  return {span:round(12*Math.log2(quantile(all,.9)/quantile(all,.1))),
    headHigh:head.length>=12?round(quantile(head,.9)):null};
}
function measure(wav,withContour=false,checkLoop=false){
  const signal=decode(wav);
  if(!signal)return null;
  const {x,db,clipped}=signal,work=new Float64Array(N),ac=new Float64Array(MAX+2);
  const hop=Math.max(96,Math.ceil(x.length/360)),frames=[];
  let peak=0;
  for(let off=0;off+N<=x.length;off+=hop){
    let sum=0,power=0;
    for(let i=0;i<N;i++){const y=x[off+i];sum+=y;power+=y*y}
    const mean=sum/N;
    power=power/N-mean*mean;
    peak=Math.max(peak,power);
    frames.push({off,mean,power});
  }
  const voiced=[];
  let loop=false;
  for(const {off,mean,power} of frames){
    if(power<Math.max(.00005,peak*.003))continue;
    for(let i=0;i<N;i++)work[i]=(x[off+i]-mean)*windowFn[i];
    const energy=dot(work,0);
    if(!energy)continue;
    for(let lag=MIN-1;lag<=MAX+1;lag++)ac[lag]=Math.min(1,dot(work,lag)*gain[lag]/energy);
    let score=.38,best=0;
    for(let lag=MIN;lag<=MAX;lag++){
      if(ac[lag]>=ac[lag-1]&&ac[lag]>ac[lag+1]&&ac[lag]-bias[lag]>score){
        best=lag;score=ac[lag]-bias[lag];
      }
    }
    if(best)voiced.push({hz:RATE/best,score,off});
  }
  if(checkLoop){
    // A sustained pitched tail or four near-identical syllable envelopes.
    const tail=frames.filter(f=>f.off>=x.length-5*RATE);
    const v=voiced.filter(f=>f.off>=x.length-5*RATE&&f.score>.72);
    const mid=median(v.map(f=>f.hz));
    if(tail.length*hop>=4*RATE&&v.length>tail.length*.45&&
       v.filter(f=>Math.abs(f.hz-mid)<mid*.075).length>v.length*.93){
      const a=tail.map(f=>Math.sqrt(f.power/peak));
      loop=v.length>tail.length*.95;
      for(let lag=Math.max(3,Math.ceil(.24*RATE/hop));!loop&&lag<=a.length/4;lag++){
        let diff=0,total=0;
        for(let i=lag;i<a.length;i++){diff+=(a[i]-a[i-lag])**2;total+=a[i]**2}
        loop=total>0&&diff<total*.045;
      }
    }
  }
  const hz=round(median(voiced.map(v=>v.hz))),clarity=round(median(voiced.map(v=>v.score)));
  return {...(loop?{loop:true}:{}),hz,db,clarity,clipped,frames:frames.length,voiced:voiced.length,pitches:voiced.map(v=>v.hz),
    ...(withContour?{contour:contour(voiced,hz)}:{})};
}
function profile(wav){
  const m=measure(wav,true);
  if(!m||m.voiced<12||m.db<=-42||m.clipped>.02)return null;
  return {hz:m.hz,db:m.db,clarity:m.clarity,span:m.contour?.span};
}
function inspect(wav,ref,{questionLead=false,checkLoop=false}={}){
  const m=measure(wav,questionLead,checkLoop);
  if(!m)return {ok:false,reason:'录音格式异常'};
  const {pitches,...stats}=m;
  let reason='';
  if(m.db<=-42||m.voiced<3||m.voiced<m.frames*.06)reason='没有清晰人声';
  else if(m.clipped>.02)reason='声音严重过载';
  else if(m.loop)reason='语音持续哼鸣';
  else if(ref&&m.voiced>=8){
    // A rise on a question or one relaxed syllable is not a change of voice.
    // Require a sustained shift, or a shift with weaker, less periodic audio.
    const low=ref.hz*.68,high=ref.hz*1.6;
    const down=pitches.filter(f=>f<low).length,up=pitches.filter(f=>f>high).length;
    const drift=Math.max(down,up)/m.voiced;
    stats.referenceHz=ref.hz;
    stats.drift=round(drift);
    // A whole utterance can turn breathy/raspy without leaving the F0 band,
    // or sustain a near-octave lift without getting quieter. Compare the
    // median across enough voiced frames, not a particle or a nickname.
    const longEnough=m.voiced>=60;
    const lostPeriodicity=longEnough&&m.clarity<.69&&ref.clarity-m.clarity>=.1;
    const sustainedShift=longEnough&&drift>=.3&&(m.hz>ref.hz*1.45||m.hz<ref.hz*.72);
    if((m.hz<low||m.hz>high)&&drift>=.5||
       drift>=.3&&m.db<ref.db-5&&m.clarity<ref.clarity-.075||
       lostPeriodicity||sustainedShift)reason='音色偏离参考声源';
    // A matching speaker can still deliver a flattened, low-register
    // question. Require BOTH a low opening (even its upper decile is at
    // most a semitone above the reference median) and a compressed take.
    // This is a prosody check, not a language/accent classifier.
    if(!reason&&questionLead&&ref.span>0&&m.contour?.headHigh&&
       m.hz<ref.hz&&m.contour.headHigh<=ref.hz*2**(1/12)&&
       m.contour.span<Math.min(4.5,ref.span*2/3)){
      stats.referenceSpan=ref.span;
      reason='复述起调偏低且整句音高起伏过窄';
    }
  }
  return {ok:!reason,reason,...stats};
}
module.exports={profile,inspect};
