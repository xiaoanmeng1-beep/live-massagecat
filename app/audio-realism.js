'use strict';

// Playback-side microphone/room coloration for synthesized speech.
// This module only shapes the live Web Audio graph: a gentle capture band,
// a short room response, a low noise floor and a slight slow level drift.
// It never rewrites stored WAV bytes, synthesis jobs, queue order, receipts,
// audit records or the original recordings. When a context lacks the nodes a
// synthetic chain needs (old runtimes, unit-test mocks), create() returns
// null and the caller keeps the original direct path.

(function(root){
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const dbToGain=db=>Math.pow(10,db/20);

// Small deterministic PRNG so a test can reproduce every buffer exactly.
function mulberry32(seed){
  let a=(seed>>>0)||0x9e3779b9;
  return function(){
    a=(a+0x6d2b79f5)>>>0;
    let t=a;
    t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return ((t^(t>>>14))>>>0)/4294967296;
  };
}

// A near-field speech capture: small-room decay, a little presence lift and
// a quiet room floor. All values are deliberately subtle; the chain should
// make the output sound recorded, not reverberant or noisy.
const base={
  highpass:85,
  lowpass:12800,
  lowShelf:{hz:240,gain:1.2},
  presence:{hz:3100,gain:1.5,q:.85},
  air:{hz:9200,gain:-1.2},
  rt60:.30,predelay:.010,wet:.15,dry:.95,
  noiseDb:-54,humDb:-70,noiseSeconds:8,
  driftHz:.05,driftDepth:.028,
  comp:{threshold:-18,knee:12,ratio:2,attack:.03,release:.35},
  clipDb:.8,
  spread:{rt60:.045,wet:.025,noiseDb:1.0,driftHz:.02,lowpass:900}
};
const profiles={auto:base};

function available(ctx){
  return !!(ctx&&typeof ctx.createGain==='function'&&
    typeof ctx.createBiquadFilter==='function'&&
    typeof ctx.createConvolver==='function'&&
    typeof ctx.createBuffer==='function'&&
    typeof ctx.createBufferSource==='function');
}

// Pink-ish room/PC noise, normalised to RMS 1. The caller's gain sets the
// actual floor. The 50 Hz hum is mixed below the noise, as on a cheap mic.
function makeNoiseBuffer(ctx,{seconds=8,humDb=-70,noiseDb=-56,seed=1}={}){
  const rate=ctx.sampleRate||48000;
  const frames=Math.max(1,Math.ceil(seconds*rate));
  const buffer=ctx.createBuffer(1,frames,rate);
  const data=buffer.getChannelData(0);
  const rng=mulberry32(seed);
  const hum=dbToGain(humDb-noiseDb);
  let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0,rumble=0;
  for(let i=0;i<frames;i++){
    const white=rng()*2-1;
    b0=.99886*b0+white*.0555179;
    b1=.99332*b1+white*.0750759;
    b2=.969*b2+white*.153852;
    b3=.8665*b3+white*.3104856;
    b4=.55*b4+white*.5329522;
    b5=-.7616*b5-white*.016898;
    b6=white*.115926;
    const pink=(b0+b1+b2+b3+b4+b5+b6+white*.5362)*.11;
    rumble=(rumble+white*.02)/1.02;
    const t=i/rate;
    const humWave=Math.sin(2*Math.PI*50*t)+.42*Math.sin(2*Math.PI*100*t)+.14*Math.sin(2*Math.PI*150*t);
    // Slow, inaudible amplitude breathing keeps the floor from sounding
    // like a frozen sample when clips are far apart.
    const breathe=1+.12*Math.sin(2*Math.PI*.11*t);
    data[i]=(pink+rumble*.25)*breathe+hum*humWave;
  }
  let power=0;
  for(let i=0;i<frames;i++)power+=data[i]*data[i];
  const scale=1/Math.sqrt(power/frames||1);
  for(let i=0;i<frames;i++)data[i]*=scale;
  return buffer;
}

// Unit-energy stereo room impulse: decaying, progressively darker noise plus
// a few early reflections. ConvolverNode.normalize stays false so `wet`
// directly expresses the reverb-to-speech energy ratio.
function makeRoomIR(ctx,{rt60=.28,predelay=.01,seconds,seed=1}={}){
  const rate=ctx.sampleRate||48000;
  const duration=clamp(seconds??(predelay+rt60*1.6),.08,1.2);
  const frames=Math.max(1,Math.ceil(duration*rate));
  const buffer=ctx.createBuffer(2,frames,rate);
  const pre=Math.max(0,Math.round(predelay*rate));
  for(let ch=0;ch<2;ch++){
    const data=buffer.getChannelData(ch);
    const rng=mulberry32(seed+ch*7919);
    let smooth=0,energy=0;
    for(let i=pre;i<frames;i++){
      const t=(i-pre)/rate;
      const env=Math.exp(-6.9078*t/rt60);
      const a=clamp(.42*(1-.6*t/duration),.05,.42);
      smooth+=(rng()*2-1-smooth)*a;
      const v=smooth*env;
      data[i]=v;energy+=v*v;
    }
    for(let k=0;k<5;k++){
      const at=pre+Math.round(rng()*Math.min(.045,rt60*.4)*rate);
      if(at<frames)data[at]+=(rng()*2-1)*(.35+.5*rng())*Math.exp(-k*.35);
    }
    const fade=Math.min(frames,Math.round(.004*rate));
    for(let i=0;i<fade;i++)data[frames-1-i]*=i/fade;
    const scale=1/Math.sqrt(energy||1);
    for(let i=0;i<frames;i++)data[i]*=scale;
  }
  return buffer;
}

function ramp(param,value,ctx){
  if(!param)return;
  try{
    const now=ctx.currentTime||0;
    if(typeof param.cancelAndHoldAtTime==='function')param.cancelAndHoldAtTime(now);
    else param.cancelScheduledValues?.(now);
    if(typeof param.setTargetAtTime==='function')param.setTargetAtTime(value,now,.03);
    else param.value=value;
  }catch{try{param.value=value}catch{}}
}

function create(ctx,options={}){
  if(!available(ctx))return null;
  const src=profiles[options.profile]||profiles.auto;
  const seed=Number.isFinite(options.seed)?(options.seed>>>0):((Math.random()*4294967296)>>>0);
  const rng=mulberry32(seed);
  const p={
    highpass:src.highpass,
    lowpass:clamp(src.lowpass+(rng()*2-1)*src.spread.lowpass,6000,16000),
    lowShelf:{...src.lowShelf},
    presence:{...src.presence},
    air:{...src.air},
    rt60:clamp(src.rt60+(rng()*2-1)*src.spread.rt60,.12,.6),
    predelay:src.predelay,
    wet:clamp(src.wet+(rng()*2-1)*src.spread.wet,.05,.25),
    dry:src.dry,
    noiseDb:clamp(src.noiseDb+(rng()*2-1)*src.spread.noiseDb,-62,-48),
    humDb:src.humDb,
    noiseSeconds:src.noiseSeconds,
    driftHz:clamp(src.driftHz+(rng()*2-1)*src.spread.driftHz,.02,.12),
    driftDepth:src.driftDepth,
    comp:{...src.comp},
    clipDb:src.clipDb,
    seed
  };
  const on=options.enabled!==false;
  const input=ctx.createGain(),bypass=ctx.createGain(),fx=ctx.createGain(),output=ctx.createGain();
  input.gain.value=1;output.gain.value=1;
  bypass.gain.value=on?0:1;fx.gain.value=on?1:0;
  input.connect(bypass);bypass.connect(output);

  const hp=ctx.createBiquadFilter();hp.type='highpass';hp.frequency.value=p.highpass;hp.Q.value=.71;
  const lp=ctx.createBiquadFilter();lp.type='lowpass';lp.frequency.value=p.lowpass;lp.Q.value=.62;
  const lowShelf=ctx.createBiquadFilter();lowShelf.type='lowshelf';lowShelf.frequency.value=p.lowShelf.hz;lowShelf.gain.value=p.lowShelf.gain;
  const presence=ctx.createBiquadFilter();presence.type='peaking';presence.frequency.value=p.presence.hz;presence.Q.value=p.presence.q;presence.gain.value=p.presence.gain;
  const air=ctx.createBiquadFilter();air.type='highshelf';air.frequency.value=p.air.hz;air.gain.value=p.air.gain;
  input.connect(hp);hp.connect(lp);lp.connect(lowShelf);lowShelf.connect(presence);presence.connect(air);
  let last=air,comp=null;
  if(typeof ctx.createDynamicsCompressor==='function'){
    comp=ctx.createDynamicsCompressor();
    comp.threshold.value=p.comp.threshold;comp.knee.value=p.comp.knee;comp.ratio.value=p.comp.ratio;
    comp.attack.value=p.comp.attack;comp.release.value=p.comp.release;
    last.connect(comp);last=comp;
  }
  const dry=ctx.createGain();dry.gain.value=p.dry;
  const wet=ctx.createGain();wet.gain.value=p.wet;
  const convolver=ctx.createConvolver();
  convolver.normalize=false;
  convolver.buffer=makeRoomIR(ctx,{rt60:p.rt60,predelay:p.predelay,seed:seed+17});
  last.connect(dry);dry.connect(fx);
  last.connect(convolver);convolver.connect(wet);wet.connect(fx);
  const drift=ctx.createGain();drift.gain.value=1;
  fx.connect(drift);drift.connect(output);

  let lfo=null,lfoGain=null;
  if(typeof ctx.createOscillator==='function'&&p.driftDepth>0){
    try{
      lfo=ctx.createOscillator();lfo.frequency.value=p.driftHz;
      lfoGain=ctx.createGain();lfoGain.gain.value=p.driftDepth;
      lfo.connect(lfoGain);lfoGain.connect(drift.gain);
      lfo.start(0);
    }catch{lfo=null;lfoGain=null}
  }

  // The room floor runs for the live output only; a one-off audition context
  // keeps its filters and reverb but must not leave a noise bed running.
  const noise=ctx.createBufferSource();
  const noiseGain=ctx.createGain();
  if(options.live!==false){
    noise.buffer=makeNoiseBuffer(ctx,{seconds:p.noiseSeconds,humDb:p.humDb,noiseDb:p.noiseDb,seed:seed+31});
    noise.loop=true;
    noiseGain.gain.value=on?dbToGain(p.noiseDb):0;
    noise.connect(noiseGain);noiseGain.connect(output);
    try{noise.start(0)}catch{}
  }

  let enabled=on,disposed=false;
  function setEnabled(next){
    next=!!next;
    if(next===enabled||disposed)return;
    enabled=next;
    ramp(bypass.gain,enabled?0:1,ctx);
    ramp(fx.gain,enabled?1:0,ctx);
    ramp(noiseGain.gain,enabled?dbToGain(p.noiseDb):0,ctx);
  }
  function dispose(){
    if(disposed)return;
    disposed=true;
    for(const n of [noise,lfo])try{n?.stop?.()}catch{}
    for(const n of [input,bypass,fx,output,hp,lp,lowShelf,presence,air,comp,dry,convolver,wet,drift,noiseGain,lfoGain])
      try{n?.disconnect?.()}catch{}
  }
  return {input,output,bypass,fx,dry,wet,convolver,noise,noiseGain,drift,lfo,comp,
    filters:{highpass:hp,lowpass:lp,lowShelf,presence,air},params:p,
    get enabled(){return enabled},setEnabled,dispose};
}

// Per-playback level variation (dB). Applied by VoicePlayer when present;
// the tested default without this module stays exactly 1.
function playGain(rng){
  const r=typeof rng==='function'?rng():Math.random();
  return dbToGain((r*2-1)*base.clipDb);
}

const api={profiles,available,create,makeNoiseBuffer,makeRoomIR,playGain,mulberry32,dbToGain};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.VoiceRealism=api;
if(root.VoicePlayer&&typeof root.VoicePlayer==='function'){
  if(!root.VoicePlayer.playGain)root.VoicePlayer.playGain=rng=>
    root.VoicePlayer.outputRoute?.pref?.realism===false?1:playGain(rng);
  // Only auto-computed breaths are jittered (±100 ms). The manual gap slider
  // and the join between a nickname and its recording keep their exact value.
  if(!root.VoicePlayer.breathJitter)root.VoicePlayer.breathJitter=()=>{
    const route=root.VoicePlayer.outputRoute;
    return route?.pref?.realism===false?0:(Math.random()*2-1)*.10;
  };
  // ±0.4% (about ±7 cents) hides bit-identical repeats without changing the
  // speaker's identity. Disabled with the realism switch or when replayed.
  if(!root.VoicePlayer.playRate)root.VoicePlayer.playRate=()=>{
    const route=root.VoicePlayer.outputRoute;
    return route?.pref?.realism===false?1:1+(Math.random()*2-1)*.004;
  };
}
})(globalThis);
