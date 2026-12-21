'use strict';
// Local mono PCM only. The unmodified WAV remains the fallback for every
// unsupported format, ambiguous phrase boundary, or failed pitch check.
const {phrases}=require('./delivery');
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
function smooth(x){x=clamp(x,0,1);return x*x*(3-2*x)}
const st=(a,b)=>12*Math.log2(b/a);
function median(v){
  if(!v.length)return 0;
  v.sort((a,b)=>a-b);
  return (v[(v.length-1)>>1]+v[v.length>>1])/2;
}
function pcm(wav){
  if(!Buffer.isBuffer(wav)||wav.length<44||wav.byteOffset%2||wav.length%2||
     wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,16)!=='WAVEfmt '||
     wav.readUInt32LE(4)!==wav.length-8||wav.readUInt32LE(16)!==16||
     wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==1||wav.readUInt16LE(34)!==16||
     wav.toString('ascii',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44)return null;
  const rate=wav.readUInt32LE(24);
  if(![16000,22050,24000,32000,44100,48000].includes(rate))return null;
  return {rate,x:new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2)};
}

// New takes only, after the unmodified signal has passed the voice checks.
// Match the stock narration (~-19 dBFS RMS) without riding individual words.
// Peak headroom takes precedence over the target. Never turn quiet padding
// into a gain cue or change the original bytes of a reference or stored clip.
function levelQuietSpeech(wav){
  const audio=pcm(wav);
  if(!audio)return wav;
  const {x}=audio;
  let peak=0,power=0;
  for(let i=0;i<x.length;i++){
    peak=Math.max(peak,Math.abs(x[i]));
    power+=x[i]*x[i];
  }
  if(!peak)return wav;
  const rms=Math.sqrt(power/x.length);
  const gain=Math.min(32768*10**(-19/20)/rms,32768*10**(-1.5/20)/peak);
  if(gain<=1)return wav;
  const out=Buffer.from(wav);
  const y=new Int16Array(out.buffer,out.byteOffset+44,x.length);
  for(let i=0;i<x.length;i++)y[i]=Math.round(x[i]*gain);
  return out;
}

// Match punctuation to actual quiet spans, not estimated syllable timestamps.
// When uncertain, only the last clause can safely be located.
function locate(x,rate,parts){
  const env=[];
  let peak=0;
  for(let j=0;j<Math.floor(x.length*100/rate);j++){
    const a=Math.round(j*rate/100),b=Math.round((j+1)*rate/100);
    let ss=0;
    for(let i=a;i<b;i++)ss+=x[i]*x[i];
    const rms=Math.sqrt(ss/(b-a));
    env.push(rms);peak=Math.max(peak,rms);
  }
  const gaps=[],threshold=Math.max(98,peak*.03);
  for(let j=0;j<env.length;){
    if(env[j]>=threshold){j++;continue}
    const start=j;
    while(j<env.length&&env[j]<threshold)j++;
    if(start>=18&&j<env.length-18&&j-start>=17)gaps.push([start/100,j/100]);
  }
  let aligned=gaps.length===parts.length-1;
  const bounds=aligned?parts.map((p,i)=>{
    const a=i?gaps[i-1][1]:0, b=gaps[i]?.[0]??x.length/rate;
    const speed=p.length/(b-a);
    if(b-a<.28||speed<1.4||speed>10.5)aligned=false;
    return {lower:p.lower,limit:gaps[i]?(b+gaps[i][1])/2:x.length/rate,start:a};
  }):[];
  return {peak,bounds:aligned?bounds:[{lower:parts.at(-1)?.lower,limit:x.length/rate,start:0}]};
}

