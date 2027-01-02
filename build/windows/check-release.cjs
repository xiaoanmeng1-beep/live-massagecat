'use strict';
const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict'),asar=require('@electron/asar');
module.exports=function verify(file,ref=process.env.RELEASE_REF||'HEAD'){
 const git=(...args)=>cp.execFileSync('git',args,{maxBuffer:64000000});
 const pkg=JSON.parse(git('show',ref+':package.json'));
 assert.equal(pkg.version,require('../../package.json').version);
 assert.equal(JSON.parse(asar.extractFile(file,'package.json')).version,pkg.version);
 const files=new Set([...pkg.build.files.filter(f=>!f.includes('*')),...git('ls-tree','-r','-z','--name-only',ref,'--','app').toString().split('\0').filter(f=>f&&!f.includes('.sqlite'))]);
 for(const f of git('ls-files','-z','--cached','--others','--exclude-standard','--','app').toString().split('\0')){
  if(f&&!/\.(sqlite|wav|mp3|m4a|flac|aac|ogg|gguf|bak[-.].*)$/i.test(f))assert(files.has(f),'工作区有未登记的应用文件 '+f);
 }
 for(const f of require('../../package.json').build.files)if(!f.includes('*'))assert(files.has(f),'本机有额外运行模块 '+f);
 const actual=asar.listPackage(file).map(f=>f.slice(1)).filter(f=>!f.startsWith('node_modules/')&&!asar.statFile(file,f).files);
 const pack='app/voice-defaults/male-b-v1.2cv';
 // Only these two files are built at release time from the pinned Go module.
 // Keep the allowlist narrow: no profiles, other platforms or developer binaries.
 const generated=new Set();
 if(files.has('douyin-direct.mjs')){
  const paths=require('node:path'),dir='app/douyin-live/win32-x64/';
  const native=name=>{
   const f=dir+name;
   assert(!files.has(f)&&actual.includes(f)&&asar.statFile(file,f).unpacked,'直连组件未正确构建 '+f);
   const data=fs.readFileSync(paths.join(file+'.unpacked',f));
   assert(data.length&&data.equals(fs.readFileSync(paths.resolve(paths.dirname(file),'../../update-source',f))),'直连组件不匹配 '+f);
   generated.add(f);
   return data;
  };
  const collector=native('collector.exe'),pe=collector.readUInt32LE(60);
  assert(collector.readUInt16LE(0)===0x5a4d&&collector.readUInt32LE(pe)===0x4550&&collector.readUInt16LE(pe+4)===0x8664,'直播直连组件不是 Windows x64');
  const mod=git('show',ref+':integrations/douyin-live/go.mod').toString();
  const live=mod.match(/(github\.com\/jwwsjlm\/douyinLive\/v2)\s+(\S+)/);
  assert(live&&native('licenses.txt').includes(live[1]+'@'+live[2]),'直播直连组件依赖声明缺失');
  assert(asar.statFile(file,'douyin-direct.mjs').unpacked,'直播直连入口未解包');
 }
 for(const f of actual){
  assert(!/\.(wav|m4a|2cat|sqlite|mp3|bak.*)$/i.test(f),'私有文件 '+f);
  assert(files.has(f)||f==='package.json'||f===pack||generated.has(f),'未登记文件 '+f);
 }
 for(const f of files){
  const bytes=git('show',ref+':'+f);
  assert(asar.extractFile(file,f).equals(bytes),'未同步 '+f);
  const excluded={"app/tts/clone_backend.py": "292595ed7d1743a1d6d1cb027b0df0d55b75d254915256502a19f43d52535821", "app/tts/resident.py": "18d9c37162c57e28a4c57509705f9832d5082c853fe52d3f5657183b4da6b844", "app/tts/windows-prosody.js": "8879f2fe92fdca3566df5969b16a0d0faacc36a77ebd5de9dcacf75df7d426ed", "app/tts/male_prosody.py": "980b02d3406726d11a8cd5df1f19f0800bbe2bdca78a6fc3233e3d362a1375df", "voice-library.js": "82a29e60ca8c25284295060e7b36b889aba594da1d3101a01c6323b50a90ec2c", "resident-voice.js": "94381bc025c6db724cd7bb0fe3999f1367d4f8b29a9a25a330ceb08565bbafb3"};
  if(!['1.2.0','1.2.1','1.2.2','1.2.3'].includes(pkg.version)||require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')!==excluded[f])assert(fs.readFileSync(f).equals(bytes),'工作区与发布版不同 '+f);
 }
 for(const f of ['app/index.html','app/prompt-styles.js','app/doubao-settings-view.js','app/voice-view.js','app/tts/topic-sync.js','app/voice-defaults/topic-turns.json','app/voice-defaults/topic-a-hashes.json'])assert(files.has(f),f);
 const read=f=>asar.extractFile(file,f);
 for(const f of ['windows-update.js','windows-transfer.js','windows-blockmap.js'])
   assert(files.has(f)&&read(f).length,'缺少 Windows 更新模块 '+f);
 assert(read('app/index.html').includes('id="wuTransfer"')&&read('app/windows-update-view.js').includes('remainingSeconds'),'缺少下载速度和剩余时间');
 assert(read('voice-library.js').includes('topicSync.merge'));
 assert(read('app/index.html').includes('卡片透明度'));
 // Check the assembled renderer, preload, native dispatcher and BOTH DLLs,
 // not just the JS tree. A stale selector or loader makes a comparison fake.
 for(const id of ['voiceGpuEngine','voiceSpeedTest','voiceSpeedCopy','voicePreviewTiming','voicePreviewCopy','voicePreviewReport'])
  assert(read('app/index.html').includes('id="'+id+'"'),'缺少测速入口 '+id);
 for(const method of ['selectVoiceGpuEngine','testVoiceSpeed','cancelVoiceSpeed','onVoiceSpeedProgress']){
  assert(read('preload.js').includes(method)&&read('app/voice-compute-view.js').includes(method),'缺少显卡接口 '+method);
 }
 assert(read('voice-speed.js').includes('class VoiceSpeed'));
 assert(read('voice-library.js').includes('this.speed.previewReport('));
 assert(read('app/voice-compute-view.js').includes('voice-preview-timings-v1'));
 assert(read('app/tts/windows-reference.js').includes(JSON.parse(read('app/voice-defaults/female-A.json')).sha256));
 assert(read('voice-library.js').includes("handle('speed-test'"));
 const path=require('node:path'),win=path.join(path.dirname(file),'voice-win');
 const loader=fs.readFileSync(win+'/valuation-voice.exe');
 assert(loader.includes('--gpu-legacy')&&loader.includes(Buffer.from('cuda\\voice-cuda-legacy.dll','utf16le')),'没有切换旧版的加载器');
 const cuda=win+'/cuda/',kernel=fs.readFileSync(cuda+'voice-cuda.dll');
 for(const marker of ['[VoiceHealth] codec-result','skippedFrames','TC_VOICE_LOOP'])
  assert(kernel.includes(marker),'显卡内核不匹配 '+marker);
 const old=fs.statSync(cuda+'voice-cuda-legacy.dll');
 assert(old.isFile()&&old.size===645156864&&fs.statSync(cuda+'cudart64_12.dll').size===573952,'旧引擎或依赖缺失');
 const v=require('../../app/tts/voice-pack'),p=v.parse(read(pack),JSON.parse(read('app/voice-defaults/male-b-v1.json')));
 const lines=JSON.parse(read('app/voice-defaults/topic-turns.json')),hashes=JSON.parse(read('app/voice-defaults/topic-a-hashes.json'));
 assert.equal(new Set(lines.map(t=>t.id)).size,34);
 for(const t of lines){require('../../app/live-topics').configure(t);assert(/^[a-f0-9]{64}$/.test(hashes[t.id]));p.read(v.keyOf(t.text))}
 const sync=require('../../app/tts/topic-sync');
 const mock={state:{scenes:{intro:{rows:[]}}},commit(next,assets){assert.equal(assets.size,1);this.state=next}};
 sync.merge(mock,[lines[0].id],null,300);
 mock.state.scenes.intro.rows=[];
 assert(!sync.pending(mock.state).some(t=>t.id===lines[0].id),'删除项重新出现');
 assert.throws(()=>sync.merge(mock,[lines[0].id],null,300));
 console.log('发布检查通过',pkg.version,files.size,lines.length);
};
