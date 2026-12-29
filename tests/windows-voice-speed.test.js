'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const wav=require('./voice-fixture.cjs');
const {VoiceLibrary,registerVoiceIpc}=require('../voice-library');
const {VoiceHealth}=require('../voice-health');
const {VoiceSpeed,report,errorCode,readSmi,TEST_LINE}=require('../voice-speed');
const {VoiceCompute}=require('../voice-compute');
const preset=require('../app/voice-defaults/female-A.json');
const {femaleA,nativeReferenceId,excerpt}=require('../app/tts/windows-reference');
function fixture(t){
 const root=wav.installedFolder('tc-speed-'),lib=new VoiceLibrary(root);
 lib.setReference(wav(root,'reference',4,152));lib.setReferenceText(lib.reference.id,'PRIVATE_REFERENCE_TEXT。');
 const bytes=fs.readFileSync(wav(root,'speaker',5.52,152));
 lib.compute=new VoiceCompute(lib,{platform:'win32',exists:()=>true});
 lib.health=new VoiceHealth(lib,{platform:'win32',save:false});
 lib.installed=()=>true;
 const options=lib.options.bind(lib);
 lib.options=(...args)=>({...options(...args),computeMode:lib.compute.mode});
 const seen=[],trace=[];
 const speed=lib.speed=new VoiceSpeed(lib,{notify:v=>trace.push(v),gpuSample:()=>null});
 t.after(()=>{lib.close();fs.rmSync(root,{recursive:true,force:true})});
 lib.pool.run=async(req,p,progress)=>{
   seen.push(req);
   if(req.warm)return null;
   a.equal(p,1);
   lib.health.queued(req);lib.health.backend(req.id,{device:'CUDA0',name:'NVIDIA GeForce RTX 2070'});
   lib.health.phase(req.id,'generating');progress?.('generating');
   lib.health.telemetry(req.id,{phase:'sample',diagnosticVersion:1,frames:69,flashAttention:1,referenceCacheHit:1,
     gpuFreeMB:4100,gpuTotalMB:8192,codecMs:5,referenceFrames:90,skippedFrames:75,batchLimit:1,graphReplays:10});
   lib.health.finish(req.id,null,{bytes});return bytes;
 };
 return {root,lib,seen,bytes,trace,speed};
}
test('one click follows the real preview path, including inspection; does not commit, play or send private input',async t=>{
 const {lib,seen,bytes,trace,speed}=fixture(t);
 const before=JSON.stringify(lib.state);lib.draftBytes=bytes;
 const result=await speed.run();
 a.ok(result.ok,result.text);a.equal(result.seconds,5.52);
 a.equal(seen.length,2);a.equal(seen[0].warm,true);
 a.equal(seen[1].text,'食咪个，这次坚持挺久的，相比之前，现在效果好多了');a.equal(seen[1].text,TEST_LINE);
 a.equal(seen[1].seed,42);a.equal(seen[1].clean,true);
 a.equal(seen[1].refId,lib.reference.id);a.equal(seen[1].computeMode,'cuda');
 a.equal(lib.draftBytes,bytes);a.equal(JSON.stringify(lib.state),before);
 a.match(result.text,/RTX 2070/);a.match(result.text,/跳过75\/90帧/);
 a.doesNotMatch(JSON.stringify([trace,result]),/PRIVATE|[食咪]|\.sqlite|\/Users|RIFF|SECRET/);
 a.equal(lib.busy,false);a.equal(lib.splitJobs.size,0);
 a.ok(trace.length>=2);a.equal(lib.voiceProfiles.has(lib.reference.id),true);
 const control=seen[1];seen.length=0;
 await lib.generate({text:TEST_LINE,engine:'base',reference:lib.reference.id});
 for(const field of ['text','refId','seed','refText','engine','computeMode','clean'])a.equal(control[field],seen[0][field],field);
});
test('Windows A: only the exact factory pair uses the calibrated context, shared by warm-up, editor and speed check',async t=>{
 const {lib,seen,speed,bytes}=fixture(t);
 // No production recording is required in the public tests.
 const fake=wav(lib.root,'not-a',4,152);
 lib.setReference(fake,'female');lib.setReferenceText(lib.female.id,preset.refText);
 const p={engine:'base',text:'小可爱',reference:lib.female.id,refText:preset.refText,cleanAudio:false};
 a.equal(lib.isFemaleA(lib.female),false);
 a.equal(lib.options(p).refWindow,undefined);
 a.throws(()=>excerpt(fs.readFileSync(fake),femaleA.refWindow),/不匹配/);
 a.equal(femaleA.refWindow[0],preset.sha256);
 lib.isFemaleA=src=>src===lib.female; // emulate that fingerprint only
 const raw=lib.options({...p,refText:'自定义参考'});
 a.equal(raw.refWindow,undefined);
 a.equal(lib.options({...p,refText:''}).refWindow,undefined);
 a.notEqual(nativeReferenceId(raw),nativeReferenceId(lib.options(p)));
 a.equal(lib.options({engine:'base',reference:lib.reference.id}).refWindow,undefined);
 lib.compute.platform='darwin';
 a.equal(lib.options(p).refWindow,undefined);
 lib.compute.platform='win32';
 let event;lib.onProgress=r=>{if(r.measurement)event=r.measurement};
 await lib.generate(p);
 a.equal(seen.length,1,'profiling must not make a second take');
 a.equal(seen[0].refText,femaleA.refText);
 a.doesNotMatch(seen[0].refText,/你呢/);
 a.equal(lib.femaleStore.source().refText,preset.refText);
 a.equal(lib.state.draft.text,p.text);a.equal(lib.state.draft.voiceGender,'female');
 a.equal(event.seconds,5.52);a.equal(event.attempts,1);
 a.match(event.text,/生成试听稿.*女声A.*3字.*降噪关/);a.match(event.text,/已对齐参考/);
 a.doesNotMatch(event.text,/小可爱|数学|PRIVATE|\.sqlite|RIFF/);
 const original=lib.draftBytes;
 const result=await speed.run({...p,seed:666,refId:'other',refDb:'SECRET',refWindow:[],computeMode:'cpu'});
 a.ok(result.ok,result.text);a.equal(lib.draftBytes,original);
 a.equal(seen.length,3);a.ok(seen[1].warm);a.equal(seen[1].refText,seen[0].refText);
 for(const key of ['seed','text','refText','refId','refDb','refWindow','computeMode','clean'])
  a.deepEqual(seen[0][key],seen[2][key],key);
 a.notEqual(seen[0].id,seen[2].id);a.match(result.text,/当前稿测速.*女声A.*3字/);
 a.doesNotMatch(result.text,/小可爱|数学|SECRET|PRIVATE/);
 a.equal((await speed.run({...p,reference:'stale'})).code,'E_SOURCE');
 a.equal((await speed.run({...p,text:'字'.repeat(301)})).code,'E_TEXT');
 a.equal(seen.length,3);
 lib.setReferenceText(lib.female.id,'改过的原话');
 a.equal(lib.options(p).refWindow,undefined);
});
test('actual draft reports unplayed attempts including a native loop, quiet take and final success; failure keeps the previous draft',async t=>{
 const {lib,seen}=fixture(t),p={engine:'base',reference:lib.reference.id,text:'我的测试昵称'};
 const events=[];lib.onProgress=v=>events.push(v);
 const run=lib.pool.run;
 let n=0;
 lib.pool.run=(req,...args)=>{
  if(n++===0)throw Error('语音异常拖长，已丢弃（重复声码）');
  return run(req,...args);
 };
 lib.inspectTake=async()=>n===2?{ok:false,reason:'没有清晰人声',db:-48.5}:{ok:true,db:-26};
 await lib.generate(p);
 const {measurement:m,stage}=events.at(-1);
 a.equal(stage,'complete');a.equal(m.code,'RETRY');a.equal(m.attempts,3);
 a.match(m.text,/#42 E_LOOP/);a.match(m.text,/#43 E_SILENT/);a.match(m.text,/原始响度-48.5/);
 a.doesNotMatch(m.text,/PRIVATE|我的测试昵称|\.sqlite/);
 a.match(m.diagnosis,/拖音.*过轻.*2 次/);
 a.equal(seen.length,2);a.equal(lib.state.draft.seed,44);
 const old=lib.draftBytes;
 lib.pool.run=()=>{throw Error('语音异常拖长，已丢弃')};
 await a.rejects(lib.generate(p),/重试两次/);
 const failed=events.at(-1);
 a.equal(failed.stage,'failed');a.equal(failed.measurement.code,'E_LOOP');a.equal(failed.measurement.attempts,3);
 a.equal(failed.measurement.seconds,0);a.equal(lib.draftBytes,old);
 lib.pool.run=run;lib.speed.previewReport=()=>{throw Error('diagnostic incident')};
 await lib.generate(p);
 a.equal(events.at(-1).stage,'complete');a.equal(lib.busy,false);
});
test('a retry is a new attempt, never the next viewer or a replay of old history',async t=>{
 const {lib,speed,seen}=fixture(t);
 lib.health.queued({id:'foreign',text:'PRIVATE',computeMode:'cuda'});
 lib.health.finish('foreign',Error('CUDA OOM'));
 let tries=0;
 lib.inspectTake=async()=>++tries===1?{ok:false,reason:'音色偏离参考声源'}:{ok:true};
 const r=await speed.run();a.ok(r.ok);a.equal(r.code,'RETRY');a.match(r.text,/E_TIMBRE/);
 a.equal(r.attempts,2);a.deepEqual(seen.slice(1).map(x=>x.seed),[42,43]);
 a.doesNotMatch(r.text,/E_OOM|PRIVATE/);
 lib.inspectTake=async()=>({ok:false,reason:'语音持续哼鸣'});
 const fail=await speed.run();a.equal(fail.ok,false);a.equal(fail.code,'E_LOOP');a.equal(fail.attempts,3);
});
test('missing GPU, warm failures and no GPU evidence cannot pass as success',async t=>{
 const {lib,speed}=fixture(t);
 const orig=lib.pool.run;
 lib.pool.run=async()=>{throw Error('CUDA out of memory /Users/SECRET/key PRIVATE')};
 const r=await speed.run();a.equal(r.code,'E_OOM');a.equal(r.attempts,0);a.doesNotMatch(r.text,/SECRET|PRIVATE/);
 lib.pool.run=async(...args)=>{const data=await orig(...args);if(data)delete lib.health.task(args[0].id).backend;return data};
 const unknown=await speed.run();a.equal(unknown.ok,false);a.equal(unknown.code,'E_DEVICE');
 lib.installed=()=>false;a.equal((await speed.run()).code,'E_MODEL');
 lib.compute.exists=()=>false;a.equal((await speed.run()).code,'E_DLL');
 lib.installed=()=>true;lib.reference=null;a.equal((await speed.run()).code,'E_SOURCE');
});
test('prevents live interruptions, parallel clicks and cancelling someone else’s warm-up',async t=>{
 const {lib,speed,seen}=fixture(t);let finish;
 lib.isLive=()=>true;a.equal((await speed.run()).code,'E_LIVE');a.equal(seen.length,0);
 lib.isLive=()=>false;lib.busy=true;a.equal((await speed.run()).code,'E_BUSY');a.equal(lib.busy,true);lib.busy=false;
 const promise=new Promise(r=>finish=r);
 lib.warming={id:'outside',promise};lib.pool.cancel=()=>a.fail('other warm cancelled');
 const run=speed.run();a.equal((await speed.run()).code,'E_BUSY');
 speed.cancel();a.equal((await run).code,'E_CANCEL');finish();
 a.equal(seen.length,0);a.equal(lib.busy,false);
});
test('one-click IPC accepts only the main frame; ordinary Mac usage has no new Windows controls',async t=>{
 const {lib}=fixture(t),cbs={},win={webContents:{mainFrame:{},send(){},isDestroyed(){return false}},isDestroyed(){return false}};
 registerVoiceIpc({handle:(k,h)=>cbs[k]=h},lib,()=>win,null);
 const call=cbs['voice:speed-test'];a.equal(typeof call,'function');
 a.throws(()=>call({sender:win.webContents,senderFrame:{}},{}),/主窗口/);
 a.throws(()=>call({sender:{},senderFrame:win.webContents.mainFrame},{}),/主窗口/);
 const result=await call({sender:win.webContents,senderFrame:win.webContents.mainFrame},{text:'PRIVATE'});
 a.ok(result.ok);a.doesNotMatch(result.text,/PRIVATE/);
});
const sample={engine:'legacy',source:'男B',totalMs:12000,warmMs:2120,seconds:5.52,rows:[{seed:42,task:{
 backend:'CUDA0',status:'complete',deviceName:'NVIDIA GeForce RTX 2070',spans:{queued:10,preparing:7,generating:11100,'chunk-start':31,'decode-compute':769},
 native:{diagnosticVersion:1,frames:69,batchLimit:1,talkerMs:1690,predictorMs:8350,flashAttention:1,gpuFreeMB:1511,gpuTotalMB:8192,referenceCacheHit:1}
}}]};
test('actual elapsed: warm-up overlap is part of queueing; saving, retry cost and warm-only benchmark are separate',()=>{
 const s={...sample,mode:'preview',warmMs:0,overlap:5500,totalMs:6000,rows:[{seed:42,task:{
  backend:'CUDA0',status:'complete',spans:{queued:5520,generating:450},native:{frames:11}}}]};
 a.equal(report(s).code,'WARM');a.match(report(s).text,/已计入/);
 a.equal(report({...s,overlap:0}).code,'Q');
 const fast={seed:42,task:{backend:'CUDA0',status:'complete',native:{frames:12},spans:{generating:100}}};
 a.equal(report({...s,rows:[fast],saveMs:5500}).code,'SAVE');
 const retry=report({...s,rows:[{...fast,elapsedMs:2460,reason:'E_LOOP'},
    {...fast,elapsedMs:1710,reason:'E_SILENT'},fast]});
 a.match(retry.text,/拖音、无声或人声过轻重做 2 次，前面用了 4.17 秒/);
 a.equal(retry.totalMs,6000);
});
test('old engine: sum chunk phase timings; batch=2 never makes up an attribution',()=>{
 const a1=report(sample);a.equal(a1.code,'G2');a.match(a1.text,/解码800/);a.match(a1.text,/旧版/);a.match(a1.text,/预热.*2120/);
 const b=structuredClone(sample);b.rows[0].task.native.batchLimit=2;b.rows[0].task.spans={generating:11900};
 a.equal(report(b).code,'G');a.match(report(b).text,/解码未知/);
 b.rows[0].task.native.codecMs=9200;a.equal(report(b).code,'W');a.match(report(b).text,/编码2700/);
});
test('slow stages use measured wall time, not guessed GPU speed',()=>{
 for(const [key,code] of [['queued','Q'],['waiting','Q'],['loading','L'],['preparing','R'],['decode-copy','W'],['generating','G']]){
  const b=structuredClone(sample);b.rows[0].task.spans={[key]:11001};b.rows[0].task.native={batchLimit:1,frames:69};
  a.equal(report(b).code,code);
 }
 a.equal(report({...sample,warmMs:33000,totalMs:5,rows:[{task:{backend:'CUDA0',status:'complete',native:{frames:69},spans:{generating:3}}}]}).code,'OK');
 a.equal(report({...sample,rows:[{task:{backend:'CUDA0',status:'complete'}}]}).code,'E_TRACE');
 a.equal(errorCode(Error('CUDA driver not available')),'E_GPU');
 a.equal(errorCode(Error('语音异常拖长，已丢弃（重复声码）')),'E_LOOP');
 a.equal(errorCode(Error('Error loading CUDA engine, Windows error 126')),'E_DLL');
 a.equal(errorCode(Error('生成了静音')),'E_SILENT');
});
test('device sample is local, matched, finite and never guesses between two identical adapters',()=>{
 const raw='NVIDIA GeForce RTX 2070, 572.42, 1710, 61, 56, P0';
 a.deepEqual(readSmi(raw,'NVIDIA GeForce RTX 2070'),{driver:'572.42',mhz:1710,temp:61,util:56,power:'P0'});
 a.equal(readSmi(raw+'\n'+raw,'NVIDIA GeForce RTX 2070'),null);
 a.equal(readSmi(raw,'NVIDIA RTX 2060'),null);
 a.equal(readSmi('NVIDIA GeForce RTX 2070, SECRET, n/a, 12, 123, TEST','NVIDIA GeForce RTX 2070'),null);
});
test('watchdog reports the warm stage and frees the button without starting a second job',async t=>{
 const {lib,speed}=fixture(t);let id,release,aborted=0;
 speed.timeout=40;
 lib.pool.run=req=>{
  a.equal(req.warm,true);id=req.id;lib.health.queued(req);lib.health.phase(id,'loading');
  return new Promise((resolve,reject)=>{release=reject});
 };
 lib.pool.cancel=key=>{
  a.equal(key,id);aborted++;const error=Object.assign(Error('已取消'),{cancelled:true});
  lib.health.finish(key,error);release(error);
 };
 const result=await speed.run();
 a.equal(result.code,'E_TIMEOUT');a.equal(aborted,1);a.equal(result.attempts,0);
 a.ok(result.warmMs>0);a.match(result.text,/预热.*停止于加载模型/);
 a.equal(lib.busy,false);a.equal(speed.cancel(),false);
});
test('cancel targets the diagnostic take only, and the next click can succeed',async t=>{
 const {lib,speed}=fixture(t);const run=lib.pool.run;
 let mark,fail,testId;
 const inFlight=new Promise(r=>mark=r);
 lib.pool.run=req=>{
  if(req.warm)return Promise.resolve();
  testId=req.id;lib.health.queued(req);lib.health.phase(testId,'generating');
  return new Promise((resolve,reject)=>{fail=reject;mark()});
 };
 lib.pool.cancel=key=>{
  a.equal(testId,key);const e=Object.assign(Error('已取消'),{cancelled:true});
  lib.health.finish(key,e);fail(e);
 };
 const pending=speed.run();await inFlight;
 a.equal(speed.cancel(),true);a.equal(speed.cancel(),false);
 const result=await pending;
 a.equal(result.code,'E_CANCEL');a.equal(result.attempts,1);a.equal(lib.busy,false);a.equal(lib.splitJobs.size,0);
 lib.pool.run=run;speed.notify=()=>{throw Error('closed renderer')};
 a.equal((await speed.run()).ok,true);
});
test('engine startup, low memory and partial backend evidence remain distinguishable',()=>{
 const b=structuredClone(sample);const j=b.rows[0].task;
 j.spans={starting:9800,generating:1750,decoding:300};j.native.codecMs=299;
 a.equal(report(b).code,'S');a.match(report(b).text,/内核解码299/);
 b.rows.unshift({task:{backend:'CPU',status:'complete',native:{frames:1}}});
 a.equal(report(b).code,'E_DEVICE');a.equal(errorCode(Error('CUDA OOM')),'E_OOM');
});
test('show the separate warm delay, and only use CPU counters from one task on one worker',()=>{
 const b=structuredClone(sample);const j=b.rows[0].task;
 j.samples=[{at:700,cpuMs:400,pid:22}];
 Object.assign(j.native,{at:10700,cpuMs:16400,pid:22});
 const r=report(b);a.match(r.summary,/另等预热 2\.1 秒/);a.match(r.text,/进程CPU均值1\.60核/);
 j.native.pid=90;a.doesNotMatch(report(b).text,/CPU均值/);
 j.native.pid=22;j.native.batchLimit=2;a.doesNotMatch(report(b).text,/CPU均值/);
});
