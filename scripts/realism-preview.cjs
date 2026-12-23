'use strict';
// Offline preview of app/audio-realism.js for listening tests and A/B files.
// Mirrors the Web Audio chain at 48 kHz: biquad capture band, gentle
// compressor, synthetic small-room impulse, room floor, slow drift and the
// per-play level variation. Stored WAVs and the app pipeline are untouched.
//
//   node scripts/realism-preview.cjs in.wav out.wav [--seed=7] [--noise=-54]

const fs=require('node:fs');
const Realism=require('../app/audio-realism');

const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const dbToGain=db=>Math.pow(10,db/20);

// --- minimal WAV I/O -------------------------------------------------------
function readWav(file){
  const b=fs.readFileSync(file);
  if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')throw Error('not a WAV: '+file);
  let fmt=null,start=0,size=0;
  for(let off=12;off+8<=b.length;){
    const key=b.toString('ascii',off,off+4),len=b.readUInt32LE(off+4);off+=8;
    if(key==='fmt ')fmt={type:b.readUInt16LE(off),channels:b.readUInt16LE(off+2),rate:b.readUInt32LE(off+4),
      bits:b.readUInt16LE(off+14),tag:b.readUInt16LE(off)};
    if(key==='data'){start=off;size=len;break}
    off+=len+(len&1);
  }
  if(!fmt||!size)throw Error('missing fmt/data: '+file);
  let type=fmt.tag;
  if(type===0xfffe){const off=start;/* handled below via tag */type=fmt.type}
  const bytes=fmt.bits/8,frames=Math.floor(size/(bytes*fmt.channels));
  const out=Array.from({length:fmt.channels},()=>new Float32Array(frames));
  for(let i=0;i<frames;i++)for(let c=0;c<fmt.channels;c++){
    const at=start+(i*fmt.channels+c)*bytes;
    if(type===3&&fmt.bits===32)out[c][i]=b.readFloatLE(at);
    else if(type===1&&fmt.bits===16)out[c][i]=b.readInt16LE(at)/32768;
    else if(type===1&&fmt.bits===24)out[c][i]=b.readIntLE(at,3)/8388608;
    else if(type===1&&fmt.bits===32)out[c][i]=b.readInt32LE(at)/2147483648;
    else throw Error('unsupported WAV format '+type+'/'+fmt.bits);
  }
  return {rate:fmt.rate,channels:fmt.channels,data:out,frames};
}
function writeWav16(file,rate,channels){
  const frames=channels[0].length,bytes=44+frames*channels.length*2;
  const b=Buffer.alloc(bytes);
  b.write('RIFF',0);b.writeUInt32LE(bytes-8,4);b.write('WAVE',8);b.write('fmt ',12);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(channels.length,22);
  b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*channels.length*2,28);b.writeUInt16LE(channels.length*2,32);
  b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(bytes-44,40);
  let at=44;
  for(let i=0;i<frames;i++)for(const ch of channels){
    b.writeInt16LE(Math.round(clamp(ch[i],-1,1)*32767),at);at+=2;
  }
  fs.writeFileSync(file,b);
}

