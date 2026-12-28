'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {VoiceCompute}=require('../voice-compute'),VoiceStore=require('../voice-store');
const {Lane,profileKey}=require('../resident-voice'),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
const {VoiceHealth,retainedFailure,shortReport}=require('../voice-health'),{verdict}=require('../voice-health-verdict');
function setup(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-gpu-')),store=new VoiceStore(path.join(dir,'v.sqlite'));
 const lib={store,engine:dir,windowsWorker:()=>path.join(dir,'valuation-voice.exe')};
 t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true})});
 const calls=[],probe=(exe,args,opts,cb)=>{calls.push({exe,args,opts});cb(null,JSON.stringify({devices:[{name:'CUDA0',description:'fixture GPU',totalMB:4096,freeMB:3072}]}))};
 return {lib,calls,compute:new VoiceCompute(lib,{platform:'win32',exists:()=>true,probe,...options})};
}
test('Windows always requests automatic CUDA without writing preferences, channels or sources',async t=>{
 const {lib,compute,calls}=setup(t);lib.store.saveChannelLimit(2);
 a.equal(compute.mode,'cuda');a.deepEqual(compute.args(),['--gpu']);a.equal(compute.set,undefined);
 a.equal((await compute.state()).devices[0].totalMB,4096);
 a.deepEqual(calls[0].args,['--gpu','--gpu-info']);a.equal(calls[0].opts.windowsHide,true);
 for(const old of ['cpu','cuda-compat','cuda','unexpected']){
  lib.store.db.prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES('voice.computeMode',?)").run(old);
  const fresh=new VoiceCompute(lib,{platform:'win32'});
  a.equal(fresh.mode,'cuda');a.deepEqual(fresh.args(),['--gpu']);
  a.equal(lib.store.db.prepare("SELECT value FROM app_settings WHERE key='voice.computeMode'").get().value,old);
 }
 a.equal(lib.store.channelLimit(),2);a.equal(lib.store.source(),null);
});
test('renderer cannot switch the fixed backend; only native telemetry confirms actual acceleration',async t=>{
 const {compute}=setup(t,{probe:(exe,argv,opts,cb)=>cb(null,JSON.stringify({devices:[
  {name:'CUDA0',description:'RTX 2060',gpuCC:750,totalMB:12288,flashAttention:true}]}))});
 const auto=await compute.state();
 a.equal(auto.devices[0].autoFlashAttention,true);a.equal(auto.actual,null);
 compute.observed({device:'CUDA0',flashAttention:true});a.equal(compute.snapshot().actual.flashAttention,true);
 compute.observed({device:'CUDA0',flashAttention:false});a.equal(compute.snapshot().actual.flashAttention,false);
 a.deepEqual(compute.args(),['--gpu']);
 const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
 a.doesNotMatch(read('preload.js'),/setVoiceCompute|voice:set-compute/);
 a.doesNotMatch(read('voice-library.js'),/handle\('set-compute'/);
 a.doesNotMatch(read('app/index.html'),/<select id="voiceCompute"/);
 a.match(read('app/index.html'),/NVIDIA 显卡（自动加速）/);
});
test('missing GPU library/driver/device and malformed probes report unavailable, never CPU fallback',async t=>{
 for(const options of [{exists:()=>false},{probe:(e,a,o,cb)=>cb(Object.assign(Error('fixture'),{code:3}))},
  {probe:(e,a,o,cb)=>cb(null,'{"devices":[]}')},{probe:(e,a,o,cb)=>cb(null,'{}')},
  {probe:(e,a,o,cb)=>cb(null,'{"devices":[{"name":"CPU","description":"fake","totalMB":16384}]}')}]){
  const {compute}=setup(t,options);
  const state=await compute.state();
  a.equal(state.available,false);a.equal(state.mode,'cuda');a.equal(state.actual,null);a.ok(state.reason);
  a.deepEqual(compute.args(),['--gpu']);
 }
});
function windowsPool(t){
 const original=Object.getOwnPropertyDescriptor(process,'platform');
 Object.defineProperty(process,'platform',{value:'win32'});t.after(()=>Object.defineProperty(process,'platform',original));
 const {lib,compute}=setup(t),children=[];
 lib.compute=compute;lib.hasReference=()=>true;lib.referenceAudio=id=>Buffer.from(id);
 const spawn=(exe,args)=>{
  const c=Object.assign(new EventEmitter(),{pid:children.length+1,args,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),sent:[]});
  c.stdin.on('data',d=>c.sent.push(JSON.parse(d)));c.kill=s=>{c.killed=s};
  c.send=(id,data)=>c.stdout.write(JSON.stringify({id,...data})+'\n');
  c.done=(id,text)=>c.send(id,{done:true,wav:Buffer.from(text).toString('base64'),refs:['M','F']});
  children.push(c);return c;
 };
 const pool=new (require('../resident-voice'))(lib,{makeLane:notify=>new Lane(lib,notify,spawn)});
 t.after(()=>pool.close());
 const run=(id,refId='M',opts={})=>pool.run({id,engine:'base',refId,computeMode:'cuda',...opts},0);
 return {pool,run,children,lib};
}
test('Windows upgrades start at one, two jobs share a PID, finish out of order and keep separate voices',async t=>{
 const {pool,run,children,lib}=windowsPool(t);
 lib.store.db.prepare("INSERT INTO app_settings(key,value) VALUES('voice.maxChannels','2')").run();
 a.equal(lib.store.channelLimit(),1);a.equal(pool.channelStatus().count,1);
 lib.store.saveChannelLimit(2);a.equal(lib.store.channelLimit(),2);
 pool.setMaxChannels(2);
 const first=run('a'),second=run('b','F'),third=run('c');
 a.equal(children.length,1);const [child]=children;
 a.deepEqual(child.args,['--gpu','--batch=2']);a.equal(pool.lanes[0].child,pool.lanes[1].child);
 a.deepEqual(child.sent.map(m=>m.id),['a','b']);a.deepEqual(child.sent.map(m=>Buffer.from(m.refWav,'base64').toString()),['M','F']);
 child.send('b',{backend:{device:'CUDA0',batchLimit:2}});child.done('b','female');
 a.equal((await second).toString(),'female');a.equal(child.sent[2].id,'c');
 child.done('c','next');child.done('a','male');
 a.deepEqual((await Promise.all([first,third])).map(b=>b.toString()),['male','next']);
 a.equal(children.length,1);
});
test('Windows resizing drains in-flight tasks; cancellation and an expired job cannot steal the other reply',async t=>{
 const {pool,run,children}=windowsPool(t);
 const first=run('a'),second=run('b');a.deepEqual(children[0].sent.map(m=>m.id),['a']);
 pool.setMaxChannels(2);a.equal(pool.channelStatus().count,1);
 children[0].done('a','a');await first;
 const c=children[1];a.equal(c.args.at(-1),'--batch=2');a.equal(c.sent[0].id,'b');
 const other=run('c','F');pool.cancel('b');a.deepEqual(c.sent.at(-1),{cancel:'b'});
 c.send('b',{cancelled:true});await a.rejects(second,/取消/);
 await a.rejects(run('expired','M',{deadline:Date.now()-1}),/取消/);
 pool.setMaxChannels(1);const next=run('d');
 a.equal(c.killed,undefined);c.done('c','still alive');a.equal((await other).toString(),'still alive');
 a.deepEqual(children[2].args,['--gpu']);children[2].done('d','d');await next;
});
test('Windows cancellation watchdog waits for the other active synthesis before killing a stuck process',async t=>{
 const {pool,run,children}=windowsPool(t);pool.setMaxChannels(2);
 t.mock.timers.enable({apis:['setTimeout']});
 const first=run('a'),second=run('b','F'),[c]=children;
 pool.cancel('a');t.mock.timers.tick(8000);a.equal(c.killed,undefined);
 c.done('b','intact');a.equal((await second).toString(),'intact');
 t.mock.timers.tick(4000);a.equal(c.killed,'SIGKILL');
 c.emit('exit',null,'SIGKILL');await a.rejects(first,/取消/);
});
test('Windows batch process exit rejects both jobs and a stale reply cannot complete a new job',async t=>{
 const {pool,run,children}=windowsPool(t);pool.setMaxChannels(2);
 const a1=run('a'),a2=run('b'),a3=run('c');
 children[0].emit('exit',1);await Promise.all([a.rejects(a1),a.rejects(a2)]);
 a.equal(children.length,2);children[0].done('c','stale');children[1].done('c','correct');
 a.equal((await a3).toString(),'correct');
});
test('concurrent hardware probes share one process and all callers receive a state',async t=>{
 let reply;const {compute}=setup(t,{probe:(e,a,o,cb)=>{reply=cb}});
 const first=compute.inspect(),second=compute.inspect();reply(null,'{"devices":[]}');
 const states=await Promise.all([first,second]);for(const s of states){a.equal(s.available,false);a.equal(s.mode,'cuda')}
});
test('mode values are allowlisted, Mac hides Windows-only controls, no guessed actual device',async t=>{
 const {lib,compute}=setup(t);for(const value of ['CUDA0','auto','../../bad',null,{}])a.throws(()=>compute.args(value));
 const mac=new VoiceCompute(lib,{platform:'darwin'});a.equal((await mac.state()).supported,false);a.deepEqual(mac.args(),[]);
 await compute.state();a.equal(compute.snapshot().actual,null);compute.observed({device:'CUDA0',name:'fixture GPU'});
 a.equal(compute.snapshot().actual.device,'CUDA0');compute.observed({device:'bad'});a.equal(compute.snapshot().actual.device,'CUDA0');
});
test('backend is part of warm cache identity',()=>{
 const p={engine:'base',refId:'r',refText:'same'};a.notEqual(profileKey({...p,computeMode:'cpu'}),profileKey({...p,computeMode:'cuda'}));
 a.equal(profileKey(p),profileKey({...p,computeMode:'cpu'}));
});
test('native lane passes explicit GPU flag and recreates an idle worker after mode switch',t=>{
 const original=Object.getOwnPropertyDescriptor(process,'platform');Object.defineProperty(process,'platform',{value:'win32'});
 t.after(()=>Object.defineProperty(process,'platform',original));
 const children=[],seen=[];const lib={engine:os.tmpdir(),windowsWorker:()=>'/fixture/valuation-voice.exe',referenceAudio:()=>Buffer.from('fixture'),
  compute:{args:VoiceCompute.prototype.args,observed:info=>seen.push(info)},health:{queued(){},phase(){},backend:(id,info)=>seen.push({id,...info})}};
 const spawn=(exe,args)=>{const c=new EventEmitter();Object.assign(c,{args,pid:100+children.length,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:s=>{c.killed=s}});children.push(c);return c};
 let failure;const lane=new Lane(lib,(_job,err)=>{failure=err},spawn);t.after(()=>lane.close());
 lane.begin({req:{id:'one',engine:'base',refId:'r',computeMode:'cuda'}});a.deepEqual(children[0].args,['--gpu']);
 children[0].stdout.write(JSON.stringify({id:'one',backend:{device:'CUDA0',name:'fixture GPU'}})+'\n');
 a.equal(seen[0].device,'CUDA0');a.equal(seen[1].id,'one');lane.finish(null,Buffer.alloc(0));
 lane.begin({req:{id:'two',engine:'base',refId:'r',computeMode:'cuda-compat'}});
 a.equal(children[0].killed,'SIGTERM');a.deepEqual(children[1].args,['--gpu','--gpu-compat']);
 children[1].stdout.write(JSON.stringify({id:'two',backend:{device:'CPU'}})+'\n');
 a.match(failure.message,/非 CUDA/);a.equal(children[1].killed,'SIGTERM');
 lane.begin({req:{id:'three',engine:'base',refId:'r',computeMode:'cpu'}});
 a.deepEqual(children[2].args,[]);a.equal(lane.job.req.id,'three');
});
test('Windows only omits reference audio for confirmed resident voices, including switches and replacement',t=>{
 const original=Object.getOwnPropertyDescriptor(process,'platform');Object.defineProperty(process,'platform',{value:'win32'});
 t.after(()=>Object.defineProperty(process,'platform',original));
 const children=[],reads=[];
 const lib={engine:os.tmpdir(),windowsWorker:()=>'/test/worker',referenceAudio:id=>{reads.push(id);return Buffer.from(id)}};
 const spawn=()=>{
  const child=new EventEmitter();
  Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
  children.push(child);return child;
 };
 const lane=new Lane(lib,()=>{},spawn);t.after(()=>lane.close());
 let seq=0;
 function run(refId,expected,reply,computeMode='cuda'){
  const id=String(++seq),req={id,engine:'base',refId,refText:'原文',text:'报价'+id,seed:40+seq,computeMode};
  lane.begin({req});
  const child=children.at(-1),sent=JSON.parse(child.stdin.read().toString());
  a.deepEqual(sent,expected?{...req,refWav:Buffer.from(refId).toString('base64')}:req);
  child.stdout.write(JSON.stringify({id,...reply})+'\n');
  a.equal(lane.job,null);
 }
 run('male',true,{done:true,refs:['male']});
 run('female',true,{done:true,refs:['female','male']});
 run('male',false,{done:true,refs:['male','female']});
 run('new',true,{done:true,refs:['new','male']});
 run('male',false,{cancelled:true});
 run('new',true,{error:'fixture'});
 run('new',true,{done:true,refs:['new','male']});
 run('male',true,{done:true},'cpu'); // new process, old protocol
 run('male',false,{done:true},'cpu');
 run('female',true,{done:true},'cpu');
 run('male',true,{done:true},'cpu');
 a.deepEqual(reads,['male','female','new','new','new','male','female','male']);
 a.equal(children.length,2);
});
for(const mode of ['cuda','cuda-compat'])test(mode+' allocation errors retain backend and VRAM evidence without blaming system RAM',t=>{
 const {lib}=setup(t);lib.pool={};const h=new VoiceHealth(lib,{save:false,platform:'win32'});t.after(()=>h.close());
 h.queued({id:'gpu',computeMode:mode,text:'fixture'});h.backend('gpu',{device:'CUDA0',name:'fixture GPU'});
 h.phase('gpu','generating',{pid:9});h.telemetry('gpu',{gpuFreeMB:12,gpuTotalMB:4096,cpuMs:100,diagnosticVersion:1,
  gpuCC:750,flashAttention:Number(mode==='cuda'),graphReplays:12,referenceCacheHit:1,refs:['private']});
 h.finish('gpu',Error('CUDA out of memory'));const j=h.task('gpu');a.equal(j.status,'gpu-error');
 const old=retainedFailure(j);a.equal(old.computeMode,mode);a.equal(old.backend,'CUDA0');a.equal(old.samples[0].gpuTotalMB,4096);
 a.equal(old.samples[0].graphReplays,12);a.equal(old.samples[0].referenceCacheHit,1);
 a.equal(old.samples[0].gpuCC,750);a.equal(old.samples[0].flashAttention,Number(mode==='cuda'));a.equal(old.samples[0].refs,undefined);
 const v=verdict(j,{logicalCores:4,totalMB:16384});a.equal(v.cpu.state,'unknown');a.notEqual(v.memory.state,'problem');
 a.match(shortReport(j,{files:[]},{logicalCores:4}).title,/显卡/);
});
test('native and packaging code fail closed instead of shipping a CPU-only GPU switch',()=>{
 const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
 a.match(read('build/windows/worker/worker.cpp'),/cfg.device=compute_device/);
 a.match(read('build/windows/worker/worker.cpp'),/cuda_ready\(\)/);
 a.match(read('build/windows/worker/dispatch.c'),/cuda\\\\voice-cuda.dll/);
 a.match(read('build/windows/stage.cjs'),/stage-cuda.cjs/);
 a.match(read('build/windows/stage-cuda.cjs'),/checksum mismatch/);
 a.match(read('.github/workflows/windows-cuda.yml'),/CMAKE_CUDA_ARCHITECTURES="61-real;70-real;75;86-real"/);
 a.match(read('build/windows/cuda-package.cjs'),/'70','75','75-ptx'/);
 a.ok(require('../package.json').build.files.includes('voice-compute.js'));
 a.match(read('app/index.html'),/voice-compute-view.js/);
});

