'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
// Publishing a GPU switch without the engine is a release failure, not a CPU fallback.
module.exports=function stageCuda(root,destination){
 const source=path.join(root,'dist/win-tools/cuda-package'),manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
 if(manifest.schema!==1||manifest.cuda!=='12.8.1'||!/^[a-f0-9]{40}$/.test(manifest.commit))throw Error('Invalid CUDA artifact manifest');
 if(!Array.isArray(manifest.architectures)||!['61','70','75','75-ptx','86'].every(arch=>manifest.architectures.includes(arch)))throw Error('CUDA artifact missing required architectures');
 for(const file of ['build/windows/worker/worker.cpp','build/windows/worker/health.h','build/windows/worker/loop-guard.h','build/windows/worker/CMakeLists.txt','build/windows/instrument-voice.cjs','build/windows/cuda-package.cjs',
  'build/windows/cuda-prepare.cjs','.github/workflows/windows-cuda.yml']){
  const built=execFileSync('git',['show',manifest.commit+':'+file],{cwd:root});
  if(!built.equals(fs.readFileSync(path.join(root,file))))throw Error('CUDA artifact is stale: '+file);
 }
 const required=['voice-cuda.dll','cublas64_12.dll','cublasLt64_12.dll','CUDA-EULA.txt'];
 if(!Array.isArray(manifest.files)||!required.every(n=>manifest.files.some(f=>f.name===n)))throw Error('CUDA runtime missing');
 const allowed=new Set([...required,'cudart64_12.dll']);
 fs.mkdirSync(destination,{recursive:true});
 for(const f of manifest.files){
  if(!allowed.has(f.name)||!/^[a-f0-9]{64}$/.test(f.sha256))throw Error('Unexpected CUDA artifact file');
  const data=fs.readFileSync(path.join(source,f.name));
  if(data.length!==f.size||crypto.createHash('sha256').update(data).digest('hex')!==f.sha256)throw Error('CUDA artifact checksum mismatch: '+f.name);
  fs.writeFileSync(path.join(destination,f.name),data);
 }
 fs.copyFileSync(path.join(source,'manifest.json'),path.join(destination,'manifest.json'));
 // Exact 1.2.2 binaries, NOT the new DLL with Flash Attention disabled.
 // Reuse cuBLAS from the online installer, after checking ABI and bytes.
 const legacy=path.join(root,'dist/win-tools/legacy-cuda');
 const fixed=[
  ['voice-cuda.dll','voice-cuda-legacy.dll',645156864,'06d5366e0cc225adb50416f2b3d17fdcc4f90105cba8c0186ce1785bb14c6fc8'],
  ['cudart64_12.dll','cudart64_12.dll',573952,'c2c9a9c22a9bcba90e261825968836787b331038047a26770cffb7a583c28344']
 ];
 for(const lib of require('./fetch/cuda.json').files){
  if(!manifest.files.some(f=>f.name===lib.name&&f.sha256===lib.sha256&&f.size===lib.size))
   throw Error('Incompatible legacy CUDA dependencies: '+lib.name);
 }
 for(const [input,name,size,sha] of fixed){
  const file=path.join(legacy,input);
  if(fs.statSync(file).size!==size)throw Error('Wrong legacy CUDA size: '+input);
  const bytes=fs.readFileSync(file);
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('Legacy CUDA checksum mismatch: '+input);
  fs.writeFileSync(path.join(destination,name),bytes);
 }
 return manifest;
};