// --- small DSP helpers ------------------------------------------------------
function resample(data,from,to){
  if(from===to)return data.slice();
  const ratio=from/to,n=Math.ceil(data.length*ratio),out=new Float32Array(n);
  for(let i=0;i<n;i++){
    const x=i/ratio,j=Math.floor(x),f=x-j;
    out[i]=(data[Math.min(j,data.length-1)]||0)*(1-f)+(data[Math.min(j+1,data.length-1)]||0)*f;
  }
  return out;
}
function biquad(x,type,{f,db=0,q=1,rate}){
  const w=2*Math.PI*f/rate,cos=Math.cos(w),sin=Math.sin(w),alpha=sin/(2*q),A=Math.pow(10,db/40);
  let b0,b1,b2,a0,a1,a2;
  if(type==='highpass'){b0=(1+cos)/2;b1=-(1+cos);b2=(1+cos)/2;a0=1+alpha;a1=-2*cos;a2=1-alpha}
  else if(type==='lowpass'){b0=(1-cos)/2;b1=1-cos;b2=(1-cos)/2;a0=1+alpha;a1=-2*cos;a2=1-alpha}
  else if(type==='lowshelf'){
    const s=1,k=2*Math.sqrt(A)*alpha;
    b0=A*((A+1)-(A-1)*cos+2*Math.sqrt(A)*alpha*s);b1=2*A*((A-1)-(A+1)*cos);
    b2=A*((A+1)-(A-1)*cos-2*Math.sqrt(A)*alpha*s);
    a0=(A+1)+(A-1)*cos+2*Math.sqrt(A)*alpha*s;a1=-2*((A-1)+(A+1)*cos);a2=(A+1)+(A-1)*cos-2*Math.sqrt(A)*alpha*s;
  }else if(type==='highshelf'){
    const s=1;
    b0=A*((A+1)+(A-1)*cos+2*Math.sqrt(A)*alpha*s);b1=-2*A*((A-1)+(A+1)*cos);
    b2=A*((A+1)+(A-1)*cos-2*Math.sqrt(A)*alpha*s);
    a0=(A+1)-(A-1)*cos+2*Math.sqrt(A)*alpha*s;a1=2*((A-1)-(A+1)*cos);a2=(A+1)-(A-1)*cos-2*Math.sqrt(A)*alpha*s;
  }else if(type==='peaking'){
    b0=1+alpha*A;b1=-2*cos;b2=1-alpha*A;a0=1+alpha/A;a1=-2*cos;a2=1-alpha/A;
  }else throw Error('filter '+type);
  const out=new Float32Array(x.length);
  let x1=0,x2=0,y1=0,y2=0;
  for(let i=0;i<x.length;i++){
    const v=x[i],y=(b0/a0)*v+(b1/a0)*x1+(b2/a0)*x2-(a1/a0)*y1-(a2/a0)*y2;
    x2=x1;x1=v;y2=y1;y1=y;out[i]=y;
  }
  return out;
}

// Simple soft-knee compressor following the chain's settings.
function compress(x,{threshold=-24,knee=14,ratio=2.5,attack=.03,release=.35,rate}){
  const envA=Math.exp(-1/(attack*rate)),envR=Math.exp(-1/(release*rate));
  const out=new Float32Array(x.length);
  let env=0;
  for(let i=0;i<x.length;i++){
    const abs=Math.abs(x[i]);
    env=abs>env?envA*env+(1-envA)*abs:envR*env+(1-envR)*abs;
    const level=20*Math.log10(Math.max(env,1e-9)),over=level-threshold;
    let gr=0;
    if(over>=-knee/2){
      gr=over>=knee/2?over*(1-1/ratio):(1-1/ratio)*Math.pow(over+knee/2,2)/(2*knee);
    }
    out[i]=x[i]*dbToGain(-gr);
  }
  return out;
}

