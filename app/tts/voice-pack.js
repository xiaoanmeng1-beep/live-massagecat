'use strict';
// A release asset, not an export of the local library. It only contains
// the reference, its transcript and takes keyed by the hash of their words.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {inflateRawSync}=require('node:zlib');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const keyOf=text=>digest(text.trim().normalize('NFC'));
const preset=Object.freeze({
  version:1,name:'男声 B · 第 80 条.wav',
  source:'485bec16f835f70ab2c0061409864ef281a19b8634a57303153bacceb0ec7d96',
  text:'314526445ffd4304838c98d73a845675a09c9fa27b131a5cb4a6196872b06ad5'
});
const basename='male-b-v1';
const sha=/^[a-f0-9]{64}$/;
function check(ok){if(!ok)throw Error('男声 B 录音包校验失败')}

// This format is for the stock lossless PCM only, not for imported WAVs.
function duration(wav){
  check(wav.length>44&&wav.length%2===0&&wav.toString('ascii',0,4)==='RIFF'&&wav.readUInt32LE(4)===wav.length-8&&
    wav.toString('ascii',8,16)==='WAVEfmt '&&wav.readUInt32LE(16)===16&&wav.readUInt16LE(20)===1&&
    wav.readUInt16LE(22)===1&&wav.readUInt32LE(24)===48000&&wav.readUInt32LE(28)===96000&&
    wav.readUInt16LE(32)===2&&wav.readUInt16LE(34)===16&&wav.toString('ascii',36,40)==='data'&&
    wav.readUInt32LE(40)===wav.length-44);
  return (wav.length-44)/96000;
}

function parse(bytes,meta){
  check(meta.version===preset.version&&bytes.length===meta.bytes&&digest(bytes)===meta.sha256);
  const n=bytes.readUInt32LE(0);
  check(n>0&&n<=1024*1024&&n+4<bytes.length);
  const {transcript,items}=JSON.parse(bytes.toString('utf8',4,4+n));
  check(digest(transcript)===preset.text&&Array.isArray(items)&&items.length===meta.lines+1);
  const index=new Map();
  let offset=4+n;
  for(const {key,size,length,hash,seed} of items){
    check((key==='source'||sha.test(key))&&!index.has(key)&&sha.test(hash)&&
      Number.isSafeInteger(size)&&size>44&&size<=24*1024*1024&&size%2===0&&
      Number.isSafeInteger(length)&&length>0&&offset+length<=bytes.length&&
      (key==='source'?hash===preset.source:Number.isSafeInteger(seed)));
    index.set(key,{offset,size,length,hash,seed});
    offset+=length;
  }
  check(offset===bytes.length&&index.has('source'));
  function read(key){
    const item=index.get(key);check(item);
    const {offset,size,length,hash,seed}=item;
    const d=inflateRawSync(bytes.subarray(offset,offset+length),{maxOutputLength:size});
    check(d.length===size);
    // Undo byte-plane separation and third differences, modulo 2^16.
    // No resampling, normalization or lossy audio codec on installation.
    const wav=Buffer.allocUnsafe(size);
    let a=0,b=0,c=0;
    for(let i=0;i<size/2;i++){
      a=(a+d[i]+(d[i+size/2]<<8))&65535;
      b=(b+a)&65535;c=(c+b)&65535;
      wav[i*2]=c;wav[i*2+1]=c>>>8;
    }
    check(digest(wav)===hash);
    return {wav,seed,seconds:duration(wav)};
  }
  return {transcript,read,has:key=>index.has(key),keys:()=>index.keys()};
}
function load(dir=path.join(__dirname,'../voice-defaults')){
  const file=path.join(dir,basename);
  const meta=JSON.parse(fs.readFileSync(file+'.json','utf8'));
  check(meta.bytes===fs.statSync(file+'.2cv').size);
  return parse(fs.readFileSync(file+'.2cv'),meta);
}
module.exports={digest,keyOf,preset,basename,duration,parse,load};
