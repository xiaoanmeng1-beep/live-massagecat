'use strict';
// The one approved voice asset is distributed in the updater, not Git.
// Its index and every reconstructed waveform must match the build revision.
const fs=require('node:fs'),path=require('node:path');
const {basename,parse}=require('../app/tts/voice-pack');
const asset='app/voice-defaults/'+basename+'.2cv';
const manifest='app/voice-defaults/'+basename+'.json';
function read(meta,filename=process.env.MALE_B_PACKAGE||path.resolve(__dirname,'..',asset)){
  const expected=JSON.parse(meta);
  if(expected.lines!==160)throw Error('男声 B 更新包必须包含完整的 160 条录音');
  const bytes=fs.readFileSync(filename),pack=parse(bytes,expected);
  for(const key of pack.keys())pack.read(key);
  return bytes;
}
function stage(dir){
  const meta=fs.readFileSync(path.join(dir,manifest));
  fs.writeFileSync(path.join(dir,asset),read(meta));
}
module.exports={asset,manifest,read,stage};