// Normalised cross-correlation and squared-difference periodicity at 5 ms
// intervals. Analyse only the end of the phrase and keep synthesis at full rate.
function track(x,rate,limit,peak,female){
  const stride=Math.max(1,Math.round(rate/8000)),hz=rate/stride;
  const lo=Math.floor(hz/(female?480:350)),hi=Math.ceil(hz/(female?115:70));
  const origin=Math.max(0,Math.floor((limit-1.25)*rate));
  const signal=new Float64Array(Math.floor((Math.min(x.length,limit*rate)-origin)/stride));
  for(let i=0;i<signal.length;i++){
    let sum=0;
    for(let j=0;j<stride;j++)sum+=x[origin+i*stride+j];
    signal[i]=sum/stride;
  }
  const len=2*hi,ac=new Float64Array(hi+2),diff=new Float64Array(hi+2),frames=[];
  for(let k=len;k+len<signal.length;k+=Math.round(.005*hz)){
    const pos=origin+k*stride;
    let energy=0;
    for(let j=k-hi;j<k+hi;j++)energy+=signal[j]*signal[j];
    if(energy<len*(peak*.063)**2)continue;
    let sum=0;
    for(let lag=1;lag<=hi+1;lag++){
      const offset=k-hi-(lag>>1);
      let aa=0,bb=0,ab=0;
      for(let j=offset;j<offset+len;j++){
        const a=signal[j],b=signal[j+lag];
        aa+=a*a;bb+=b*b;ab+=a*b;
      }
      const d=aa+bb-2*ab;sum+=d;
      ac[lag]=ab/Math.sqrt(aa*bb+1);
      diff[lag]=1-lag*d/(sum+1);
    }
    function best(arr,min){
      let idx=0,score=min;
      for(let j=lo;j<=hi;j++){
        if(arr[j]<arr[j-1]||arr[j]<arr[j+1])continue;
        const value=arr[j]-.055*Math.log2(j/lo);
        if(value>score){score=value;idx=j}
      }
      if(!idx)return 0;
      const d=2*arr[idx]-arr[idx-1]-arr[idx+1];
      return hz/(idx+(d>0?(arr[idx+1]-arr[idx-1])/(2*d):0));
    }
    const f=best(ac,.43),g=best(diff,.47);
    if(f&&g&&Math.abs(st(f,g))<.85)frames.push({pos,f,g});
  }
  return frames;
}
function measure(frames,rate,end){
  if(end==null){
    let i=frames.length-1;
    while(i>=0){
      const last=frames[i].pos;
      while(i>0&&frames[i].pos-frames[i-1].pos<.055*rate)i--;
      if(last-frames[i].pos>.072*rate){end=last;break}
      i--;
    }
  }
  if(end==null)return null;
  const window=frames.filter(p=>p.pos>=end-.26*rate&&p.pos<=end);
  if(window.length<31||window.some((p,i)=>i&&p.pos-window[i-1].pos>.05*rate))return null;
  function band(t1,t2){
    const span=window.filter(p=>p.pos>=end-t1*rate&&p.pos<=end-t2*rate);
    return span.length>=4?[median(span.map(p=>p.f)),median(span.map(p=>p.g))]:null;
  }
  const a=band(.205,.148),b=band(.067,.018);
  if(!a||!b)return null;
  // Reject a pitch tracker jumping harmonics or crossing an unvoiced
  // consonant. A last-moment octave switch is not a rising intonation.
  if(window.some((p,i)=>i&&p.pos>end-.20*rate&&Math.abs(st(window[i-1].f,p.f))>4))return null;
  const tail=band(.025,0);
  if(!tail||Math.abs(st(b[0],tail[0]))>2.25)return null;
  const change=a.map((v,i)=>st(v,b[i]));
  return {end,window,anchor:a[0],last:b[0],change};
}

