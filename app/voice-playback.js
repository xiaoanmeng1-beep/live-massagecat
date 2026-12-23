// A single output channel shared by auditions and broadcasts; late file reads
// cannot resurrect a clip after stop, preview, disconnect or scene changes.
(function(root){
class VoicePlayer{
  constructor({load,play,report,now=Date.now,rng=Math.random}){
    Object.assign(this,{load,play,report,now,rng,auto:false,room:'',queue:[],last:{},rotation:{},token:0});
  }
  update(state){
    this.library=state;
    if(this.current?.scene && !state.scenes[this.current.scene]?.enabled)this.stop();
  }
  stop(clear=true){
    this.token++;
    const handoff=!clear&&['intro','welcome'].includes(this.current?.scene);
    this.cleanup?.(handoff);this.cleanup=null;this.current=null;if(clear)this.queue=[];this.report('');
  }
  setAuto(on){this.auto=on;this.stop();this.last={};this.introAt=this.now()+120000}
  live(room){if(this.room===room)return;this.room=room;if(!this.current?.preview)this.stop();this.queue=[];this.last={};this.introAt=this.now()+120000}
  pick(scene){
    const s=this.library.scenes[scene],ids=s.rows.map(r=>r.id);
    if(!ids.length)return;
    let r=this.rotation[scene],key=s.mode+ids.join('|');
    if(!r||r.key!==key)r=this.rotation[scene]={key,pos:0,bag:[],last:null};
    let id;
    if(s.mode==='random'){
      if(!r.bag.length){r.bag=ids.slice();
        for(let i=r.bag.length-1;i>0;i--){const j=Math.floor(this.rng()*(i+1));[r.bag[i],r.bag[j]]=[r.bag[j],r.bag[i]]}
        const end=r.bag.length-1;if(end>0 && r.bag[end]===r.last)[r.bag[0],r.bag[end]]=[r.bag[end],r.bag[0]];
      }
      id=r.bag.pop();
    }else id=ids[r.pos++%ids.length];
    r.last=id;return s.rows.find(x=>x.id===id);
  }
  cue(scene,room){
    const s=this.library?.scenes[scene],now=this.now();
    if(!this.auto||!this.room||room!==this.room||!s?.enabled||!s.rows.length)return;
    if(scene==='intro'&&(this.current||this.queue.length))return;
    const cooldown={welcome:30000,missing:15000,intro:120000,quote:0}[scene];
    if(now-(this.last[scene]??-Infinity)<cooldown)return;
    this.queue=this.queue.filter(x=>x.scene!==scene && x.until>now); // only newest outstanding cue of each kind
    this.queue.push({scene,until:now+({quote:20000,missing:10000,welcome:8000,intro:2000}[scene])});
    this.last[scene]=now;this.drain();
  }
  tick(){if(this.auto&&this.room&&this.now()>=this.introAt&&!this.current&&!this.queue.length){
    this.introAt=this.now()+120000;this.cue('intro',this.room)}}
  drain(){
    if(!this.auto||!this.room||this.current)return;
    const priority=['quote','missing','welcome','intro'];
    this.queue=this.queue.filter(x=>x.until>this.now()&&this.library?.scenes[x.scene]?.enabled)
      .sort((a,b)=>priority.indexOf(a.scene)-priority.indexOf(b.scene));
    while(this.queue.length){const {scene}=this.queue.shift(),item=this.pick(scene);
      if(item){void this.start(item,{scene});break}}
  }
  preview(item){this.stop();return this.start(item,{preview:true})}
  async start(item,tag,preloaded){
    const t=++this.token;this.current={...tag,clip:item.clip};
    const done=err=>{
      if(t!==this.token)return;
      this.playbackFinished?.(tag,err);
      this.stop(false);
      if(err){
        this.report('播放失败：'+err);
        if(tag.scene==='intro'||tag.scene==='welcome')this.trace?.({scene:tag.scene,stage:'播放失败'});
      }
      // Only this end event, never a later timer tick, can resume the next clip immediately.
      this.drain(err?undefined:tag.scene);
    };
    try{
      const bytes=await (preloaded??this.load(item.clip,item));if(t!==this.token)return;
      this.report((tag.preview?'试听：':'自动播报：')+item.text);
      this.cleanup=this.play(bytes,done,tag);
    }catch(err){done(err.message)}
  }
}
// Read-only tap for the public board. No second decoder, playback node or audio
// device. A fading clip and its scheduled successor may overlap in this set.
const broadcasts=new Set();
function track(scene,clock){
  if(!scene)return;
  const output={scene,...clock};
  broadcasts.add(output);
  return ()=>broadcasts.delete(output);
}
VoicePlayer.broadcasts=()=>broadcasts.values();
let htmlUntil=0;
const mediaClock={get currentTime(){return performance.now()/1000}};
function markEnd(flow,scene,ctx,end){
  if(flow)flow.clock.last={ctx,end,scene,gender:flow.gender,group:flow.group,nameOnly:flow.nameOnly};
}
function markCut(flow){
  // A priority handoff keeps its own short fade. Don't charge it the manual
  // pause of the preceding clip. Automatic playback retains its own cadence.
  if(flow?.clock.last)flow.clock.last.interrupted=true;
}
function htmlWait(flow){
  const prior=flow?.clock.last;
  const gap=flow&&flow.enabled!==false&&prior?1000*(prior.end+breath(prior,flow)-prior.ctx.currentTime):0;
  return Math.max(gap,htmlUntil-performance.now());
}
function playElement(audio,scene,stopped,failed){
  const start=()=>{if(!stopped())return audio.play()};
  const pending=VoicePlayer.outputRoute?.element(audio,!!scene);
  (pending?pending.then(start):start())?.catch(e=>{if(!stopped())failed(e.message)});
}
function htmlWav(bytes,done,onPlaying,scene,flow){
  const url=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})),audio=new Audio(url);
  let stopped=false,untrack;
  audio.onplaying=()=>{audio.onplaying=null;untrack=track(scene,{audio,bytes});onPlaying?.()};
  audio.onended=()=>{untrack?.();markEnd(flow,scene,mediaClock,mediaClock.currentTime);done()};audio.onerror=()=>{untrack?.();done('请确认 WAV 文件可播放')};
  const play=()=>playElement(audio,scene,()=>stopped,error=>{untrack?.();done(error)});
  const wait=htmlWait(flow),start=wait>0?setTimeout(play,wait):null;
  if(!start)play();
  return ()=>{
    if(stopped)return;
    stopped=true;untrack?.();clearTimeout(start);audio.onplaying=audio.onended=audio.onerror=null;
    const release=()=>{audio.pause();VoicePlayer.outputRoute?.release(audio);audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url)};
    if(audio.ended||audio.paused||!audio.currentTime){release();return}
    markCut(flow);
    const level=audio.volume,until=htmlUntil=performance.now()+45;
    const fade=()=>{
      const left=Math.max(0,until-performance.now());
      audio.volume=level*left/45;
      if(left)setTimeout(fade,5);else release();
    };
    fade();
  };
}
// Prefer a breath in the outgoing stock clip. Never wait for a full sentence.
function handoffOffset(buffer,elapsed,live){
  const rate=buffer.sampleRate;
  if(!rate||!buffer.getChannelData)return 0;
  const pcm=buffer.getChannelData(0),step=Math.max(1,Math.round(rate*.01));
  const from=Math.floor(elapsed*rate),until=Math.min(pcm.length,from+Math.round(rate*(live ? .32 : .24)));
  let quiet=0,best=Infinity,delay=0,previous=Infinity;
  for(let i=from;i+step<=until;i+=step){
    let sum=0;
    for(let j=i;j<i+step;j++)sum+=pcm[j]*pcm[j];
    const energy=sum/step;
    quiet=energy<0.0001?quiet+1:0;
    if(quiet===2)return Math.max(0,(i+step-from)/rate-(live ? .023 : .045));
    // If there is no complete breath, favour the quietest two frames
    // over chopping a loud vowel. Don't delay for an equally loud patch.
    const pair=energy+previous;
    if(live&&pair<best&&pair<.0032){best=pair;delay=(i-from)/rate-.023}
    previous=energy;
  }
  return Math.max(0,delay);
}
// Only the live transport uses this view. Leave the original PCM, generated
// takes, saved recordings, auditions and all pauses *inside* a sentence alone.
function inspect(buffer){
  const {sampleRate:rate,duration}=buffer;
  const raw={offset:0,duration,lead:0,tail:0,level:1};
  if(!rate||!buffer.getChannelData||duration<.22)return raw;
  const channels=Array.from({length:buffer.numberOfChannels||1},(_,i)=>buffer.getChannelData(i));
  const step=Math.max(1,Math.round(rate*.01)),n=channels[0].length;
  let first=n,last=0,peak=0,total=0,count=0;
  for(let i=0;i<n;i+=step){
    const end=Math.min(n,i+step);
    let sum=0;
    for(const pcm of channels)for(let j=i;j<end;j++){
      const v=pcm[j];sum+=v*v;peak=Math.max(peak,Math.abs(v));
    }
    const power=sum/((end-i)*channels.length);
    if(power>.0025**2){first=Math.min(first,i);last=end}
    if(power>.018**2){total+=power;count++}
  }
  // No reliable speech: never amplify a quiet noise floor or cut a short sound.
  if(count<6||last-first<rate*.12||!Number.isFinite(total))return raw;
  const head=first/rate,finish=Math.max(0,duration-last/rate);
  const offset=Math.max(0,head-.07),trim=Math.max(0,finish-.10);
  // A single small gain correction per clip, not AGC pumping between syllables.
  const level=Math.min(Math.max(.71,.115/Math.sqrt(total/count)),1.41,Math.max(1,.96/peak));
  return {offset,duration:duration-offset-trim,lead:head-offset,tail:finish-trim,level};
}
function breath(a,b){
  // A nickname and its recording are one utterance, even when the WAV
  // formats force two Web Audio sources. Only separate turns use the slider.
  if((a.nameOnly&&b.scene==='welcome')||b.join)return .14;
  if(Number.isFinite(b.gapMs))return a.interrupted?0:b.gapMs/1000;
  let gap;
  if(a.gender&&b.gender&&a.gender!==b.gender)gap=.57;
  else if(a.group&&a.group===b.group&&a.scene==='intro'&&b.scene==='intro')gap=.30;
  else if(b.afterQuote)gap=.31;
  else if(a.scene==='quote'&&b.scene==='quote')gap=.36;
  else if(a.scene==='comment'||b.scene==='comment')gap=.45;
  else gap=.48;
  // Optional small human-timing variation from the realism layer. A manual
  // slider value is never changed; without the hook the base stays exact.
  const jitter=VoicePlayer.breathJitter;
  if(typeof jitter==='function'){
    const delta=Number(jitter(a,b));
    if(Number.isFinite(delta))gap=Math.max(.12,gap+delta);
  }
  return gap;
}
// All live clips share the same clock and decoding cache. Keep auditions
// on their own context so a broadcast sink can never inherit a preview.
let output,previewOutput,decoded;
const handoffs=new WeakMap();
function device(preview=false){
  if(preview&&VoicePlayer.outputRoute){
    if(!previewOutput||previewOutput.state==='closed')previewOutput=new root.AudioContext({latencyHint:'playback'});
    return previewOutput;
  }
  if(!output||output.state==='closed'){
    output=new root.AudioContext({latencyHint:'playback'});decoded=new WeakMap();
  }
  return output;
}
async function decode(ctx,bytes,live){
  const data=bytes instanceof ArrayBuffer?bytes.slice(0):
    new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength).slice().buffer;
  const buffer=await ctx.decodeAudioData(data);
  return {buffer,...(live?inspect(buffer):{offset:0,duration:buffer.duration,level:1,lead:0,tail:0})};
}
function prepared(ctx,bytes){
  // The queue owns the keys. Removing a ticket also releases its decoded copy.
  const cache=decoded;
  if(cache.has(bytes))return cache.get(bytes);
  const job=decode(ctx,bytes,true);
  cache.set(bytes,job);
  job.catch(()=>cache.delete(bytes));
  return job;
}
const pairs=new WeakMap();
function pair(prefix,body){
  let halves=pairs.get(body);
  if(!halves){halves=new WeakMap();pairs.set(body,halves)}
  if(!halves.has(prefix))halves.set(prefix,VoicePlayer.joinWav(prefix,body));
  return halves.get(prefix);
}
// Decode only. No source, output, playback receipt, avatar or device resume.
VoicePlayer.primeWav=async function(bytes,prefix){
  if(!root.AudioContext)return;
  const ctx=device(),joined=prefix&&pair(prefix,bytes);
  if(prefix&&!joined)await prepared(ctx,prefix);
  const clip=await prepared(ctx,joined||bytes);
  return Math.round(1000*clip.duration);
};
VoicePlayer.playWav=function(bytes,done,onPlaying,scene,flow){
  let ctx;
  try{ctx=device(!scene)}catch{return htmlWav(bytes,done,onPlaying,scene,flow)}
  const nextStart=()=>handoffs.get(ctx)||0;
  const smooth=flow&&flow.enabled!==false;
  let stopped=false,ended=false,src,gain,fallback,startedAt,attack,end,release,notify,untrack,rate=1;
  let clip;
  function dispose(){untrack?.();clearTimeout(notify);if(src)src.onended=null;src?.disconnect();gain?.disconnect()}
  function stop(handoff=false){
    if(stopped)return;
    stopped=true;clearTimeout(notify);
    if(fallback){fallback();return}
    if(ended||!src)return;
    const now=ctx.currentTime;
    if(now<=startedAt||now>=end){src.stop();dispose();return}
    markCut(flow);
    const offset=handoff?handoffOffset(src.buffer,(now-startedAt)*rate+clip.offset,!!smooth):0;
    const cut=now+Math.max(.008,offset),until=Math.min(end,cut+.045);
    handoffs.set(ctx,Math.max(nextStart(),until+(handoff&&smooth ? .075 : 0)));
    if(until>=end)return; // The scheduled natural release is already close.
    const g=gain.gain;
    if(g.cancelAndHoldAtTime)g.cancelAndHoldAtTime(cut);
    else{
      const level=clip.level*Math.min(1,(cut-startedAt)/attack,(end-cut)/release);
      g.cancelScheduledValues(cut);
      if(cut<=startedAt+attack)g.linearRampToValueAtTime(level,cut);
      else g.setValueAtTime(level,cut);
    }
    g.linearRampToValueAtTime(0,until);
    src.stop(until+.004); // release the node only after its gain reaches zero
  }
  (async()=>{
    let destination;
    [clip,,destination]=await Promise.all([smooth?prepared(ctx,bytes):decode(ctx,bytes,false),
      ctx.state==='running'?null:ctx.resume(),VoicePlayer.outputRoute?.context(ctx,!!scene)]);
    if(stopped)return;
    const {buffer,duration,offset,lead,tail}=clip;
    // Optional per-playback level variation supplied by the realism chain;
    // absent (tests/older runtimes), this is exactly the original level.
    const level=clip.level*(VoicePlayer.playGain?.()||1);
    // Optional tiny per-play speed/pitch variation from the realism layer;
    // without the hook this is exactly 1 and every existing timing is intact.
    rate=Math.max(.97,Math.min(1.03,Number(VoicePlayer.playRate?.())||1));
    const playDuration=duration/rate;
    if(!buffer.duration||ctx.state!=='running')throw Error('播放设备未就绪');
    src=ctx.createBufferSource();gain=ctx.createGain();src.buffer=buffer;
    if(rate!==1&&src.playbackRate)src.playbackRate.value=rate;
    src.connect(gain);gain.connect(destination||ctx.destination);
    startedAt=Math.max(nextStart(),ctx.currentTime+Math.max(.012,(htmlUntil-performance.now())/1000));
    const prior=flow?.clock.last;
    // Count remaining padding and elapsed load time as part of the pause.
    if(smooth&&prior){
      const endOnClock=prior.ctx===ctx?prior.end:ctx.currentTime+(prior.end-prior.ctx.currentTime);
      startedAt=Math.max(startedAt,endOnClock+breath(prior,flow)-lead);
    }
    end=startedAt+playDuration;
    attack=Math.min(.012,playDuration/4);release=Math.min(.030,playDuration/4);
    const g=gain.gain;
    g.setValueAtTime(0,startedAt);g.linearRampToValueAtTime(level,startedAt+attack);
    g.setValueAtTime(level,end-release);g.linearRampToValueAtTime(0,end);
    src.onended=()=>{
      ended=true;dispose();
      if(stopped)return;
      markEnd(flow,scene,ctx,end-tail/rate);
      done();
    };
    if(smooth){
      src.start(startedAt,offset,duration);
      flow.unheard=()=>ctx.currentTime<startedAt;
    }else src.start(startedAt);
    untrack=track(scene,{ctx,buffer,startedAt,offset,duration});
    if(onPlaying)notify=setTimeout(()=>{if(!stopped&&!ended)onPlaying()},Math.max(0,(startedAt-ctx.currentTime)*1000));
  })().catch(()=>{
    dispose();src=null;
    if(!stopped){
      htmlUntil=Math.max(htmlUntil,performance.now()+1000*(nextStart()-ctx.currentTime));
      fallback=htmlWav(bytes,done,onPlaying,scene,flow);
    }
  });
  return stop;
};
// Join generated mono PCM in memory. Keep source files untouched;
// the nickname can be 24 kHz on Windows and the recorded body 48 kHz.
VoicePlayer.joinWav=function(prefix,body){
  function pcm(bytes){
    if(!bytes?.buffer||bytes.byteLength<44)return null;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(view.getUint32(0)!==0x52494646||view.getUint32(8)!==0x57415645||
       view.getUint32(12)!==0x666d7420||view.getUint32(16,true)!==16||
       view.getUint16(20,true)!==1||view.getUint16(22,true)!==1||view.getUint16(34,true)!==16||
       view.getUint32(36)!==0x64617461||view.getUint32(40,true)!==bytes.byteLength-44||
       bytes.byteLength%2||bytes.byteOffset%2)return null;
    const rate=view.getUint32(24,true);
    if(rate<8000||rate>96000)return null;
    return {rate,data:new Int16Array(bytes.buffer,bytes.byteOffset+44,(bytes.byteLength-44)/2)};
  }
  const a=pcm(prefix),b=pcm(body);
  if(!a||!b||!a.data.length||!b.data.length||a.rate>b.rate)return null;
  // Trim only quiet padding at the join. Don't cut a consonant or the
  // nickname's final syllable; keep ~140 ms of breathing room in total.
  let end=a.data.length,start=0;
  while(end&&Math.abs(a.data[end-1])<100)end--;
  while(start<b.data.length&&Math.abs(b.data[start])<100)start++;
  if(!end||start===b.data.length)return null;
  const keep=Math.min(a.data.length,end+Math.round(.07*a.rate));
  const skip=Math.max(0,start-Math.round(.07*b.rate));
  const gap=Math.max(0,Math.round((.14-(keep-end)/a.rate)*b.rate)-(start-skip));
  const n=Math.round(keep*b.rate/a.rate);
  const bytes=new Uint8Array(44+2*(n+gap+b.data.length-skip));
  bytes.set(body.subarray(0,44));
  const header=new DataView(bytes.buffer),samples=new Int16Array(bytes.buffer,44);
  header.setUint32(4,bytes.length-8,true);header.setUint32(40,bytes.length-44,true);
  for(let i=0;i<n;i++){
    const pos=i*a.rate/b.rate,j=Math.floor(pos);
    samples[i]=Math.round(a.data[j]+(pos-j)*(a.data[Math.min(j+1,keep-1)]-a.data[j]));
  }
  samples.set(b.data.subarray(skip),n+gap);
  // Feather only the edges of the internal join, including recordings with
  // no silence at either end. The original WAV is never written back.
  const fade=Math.min(Math.round(.004*b.rate),n,b.data.length-skip);
  for(let i=0;i<fade;i++){
    samples[n-1-i]=Math.round(samples[n-1-i]*i/fade);
    samples[n+gap+i]=Math.round(samples[n+gap+i]*i/fade);
  }
  return bytes;
};
// Imported recordings can have other WAV layouts. Keep them in one slot
// and preload both halves when a lossless PCM join isn't available.
VoicePlayer.playWavPair=function(prefix,body,done,onPlaying,scene,flow){
  const joined=flow&&flow.enabled!==false?pair(prefix,body):VoicePlayer.joinWav(prefix,body);
  if(joined)return VoicePlayer.playWav(joined,done,onPlaying,scene,flow);
  if(root.AudioContext){
    let cancelled=false;
    let stop=VoicePlayer.playWav(prefix,err=>{
      if(cancelled)return;
      if(err){done(err);return}
      stop();stop=VoicePlayer.playWav(body,done,undefined,scene,flow&&{...flow,join:true});
    },onPlaying,scene,flow);
    return handoff=>{cancelled=true;stop(handoff)};
  }
  const parts=[];let stopped=false,index=0,untrack,start;
  function dispose(){
    if(stopped)return;stopped=true;clearTimeout(start);untrack?.();
    for(const {audio,url} of parts){audio.onplaying=audio.onended=audio.onerror=null;audio.pause();VoicePlayer.outputRoute?.release(audio);audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url)}
  }
  function finish(error){if(!stopped){if(!error)markEnd(flow,scene,mediaClock,mediaClock.currentTime);dispose();done(error)}}
  function play(i){if(!stopped){index=i;playElement(parts[i].audio,scene,()=>stopped,finish)}}
  try{
    for(const bytes of [prefix,body]){
      const audio=new Audio(),url=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})),i=parts.length;
      parts.push({audio,url});audio.preload='auto';audio.onerror=()=>finish('WAV 播放失败');
      audio.onplaying=()=>{audio.onplaying=null;untrack=track(scene,{audio,bytes});if(i===0)onPlaying?.()};
      audio.onended=()=>{if(!stopped&&index===i){untrack?.();if(i===0)play(1);else finish()}};
      audio.src=url;audio.load();
    }
    const wait=htmlWait(flow);
    if(wait>0)start=setTimeout(()=>play(0),wait);else play(0);
  }catch(e){dispose();throw e}
  return ()=>{
    if(!stopped&&parts[index].audio.currentTime>0)markCut(flow);
    dispose();
  };
};
if(typeof module!=='undefined'&&module.exports)module.exports=VoicePlayer;else root.VoicePlayer=VoicePlayer;
})(globalThis);
