// Silent by default; use a pitched test signal when simulating a TTS response.
const fs=require('node:fs'),path=require('node:path');
module.exports=function wav(dir,name='测试录音',seconds=3.2,hz=0){
  const rate=8000,n=Math.round(rate*seconds)*2,b=Buffer.alloc(44+n);
  b.write('RIFF',0);b.writeUInt32LE(36+n,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);
  if(hz)for(let i=0;i<n/2;i++)b.writeInt16LE(Math.round(7000*Math.sin(i*2*Math.PI*hz/rate)),44+2*i);
  const file=path.join(dir,name+'.wav');fs.writeFileSync(file,b);return file;
};

// An update carries code, not the operator's voice. Exercise a pre-existing
// source in a temporary profile when the private first-install WAV is absent.
module.exports.installedFolder=function installedFolder(prefix){
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),prefix));
  if(fs.existsSync(path.join(__dirname,'../app/voice-defaults/female-A.wav')))return root;
  const VoiceStore=require('../voice-store'),folder=path.join(root,'voice-library');
  fs.mkdirSync(folder,{recursive:true});
  const source=new VoiceStore(path.join(folder,'female-source.sqlite'));
  try{
    const signal=module.exports(folder,'fixture-source',3.2,220);
    source.replaceSource('fixture-female','测试音',3.2,fs.readFileSync(signal),'仅用于测试。');
  }finally{source.close()}
  return root;
};