// --- offline versions of the chain's generators ----------------------------
function roomIR(rate,rt60,predelay,seed){
  const duration=clamp(predelay+rt60*1.6,.08,1.2),frames=Math.ceil(duration*rate),pre=Math.round(predelay*rate);
  return [0,1].map(ch=>{
    const rng=Realism.mulberry32(seed+ch*7919),out=new Float32Array(frames);
    let smooth=0,energy=0;
    for(let i=pre;i<frames;i++){
      const t=(i-pre)/rate,env=Math.exp(-6.9078*t/rt60),a=clamp(.42*(1-.6*t/duration),.05,.42);
      smooth+=(rng()*2-1-smooth)*a;
      const v=smooth*env;out[i]=v;energy+=v*v;
    }
    for(let k=0;k<5;k++){
      const at=pre+Math.round(rng()*Math.min(.045,rt60*.4)*rate);
      if(at<frames)out[at]+=(rng()*2-1)*(.35+.5*rng())*Math.exp(-k*.35);
    }
    const fade=Math.min(frames,Math.round(.004*rate));
    for(let i=0;i<fade;i++)out[frames-1-i]*=i/fade;
    const scale=1/Math.sqrt(energy||1);
    for(let i=0;i<frames;i++)out[i]*=scale;
    return out;
  });
}
function noiseBed(rate,frames,humDb,noiseDb,seed){
  const rng=Realism.mulberry32(seed),out=new Float32Array(frames),hum=dbToGain(humDb-noiseDb);
  let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0,rumble=0;
  for(let i=0;i<frames;i++){
    const white=rng()*2-1;
    b0=.99886*b0+white*.0555179;b1=.99332*b1+white*.0750759;b2=.969*b2+white*.153852;
    b3=.8665*b3+white*.3104856;b4=.55*b4+white*.5329522;b5=-.7616*b5-white*.016898;b6=white*.115926;
    const pink=(b0+b1+b2+b3+b4+b5+b6+white*.5362)*.11;
    rumble=(rumble+white*.02)/1.02;
    const t=i/rate,humWave=Math.sin(2*Math.PI*50*t)+.42*Math.sin(2*Math.PI*100*t)+.14*Math.sin(2*Math.PI*150*t);
    out[i]=(pink+rumble*.25)*(1+.12*Math.sin(2*Math.PI*.11*t))+hum*humWave;
  }
  let power=0;for(const v of out)power+=v*v;
  const scale=1/Math.sqrt(power/frames||1);
  for(let i=0;i<frames;i++)out[i]*=scale*dbToGain(noiseDb);
  return out;
}
function fft(re,im,invert){
  const n=re.length;
  for(let i=1,j=0;i<n;i++){
    let bit=n>>1;
    for(;j&bit;bit>>=1)j^=bit;
    j^=bit;
    if(i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]]}
  }
  for(let len=2;len<=n;len<<=1){
    const ang=2*Math.PI/len*(invert?1:-1),wr=Math.cos(ang),wi=Math.sin(ang);
    for(let i=0;i<n;i+=len){
      let cr=1,ci=0;
      for(let j=0;j<len/2;j++){
        const ur=re[i+j],ui=im[i+j],vr=re[i+j+len/2]*cr-im[i+j+len/2]*ci,vi=re[i+j+len/2]*ci+im[i+j+len/2]*cr;
        re[i+j]=ur+vr;im[i+j]=ui+vi;re[i+j+len/2]=ur-vr;im[i+j+len/2]=ui-vi;
        const nr=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=nr;
      }
    }
  }
  if(invert)for(let i=0;i<n;i++){re[i]/=n;im[i]/=n}
}
function convolve(x,ir){
  const n=1;let size=1;while(size<x.length+ir.length-1)size<<=1;
  const ar=new Float32Array(size),ai=new Float32Array(size),br=new Float32Array(size),bi=new Float32Array(size);
  ar.set(x);br.set(ir);
  fft(ar,ai,false);fft(br,bi,false);
  for(let i=0;i<size;i++){const r=ar[i]*br[i]-ai[i]*bi[i],im=ar[i]*bi[i]+ai[i]*br[i];ar[i]=r;ai[i]=im}
  fft(ar,ai,true);
  return ar.subarray(0,x.length+ir.length-1);
}

// Match the app's levelQuietSpeech(): bring quiet takes to about -19 dBFS RMS
// without pushing peaks past -1.5 dBFS. Quiet speech only; never attenuate.
function normalizeSpeech(input){
  let peak=0,power=0,count=0;
  for(const ch of input.data)for(const v of ch){peak=Math.max(peak,Math.abs(v));power+=v*v;count++}
  if(!peak)return input;
  const rms=Math.sqrt(power/count);
  const gain=Math.min(dbToGain(-19)/rms,dbToGain(-1.5)/peak);
  if(gain<=1)return input;
  return {...input,data:input.data.map(ch=>Float32Array.from(ch,v=>clamp(v*gain,-1,1)))};
}

