'use strict';
// node build/pack-male-b.cjs <reference.wav> <verified-lines.json> <output-folder>
// Use an explicit list: no catalog, directory scan, imported files or file names in the package.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {deflateRawSync}=require('node:zlib');
const {basename,preset,digest,keyOf,duration,parse}=require('../app/tts/voice-pack');
function encode(wav){
  duration(wav);
  const n=wav.length/2,data=Buffer.allocUnsafe(wav.length);
  let prev=0,prevD=0,prevDD=0;
  for(let i=0;i<n;i++){
    const x=wav.readUInt16LE(i*2),d=x-prev,dd=d-prevD,ddd=(dd-prevDD)&65535;
    prev=x;prevD=d;prevDD=dd;
    data[i]=ddd;data[i+n]=ddd>>>8;
  }
  return deflateRawSync(data);
}
function build(reference,transcript,lines){
  assert.equal(digest(reference),preset.source,'男声源不是已确认的第 80 条');
  assert.equal(digest(transcript),preset.text,'参考原话与第 80 条不符');
  const items=[],payload=[],keys=new Set();
  function add(key,raw,hash,seed){
    assert(!keys.has(key)&&digest(raw)===hash,'重复或未通过校验的男声：'+key);
    keys.add(key);
    const compressed=encode(raw);
    items.push({key,size:raw.length,length:compressed.length,hash,seed});
    payload.push(compressed);
  }
  add('source',reference,preset.source);
  for(const {text,wav,sha256,seed} of lines){
    assert(Number.isSafeInteger(seed)&&text.trim());
    add(keyOf(text),fs.readFileSync(wav),sha256,seed);
  }
  const index=Buffer.from(JSON.stringify({transcript,items})),prefix=Buffer.alloc(4);
  prefix.writeUInt32LE(index.length);
  const bytes=Buffer.concat([prefix,index,...payload]);
  const meta={version:preset.version,lines:items.length-1,bytes:bytes.length,sha256:digest(bytes)};
  const verified=parse(bytes,meta);
  for(const item of items)verified.read(item.key);
  return {bytes,meta};
}
if(require.main===module){
  const [ref,list,folder]=process.argv.slice(2);
  const {transcript,lines}=JSON.parse(fs.readFileSync(list,'utf8'));
  const {bytes,meta}=build(fs.readFileSync(ref),transcript,lines);
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,basename+'.2cv'),bytes,{mode:0o600});
  fs.writeFileSync(path.join(folder,basename+'.json'),JSON.stringify(meta,null,2)+'\n');
  console.log(meta);
}
module.exports={build,encode};
