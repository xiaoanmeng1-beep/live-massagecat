'use strict';
const {createHash}=require('node:crypto');
const sha=data=>createHash('sha256').update(data).digest('hex');

// Match reference_cache.reference_excerpt on Mac, including files with LIST,
// JUNK or other padded RIFF chunks. This only operates on a known PCM source.
function excerpt(wav,window){
  const [digest,rate,start,stop]=window;
  if(!Buffer.isBuffer(wav)||sha(wav)!==digest||wav.toString('ascii',0,4)!=='RIFF'||
     wav.toString('ascii',8,12)!=='WAVE')throw Error('男声参考片段与原录音不匹配');
  const end=8+wav.readUInt32LE(4);
  if(end>wav.length||![rate,start,stop].every(Number.isSafeInteger)||rate!==24000||
     start<0||stop<=start)throw Error('男声参考片段范围有误');
  let fmt,pcm;
  for(let pos=12;pos+8<=end;){
    const id=wav.toString('ascii',pos,pos+4),n=wav.readUInt32LE(pos+4),from=pos+8;
    if(from+n>end)throw Error('男声参考录音不完整');
    if(id==='fmt ')fmt=wav.subarray(from,from+n);
    if(id==='data'){pcm=wav.subarray(from,from+n);break}
    pos=from+n+(n&1);
  }
  if(!fmt||fmt.length<16||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(2)!==1||
     fmt.readUInt32LE(4)!==rate||fmt.readUInt16LE(12)!==2||fmt.readUInt16LE(14)!==16||
     !pcm||stop*2>pcm.length)throw Error('男声参考录音格式或长度有误');
  const bytes=2*(stop-start),out=Buffer.alloc(44+bytes);
  out.write('RIFF');out.writeUInt32LE(36+bytes,4);out.write('WAVEfmt ',8);
  out.writeUInt32LE(16,16);fmt.copy(out,20,0,16);
  out.write('data',36);out.writeUInt32LE(bytes,40);pcm.copy(out,44,2*start,2*stop);
  return out;
}
// The C++ worker caches embeddings by refId. The raw recording and its
// excerpt must not collide, even when a custom transcript follows a warm-up.
function nativeReferenceId(req){
  return req.refWindow?req.refId+':'+sha(JSON.stringify(req.refWindow)):req.refId;
}
function nativeRequest(req,cache,readAudio,concurrent=false){
  const refId=nativeReferenceId(req),next={...req,refId};
  if(concurrent||!cache.has(refId)){
    const raw=readAudio(req.refId);
    next.refWav=(req.refWindow?excerpt(raw,req.refWindow):raw).toString('base64');
  }
  return next;
}
module.exports={nativeReferenceId,nativeRequest,excerpt};