// --- chain -----------------------------------------------------------------
function renderChain(input,{seed=7,noiseDb=null}={}){
  const rate=48000,rng=Realism.mulberry32(seed);
  const mono=resample(input.data[0],input.rate,rate);
  const params={...Realism.profiles.auto,rt60:.30+(rng()*2-1)*.045,wet:.15+(rng()*2-1)*.025,
    noiseDb:noiseDb??-54,humDb:-70,lowpass:clamp(12800+(rng()*2-1)*900,6000,16000),
    driftHz:.05+(rng()*2-1)*.02,clipDb:.8};
  let x=biquad(mono,'highpass',{f:85,q:.71,rate});
  x=biquad(x,'lowpass',{f:params.lowpass,q:.62,rate});
  x=biquad(x,'lowshelf',{f:240,db:1.2,rate});
  x=biquad(x,'peaking',{f:3100,db:1.5,q:.85,rate});
  x=biquad(x,'highshelf',{f:9200,db:-1.2,rate});
  x=compress(x,{...params.comp,rate});
  const clipGain=dbToGain((rng()*2-1)*params.clipDb);
  const dry=new Float32Array(x.length),wetL=new Float32Array(x.length),wetR=new Float32Array(x.length);
  for(let i=0;i<x.length;i++)dry[i]=x[i]*params.dry*clipGain;
  const ir=roomIR(rate,params.rt60,.01,seed+17);
  const l=convolve(x,ir[0]),r=convolve(x,ir[1]);
  for(let i=0;i<x.length;i++){
    const env=1+params.driftDepth*Math.sin(2*Math.PI*params.driftHz*i/rate+.7);
    wetL[i]=(l[i]||0)*params.wet*clipGain*env;wetR[i]=(r[i]||0)*params.wet*clipGain*env;
  }
  const frames=x.length,noise=noiseBed(rate,frames,params.humDb,params.noiseDb,seed+31);
  const outL=new Float32Array(frames),outR=new Float32Array(frames);
  for(let i=0;i<frames;i++){
    const d=dry[i]*(1+params.driftDepth*Math.sin(2*Math.PI*params.driftHz*i/rate));
    outL[i]=d+wetL[i]+noise[i];outR[i]=d+wetR[i]+noise[i];
  }
  return {rate,channels:[outL,outR],params};
}

if(require.main===module){
  const args=process.argv.slice(2),flags=Object.fromEntries(args.filter(a=>a.startsWith('--')).map(a=>{const [k,...v]=a.replace(/^--/,'').split('=');return [k,v.length?v.join('='):'1']}));
  const files=args.filter(a=>!a.startsWith('--'));
  if(files.length<2){console.error('usage: node scripts/realism-preview.cjs in.wav out.wav [--seed=7] [--noise=-54]');process.exit(2)}
  let input=readWav(files[0]);
  if(flags.normalize!==undefined||flags['normalize-only']!==undefined)input=normalizeSpeech(input);
  if(flags['normalize-only']!==undefined){
    writeWav16(files[1],input.rate,input.data);
    console.log(JSON.stringify({input:files[0],output:files[1],normalized:true,seconds:(input.data[0].length/input.rate).toFixed(2)}));
  }else{
    const out=renderChain(input,{seed:Number(flags.seed||7),noiseDb:flags.noise===undefined?null:Number(flags.noise)});
    writeWav16(files[1],out.rate,out.channels);
    console.log(JSON.stringify({input:files[0],output:files[1],seconds:(out.channels[0].length/out.rate).toFixed(2),
      params:{wet:out.params.wet.toFixed(3),rt60:out.params.rt60.toFixed(3),noiseDb:out.params.noiseDb}},null,0));
  }
}
module.exports={readWav,writeWav16,process:renderChain,normalizeSpeech};
