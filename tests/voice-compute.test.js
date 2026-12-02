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
test('GPU selection persists without changing channel count, source or scenes',async t=>{
 const {lib,compute,calls}=setup(t);lib.store.saveChannelLimit(2);
 a.equal(compute.mode,'cpu');a.equal((await compute.state()).devices[0].totalMB,4096);
 a.equal((await compute.set('cuda')).mode,'cuda');a.deepEqual(compute.args(),['--gpu']);
 a.equal(new VoiceCompute(lib,{platform:'win32'}).mode,'cuda');a.equal(lib.store.channelLimit(),2);a.equal(lib.store.source(),null);
 a.deepEqual(calls[0].args,['--gpu','--gpu-info']);a.equal(calls[0].opts.windowsHide,true);
 await compute.set('cpu');a.deepEqual(compute.args(),[]);
});
test('missing GPU library/driver/device and malformed probes do not persist CUDA or claim CPU fallback',async t=>{
 for(const options of [{exists:()=>false},{probe:(e,a,o,cb)=>cb(Object.assign(Error('fixture'),{code:3}))},
  {probe:(e,a,o,cb)=>cb(null,'{"devices":[]}')},{probe:(e,a,o,cb)=>cb(null,'{}')},
  {probe:(e,a,o,cb)=>cb(null,'{"devices":[{"name":"CPU","description":"fake","totalMB":16384}]}')}]){
  const {lib,compute}=setup(t,options);await a.rejects(compute.set('cuda'));a.equal(lib.store.computeMode(),'cpu');a.equal(compute.mode,'cpu');
 }
});
test('persisted GPU mode remains explicit when hardware disappears; user can select CPU',async t=>{
 const {lib}=setup(t);lib.store.saveComputeMode('cuda');const compute=new VoiceCompute(lib,{platform:'win32',exists:()=>false});
 const s=await compute.state();a.equal(s.mode,'cuda');a.equal(s.available,false);a.equal(s.actual,null);
 await compute.set('cpu');a.equal(compute.mode,'cpu');
});
test('concurrent hardware probes share one process and all callers receive a state',async t=>{
 let reply;const {compute}=setup(t,{probe:(e,a,o,cb)=>{reply=cb}});
 const first=compute.inspect(),second=compute.inspect();reply(null,'{"devices":[]}');
 const states=await Promise.all([first,second]);for(const s of states){a.equal(s.available,false);a.equal(s.mode,'cpu')}
});
test('mode values are allowlisted, Mac hides Windows-only controls, no guessed actual device',async t=>{
 const {lib,compute}=setup(t);for(const value of ['CUDA0','auto','../../bad',null,{}])await a.rejects(compute.set(value));
 const mac=new VoiceCompute(lib,{platform:'darwin'});a.equal((await mac.state()).supported,false);await a.rejects(mac.set('cuda'));
 await compute.set('cuda');a.equal(compute.snapshot().actual,null);compute.observed({device:'CUDA0',name:'fixture GPU'});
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
  compute:{args:mode=>mode==='cuda'?['--gpu']:[],observed:info=>seen.push(info)},health:{queued(){},phase(){},backend:(id,info)=>seen.push({id,...info})}};
 const spawn=(exe,args)=>{const c=new EventEmitter();Object.assign(c,{args,pid:100+children.length,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:s=>{c.killed=s}});children.push(c);return c};
 const lane=new Lane(lib,()=>{},spawn);t.after(()=>lane.close());
 lane.begin({req:{id:'one',engine:'base',refId:'r',computeMode:'cuda'}});a.deepEqual(children[0].args,['--gpu']);
 children[0].stdout.write(JSON.stringify({id:'one',backend:{device:'CUDA0',name:'fixture GPU'}})+'\n');
 a.equal(seen[0].device,'CUDA0');a.equal(seen[1].id,'one');lane.finish(null,Buffer.alloc(0));
 lane.begin({req:{id:'two',engine:'base',refId:'r',computeMode:'cpu'}});
 a.equal(children[0].killed,'SIGTERM');a.deepEqual(children[1].args,[]);a.equal(lane.job.req.id,'two');
});
test('GPU allocation errors retain backend and VRAM evidence without blaming system RAM',t=>{
 const {lib}=setup(t);lib.pool={};const h=new VoiceHealth(lib,{save:false,platform:'win32'});t.after(()=>h.close());
 h.queued({id:'gpu',computeMode:'cuda',text:'fixture'});h.backend('gpu',{device:'CUDA0',name:'fixture GPU'});
 h.phase('gpu','generating',{pid:9});h.telemetry('gpu',{gpuFreeMB:12,gpuTotalMB:4096,cpuMs:100,diagnosticVersion:1});
 h.finish('gpu',Error('CUDA out of memory'));const j=h.task('gpu');a.equal(j.status,'gpu-error');
 const old=retainedFailure(j);a.equal(old.computeMode,'cuda');a.equal(old.backend,'CUDA0');a.equal(old.samples[0].gpuTotalMB,4096);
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
 a.ok(require('../package.json').build.files.includes('voice-compute.js'));
 a.match(read('app/index.html'),/voice-compute-view.js/);
});
