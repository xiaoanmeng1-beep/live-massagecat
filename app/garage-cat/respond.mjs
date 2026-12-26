// The worker gets gesture timing and a mouth level, never comment text or audio.
// Nothing in this module changes the comment route, the TTS queue or the audio graph.
const clamp=x=>Math.max(0,Math.min(1,x));

export function gesture(item) {
  if (!item || item.origin==='idle-cache') return '';
  if (item.type==='join') return 'wave';
  if (item.type==='follow') return 'love';
  const text=String(item.text||'').trim();
  if (!text) return '';
  if (item.intent?.route==='quote'||item.intent?.route==='merged') return 'quote';
  if (/谢谢|感谢|比心|关注了|已关注|点赞|❤️?|💖|💕|👍|🫶/.test(text)) return 'love';
  if (/你好|您好|哈[喽啰罗]|来了|挥手|招手|^嗨|^hi\b|hello|👋/i.test(text)) return 'wave';
  if (/估[个下]?价|多少钱|多少[能可]|什么价|啥价|能卖|能收多少|值多少|报[个下]?价|看[个下]?价/.test(text)) return 'quote';
  if (/哪|怎么|如何|为什么|不懂|纠结|合适|值不值|[吗么嘛？?]/.test(text)) return 'think';
  return 'nod';
}

const sceneMotion={welcome:'wave',quote:'quote',missing:'think',comment:'nod'};

// Keep one latest *visual* reaction during a burst, never a backlog of old gestures.
// Do not snap articulated arms to their neutral rotation when a new question arrives.
export function createReactions() {
  let action='',began=0,pending='',fadeAt=null;
  function cue(next,t) {
    if (!next) return;
    if (!action || t-began>=2.91) {
      action=next;began=t;pending='';fadeAt=null;
    } else if (next!==action || t-began>1.85) {
      pending=next;
      fadeAt??=Math.max(began+.78,t);
    }
  }
  function poseAt(t) {
    const weight=fadeAt===null?1:clamp(1-(t-fadeAt)/.25);
    if (!weight || t-began>=2.91) {
      action=pending;pending='';began=t;fadeAt=null;
      return {action,elapsed:0,weight:1};
    }
    return {action,elapsed:t-began,weight:weight*weight*(3-2*weight)};
  }
  return {cue,poseAt};
}

const pcmCache=new WeakMap();
function pcm(track) {
  if (pcmCache.has(track)) return pcmCache.get(track);
  // The HTMLAudio fallback already owns the bytes. Read ordinary PCM16 or
  // float WAV in place instead of opening a microphone or decoding it again.
  const b=track.bytes;
  if (!b || b.byteLength<44) return null;
  const view=new DataView(b.buffer||b,b.byteOffset||0,b.byteLength);
  let format,channels,rate,bits,block;
  pcmCache.set(track,null);
  for (let i=12;i+8<=view.byteLength;) {
    const id=view.getUint32(i),size=view.getUint32(i+4,true);
    i+=8;
    if (i+size>view.byteLength) break;
    if (id===0x666d7420 && size>=16) {
      format=view.getUint16(i,true);channels=view.getUint16(i+2,true);
      rate=view.getUint32(i+4,true);block=view.getUint16(i+12,true);bits=view.getUint16(i+14,true);
    }
    if (id===0x64617461 && channels && rate && rate<=384000 && block===channels*bits/8
        && ((format===1 && bits===16)||(format===3 && bits===32))) {
      const start=i;
      const pcm={rate,length:Math.floor(size/block),read:(n,c)=>bits===16
        ?view.getInt16(start+n*block+c*2,true)/32768
        :view.getFloat32(start+n*block+c*4,true),channels};
      pcmCache.set(track,pcm);
      return pcm;
    }
    i+=size+(size%2);
  }
  return null;
}

// Sample a 36 ms window on the actual output clock. Only integer sample
// indices and a small bounded number of samples are inspected each frame.
function openness(signal,seconds) {
  if (!signal) return 0;
  const {length,rate,channels,read}=signal;
  const start=Math.max(0,Math.floor((seconds-.012)*rate));
  const end=Math.min(length,Math.ceil((seconds+.024)*rate));
  const step=Math.max(1,Math.floor(rate/12000));
  let sum=0,count=0;
  for (let i=start;i<end;i+=step) {
    for (let c=0;c<Math.min(2,channels);c++) {
      const v=read(i,c);
      sum+=v*v;
      count++;
    }
  }
  const rms=count?Math.sqrt(sum/count):0;
  return Number.isFinite(rms)?Math.sqrt(clamp((rms-.005)/.19)):0;
}

function decodedSignal(track) {
  if (!pcmCache.has(track)) {
    const buffer=track.buffer;
    const samples=Array.from({length:Math.min(buffer.numberOfChannels,2)},(_,i)=>buffer.getChannelData(i));
    pcmCache.set(track,{rate:buffer.sampleRate,length:buffer.length,channels:samples.length,
      read:(n,c)=>samples[c][n]});
  }
  return pcmCache.get(track);
}
export function sampleSpeech(tracks) {
  for (const track of tracks) {
    const {audio,ctx,startedAt}=track;
    if (audio) {
      if (audio.paused||audio.ended||audio.seeking||audio.muted||audio.volume===0||audio.readyState<2) continue;
      return {track,level:openness(pcm(track),audio.currentTime)};
    }
    if (ctx.state!=='running') continue;
    const elapsed=(ctx.getOutputTimestamp?.().contextTime??ctx.currentTime)-startedAt;
    if (elapsed<0 || elapsed>=(track.duration??track.buffer.duration)) continue;
    return {track,level:openness(decodedSignal(track),elapsed+(track.offset||0))};
  }
  return {track:null,level:0};
}

export function createPerformer() {
  let reactions=createReactions(),cue=null,release=null,began=0;
  let lastTrack=null,mouth=0,at=0;
  return {
    reset(){
      reactions=createReactions();cue=release=lastTrack=null;mouth=0;
    },
    // As an assistant the cat never impersonates a speaker. Follow only the
    // latest board phase, with a short release instead of a FIFO of movements.
    assist(t,next){
      if(cue!==next){
        if(cue)release??=t;
        if(!cue||t-release>=.16){
          cue=next;release=null;began=t;
        }
      }else release=null;
      const fade=release==null?1:clamp(1-(t-release)/.16);
      return {t,action:cue?.action||'',elapsed:t-began,weight:fade*fade*(3-2*fade),mouth:0,speaking:false};
    },
    react(item,t) { reactions.cue(gesture(item),t); },
    frame(t,tracks) {
      const {track,level}=sampleSpeech(tracks);
      if (track!==lastTrack) {
        if (track) reactions.cue(sceneMotion[track.scene],t);
        lastTrack=track;
      }
      const dt=Math.max(0,t-at);at=t;
      // Quick attack, softer release for syllables. Close on stop or a real pause.
      const response=level>mouth ? .019 : .038;
      mouth=track?level+(mouth-level)*Math.exp(-dt/response):0;
      if (mouth<.025) mouth=0;
      return {t,...reactions.poseAt(t),mouth,speaking:!!track};
    }
  };
}