// Pitch-synchronous overlap-add: relocate complete vocal cycles, not words.
// No time stretch, no silence inserted, no resampling of the formants.
function render(x,rate,m,amount){
  const {end,window,anchor}=m;
  const start=Math.max(end-.234*rate,window[0].pos);
  const lo=Math.max(0,Math.round(start-.04*rate)),hi=Math.min(x.length,Math.round(end+.083*rate));
  const pitch=at=>{
    const j=window.findIndex(p=>p.pos>=at);
    if(j<=0)return window[j===0?0:window.length-1].f;
    const a=window[j-1],b=window[j];
    return a.f+(b.f-a.f)*(at-a.pos)/(b.pos-a.pos);
  };
  const marks=[];
  // Anchor on a strong excitation, then track the same phase across cycles.
  const period=rate/pitch(start);
  let pivot=Math.round(start);
  for(let i=pivot+1;i<start+period;i++)if(Math.abs(x[i])>Math.abs(x[pivot]))pivot=i;
  if(!x[pivot])return null;
  for(const sign of [-1,1]){
    let mark=pivot;
    while(sign===1?mark<hi:mark>lo){
      const step=rate/pitch(mark),target=mark+sign*step,half=Math.round(step*.45);
      let next=Math.round(target),best=-Infinity;
      for(let j=Math.ceil(target-step*.18);j<=target+step*.18;j++){
        if(j<half||j+half>=x.length||mark<half||mark+half>=x.length)continue;
        // Compare entire pulses so a louder harmonic doesn't move the
        // next mark to a different phase and introduce a buzz.
        let aa=0,bb=0,ab=0;
        for(let k=-half;k<=half;k+=2){
          const a=x[mark+k],b=x[j+k];aa+=a*a;bb+=b*b;ab+=a*b;
        }
        const score=ab/Math.sqrt(aa*bb+1)-.14*((j-target)/(step*.18))**2;
        if(score>best){best=score;next=j}
      }
      marks.push(next);mark=next;
    }
  }
  marks.push(pivot);marks.sort((a,b)=>a-b);
  const sum=new Float64Array(hi-lo),weight=new Float64Array(hi-lo);
  let i=0;
  for(let at=marks[0];at<hi+period;){
    while(i+1<marks.length&&at>(marks[i]+marks[i+1])/2)i++;
    const center=marks[i],f=pitch(at),time=(at-start)/rate;
    const target=anchor*2**(-amount*smooth((time-.052)/.162)/12);
    const shift=clamp(smooth(time/.082)*st(f,target),-6.8,1.65);
    const effective=f*2**(shift/12),radius=Math.ceil(Math.max(rate/f,rate/effective));
    const out=Math.round(at);
    for(let j=Math.max(-radius,lo-out,-center);j<=Math.min(radius,hi-out-1,x.length-center-1);j++){
      const w=.5+.5*Math.cos(Math.PI*j/radius);
      sum[out+j-lo]+=w*x[center+j];weight[out+j-lo]+=w;
    }
    at=time<=0&&i+1<marks.length?marks[i+1]:at+rate/effective;
  }
  // Match the local energy of the old cycles. Limit the gain so a breath
  // or a trailing noise floor never gets boosted like speech.
  const y=x.slice(),power=new Float64Array(hi-lo+1),synthPower=new Float64Array(hi-lo+1);
  for(let j=0;j<sum.length;j++){
    sum[j]=weight[j]<.001?x[lo+j]:sum[j]/weight[j];
    power[j+1]=power[j]+x[lo+j]**2;
    synthPower[j+1]=synthPower[j]+sum[j]**2;
  }
  const halfWindow=Math.round(rate*.018);
  for(let j=lo;j<hi;j++){
    const mix=smooth(((j-start)/rate+.04)/.03)*smooth(((end-j)/rate+.083)/.046);
    const a=Math.max(0,j-lo-halfWindow),b=Math.min(hi-lo,j-lo+halfWindow);
    const gain=clamp(Math.sqrt((power[b]-power[a]+1)/(synthPower[b]-synthPower[a]+1)),.85,1.17);
    const sample=x[j]*(1-mix)+mix*sum[j-lo]*gain;
    if(!Number.isFinite(sample)||Math.abs(sample)>32766)return null;
    y[j]=Math.round(sample);
  }
  return {y,lo,hi};
}

function settle(wav,parts,female){
  const changes=[],audio=pcm(wav);
  if(!audio||!parts.some(p=>p.lower))return {wav,changes};
  const {x,rate}=audio,{peak,bounds}=locate(x,rate,parts);
  let out=wav;
  for(const boundary of bounds){
    if(!boundary.lower)continue;
    const {limit,start}=boundary;
    const m=measure(track(x,rate,limit,peak,female),rate);
    if(!m||m.end/rate<start+.26||m.change.some(n=>n<.5||n>8))continue;
    for(const amount of [.65,1.45]){
      const trial=render(x,rate,m,amount);
      if(!trial)break;
      const {y,lo,hi}=trial;
      const after=measure(track(y,rate,limit,peak,female),rate,m.end);
      if(!after||after.change.some(n=>n>-.3||n< -3)||Math.abs(st(m.anchor,after.anchor))>.9)continue;
      if(out===wav)out=Buffer.from(wav);
      out.set(new Uint8Array(y.buffer,lo*2,(hi-lo)*2),44+lo*2);
      changes.push({amount,lo,hi,anchor:m.anchor,before:m.last,after:after.last});
      break;
    }
  }
  return {wav:out,changes};
}
module.exports={settle,levelQuietSpeech};