test('GPU revision is independent of CPU/compat settings, persisted, probed and reversible',async t=>{
 const {lib,compute,calls}=setup(t);lib.compute=compute;
 let resets=0;lib.pool={queue:[],resetWindowsWorker(){resets++}};
 lib.store.saveChannelLimit(2);
 compute.observed({device:'CUDA0',name:'old context'});
 for(const invalid of ['cpu','cuda-compat','../legacy',null,{},0])await a.rejects(compute.selectEngine(invalid));
 a.equal((await compute.selectEngine('legacy')).actual,null);
 a.equal(resets,1);a.equal(compute.mode,'cuda-legacy');
 a.deepEqual(calls[0].args,['--gpu','--gpu-legacy','--gpu-info']);
 const again=new VoiceCompute(lib,{platform:'win32'});
 a.equal(again.snapshot().engine,'legacy');a.deepEqual(again.args(),['--gpu','--gpu-legacy']);
 a.equal(require('../voice-compute').isCudaMode(again.mode),true);
 const mac=new VoiceCompute(lib,{platform:'darwin'});a.deepEqual(mac.args(),[]);
 await a.rejects(mac.selectEngine('legacy'));
 await compute.selectEngine('optimized');
 a.equal(resets,2);a.equal(lib.store.channelLimit(),2);a.equal(compute.mode,'cuda');
 a.deepEqual(calls[1].args,['--gpu','--gpu-info']);
 a.equal(new VoiceCompute(lib,{platform:'win32'}).mode,'cuda');
});
test('failed or raced switches cannot interrupt the old engine or leave stale preferences',async t=>{
 const {lib,compute}=setup(t,{exists:f=>!f.includes('cudart')});
 lib.pool={queue:[],resetWindowsWorker(){a.fail('must not close the old engine')}};
 await a.rejects(compute.selectEngine('legacy'),/缺失/);
 compute.exists=()=>true;
 compute.probe=(e,argv,o,cb)=>cb(null,'{"devices":[]}');
 await a.rejects(compute.selectEngine('legacy'),/CUDA/);
 lib.pool.active={};await a.rejects(compute.selectEngine('legacy'),/生成/);lib.pool.active=null;
 lib.isLive=()=>true;await a.rejects(compute.selectEngine('legacy'),/直播/);lib.isLive=()=>false;
 let finish;compute.probe=(e,argv,o,cb)=>{finish=()=>cb(null,'{"devices":[{"name":"CUDA0","description":"GPU","totalMB":8192}]}')};
 const pending=compute.selectEngine('legacy');
 await a.rejects(compute.selectEngine('optimized'),/切换/);
 lib.pool.queue.push({});finish();await a.rejects(pending,/生成/);
 a.equal(compute.mode,'cuda');a.equal(compute.switching,false);
 a.equal(new VoiceCompute(lib,{platform:'win32'}).mode,'cuda');
});
test('switching after a two-lane job drops old warm keys and both reference caches',async t=>{
 const {lib,pool,run,children}=windowsPool(t);lib.pool=pool;
 pool.setMaxChannels(2);const warm=run('warm','M',{warm:true});
 children[0].done('warm','x');await warm;
 const active=run('live');
 await a.rejects(lib.compute.selectEngine('legacy'),/生成/);a.equal(children[0].killed,undefined);
 children[0].done('live','x');await active;
 await lib.compute.selectEngine('legacy');
 a.equal(children[0].killed,'SIGTERM');a.equal(pool.lanes.length,2);
 a.ok(pool.lanes.every(l=>!l.loaded&&!l.profile&&!l.child));a.equal(pool.warmReq,null);
 const next=run('new','M',{computeMode:lib.compute.mode,warm:true});
 a.deepEqual(children[1].args,['--gpu','--gpu-legacy','--batch=2']);a.ok(children[1].sent[0].refWav);
 children[1].done('new','x');await next;
});
