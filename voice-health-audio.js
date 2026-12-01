'use strict';
// Diagnostic evidence only: no playback, speech recognition, or alteration of generated audio.
function inspectWav(b){
 const invalid=reason=>({valid:false,reason});
 if(!Buffer.isBuffer(b)||b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')return invalid('missing');
 const end=b.readUInt32LE(4)+8;if(end!==b.length)return invalid('truncated');
 let fmt=null,data=[];
 for(let i=12;i<end;){
  if(i+8>end)return invalid('truncated');
  const n=b.readUInt32LE(i+4),start=i+8,tag=b.toString('ascii',i,i+4);
  if(n>end-start)return invalid('truncated');
  if(tag==='fmt '){
   if(n<16||fmt)return invalid('format');
   fmt={code:b.readUInt16LE(start),channels:b.readUInt16LE(start+2),rate:b.readUInt32LE(start+4),byteRate:b.readUInt32LE(start+8),align:b.readUInt16LE(start+12),bits:b.readUInt16LE(start+14)};
  }else if(tag==='data')data.push({start,size:n});
  i=start+n+(n%2);if(i>end)return invalid('truncated');
 }
 if(!fmt||!data.length)return invalid('format');
 const {code,channels,rate,byteRate,align,bits}=fmt,bytes=bits/8;
 if(!(code===1&&[8,16,24,32].includes(bits)||code===3&&[32,64].includes(bits))||!channels||channels>8||rate<8000||rate>192000||align!==channels*bytes||byteRate!==rate*align)return invalid('format');
 let size=0,peak=0,energy=0,count=0;
 for(const d of data){
  if(d.size%align)return invalid('truncated');size+=d.size;
  for(let i=d.start;i<d.start+d.size;i+=bytes){
   const x=code===3?(bits===32?b.readFloatLE(i):b.readDoubleLE(i)):bits===8?(b[i]-128)/128:b.readIntLE(i,bytes)/(2**(bits-1));
   if(!Number.isFinite(x))return invalid('invalid-samples');
   peak=Math.max(peak,Math.abs(x));energy+=x*x;count++;
  }
 }
 const seconds=size/byteRate;
 if(!count||seconds<=0)return invalid('empty');
 // Match the native engine's existing silence threshold, not a new voice-selection rule.
 if(peak<.0001)return {valid:false,reason:'silent',seconds};
 return {valid:true,seconds,peak,rms:Math.sqrt(energy/count)};
}
module.exports={inspectWav};
