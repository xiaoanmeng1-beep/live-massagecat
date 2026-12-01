'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const {VoiceHealth,shortReport}=require('../voice-health');
function wav(){const b=Buffer.alloc(48044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(48000,40);return b}
function rig(ctx){
 let at=10000,tick=()=>{},runs=0,verifies=0,cancels=[];
 const lib={engine:'/fixture',reference:{id:'ref'},options:()=>({engine:'base',refId:'ref'}),pool:{queue:[],active:null}};
 const h=new VoiceHealth(lib,{platform:'win32',save:false,now:()=>at,pause:async ms=>{at+=ms;await tick(ms)}});
 h.hardware={logicalCores:4,totalMB:16384};
 h.scan=async()=>{h.check={state:'basic-ok',engine:'started',files:[{sizeOK:true,hash:'not-checked'}]}};
 h.verify=async()=>{verifies++;h.check.files[0].hash='ok';return 'complete'};
 lib.pool.run=req=>{runs++;h.queued(req);h.phase(req.id,'generating',{pid:1});h.finish(req.id,null,{bytes:wav()});return Promise.resolve(wav())};
 lib.pool.cancel=id=>{cancels.push(id);h.finish(id,Object.assign(Error('cancel'),{cancelled:true}));lib.pool.active=null};
 ctx.after(()=>h.close());
 return {h,lib,now:()=>at,onTick:f=>tick=f,counts:()=>({runs,verifies,cancels})};
}
function active(r,{warm=true,freeMB=4000,commitUsedMB=8000}={}){
 const req={id:'existing',warm,text:'正在生成'};r.lib.pool.active={req};r.h.queued(req);r.h.phase(req.id,'decode-compute',{pid:7});
 const start=r.now();const sample=()=>r.h.telemetry(req.id,{cpuMs:(r.now()-start)*1.8,threads:2,freeMB,commitUsedMB,commitLimitMB:20000});sample();r.onTick(sample);return sample;
}
test('空闲时只点一次：自动校验及生成短句，不播放不入库',async t=>{
 const r=rig(t),result=await r.h.diagnose();
 a.equal(result.phase,'done');a.equal(result.result.title,'本次语音生成成功');a.deepEqual(r.counts(),{runs:1,verifies:1,cancels:[]});
 a.equal(r.h.tasks.length,1);a.equal(r.h.tasks[0].kind,'selftest');
 a.equal(result.result.cpu.state,'unknown');a.match(result.result.cpu.title,/证据不足/);
});
test('没有连接直播但正在自动预热：直接检查，不再抛出忙碌拦截',async t=>{
 const r=rig(t);active(r);const result=await r.h.diagnose();
 a.match(result.result.title,/CPU 侧问题/);a.equal(result.result.cpu.state,'problem');a.equal(result.result.memory.state,'not-observed');
 a.match(result.result.detail,/生成音频/);a.deepEqual(r.counts(),{runs:0,verifies:0,cancels:[]});
 a.equal(r.lib.pool.active.req.id,'existing');a.equal(r.h.task('existing').status,'running');
});
test('CPU与内存都出现问题时，一次检查同时给两项结论和解决建议',async t=>{
 const r=rig(t);active(r,{freeMB:300,commitUsedMB:19600});const result=(await r.h.diagnose()).result;
 a.equal(result.title,'CPU 和内存都有问题');a.match(result.cpu.advice,/CPU/);a.match(result.memory.advice,/内存|通道/);
 a.equal(result.cpu.state,'problem');a.equal(result.memory.state,'problem');
});
test('现有生成完成后直接报告，不再让用户选择任务或重复生成',async t=>{
 const r=rig(t);const sample=active(r,{warm:false});r.onTick(()=>{sample();if(r.now()>=30000){r.h.finish('existing',null,{bytes:wav()});r.lib.pool.active=null}});
 const result=await r.h.diagnose();a.match(result.result.title,/生成成功/);a.equal(r.counts().runs,0);
});
test('预热很快结束时自动接着检查文件与短句，用户不需要再点一步',async t=>{
 const r=rig(t);active(r);r.onTick(()=>{r.h.finish('existing',null);r.lib.pool.active=null});
 const result=await r.h.diagnose();a.equal(result.result.title,'本次语音生成成功');a.equal(r.counts().runs,1);a.equal(r.counts().verifies,1);
});
test('独立检查达到观察时限会收尾并报告卡点，只取消自己',async t=>{
 const r=rig(t);let reject,own;
 r.lib.pool.run=req=>{own=req.id;r.h.queued(req);r.h.phase(req.id,'loading');r.lib.pool.active={req};return new Promise((_,r)=>reject=r)};
 r.lib.pool.cancel=id=>{a.equal(id,own);r.h.finish(id,Object.assign(Error('cancel'),{cancelled:true}));r.lib.pool.active=null;reject(Error('cancel'))};
 const result=await r.h.diagnose();a.match(result.result.title,/加载模型/);a.doesNotMatch(result.result.title,/取消/);a.equal(result.phase,'done');
 a.equal(r.h.task(own).status,'cancelled');a.equal(result.result.cpu.state,'unknown');
});
test('缺模型、模型校验失败均直接给结论，不启动合成',async t=>{
 for(const hash of ['not-checked','mismatch','read-error']){
  const r=rig(t);r.h.scan=async()=>{r.h.check={state:'error',engine:'started',files:[{sizeOK:hash!=='not-checked',hash}]}};
  const result=await r.h.diagnose();a.match(result.result.title,/模型文件/);a.match(result.result.advice,/原安装目录/);a.equal(r.counts().runs,0);
 }
});
test('缺声音来源直接报告设置原因，不谎报CPU或内存故障',async t=>{
 const r=rig(t);r.lib.options=()=>{throw Error('请先在声音来源选择参考 WAV')};
 const result=await r.h.diagnose();a.equal(result.result.title,'声音来源未就绪');a.equal(result.result.cpu.state,'unknown');a.equal(r.counts().runs,0);
});
test('错误和无效音频以结论返回，不展示Electron异常或原始日志',async t=>{
 const r=rig(t);r.lib.pool.run=async()=>{throw Error('secret filesystem crash')};
 const result=await r.h.diagnose();a.equal(result.phase,'done');a.match(result.result.title,/引擎异常/);a.doesNotMatch(JSON.stringify(result),/secret|filesystem/);
 r.lib.pool.run=async()=>Buffer.alloc(0);a.equal((await r.h.diagnose()).result.title,'引擎没有生成有效音频');
});
test('重复点击共享同一次检查，完成后允许重新检查；旧任务不冒充本次结果',async t=>{
 const r=rig(t);let unblock;r.h.scan=()=>new Promise(resolve=>unblock=()=>{r.h.check={state:'basic-ok',files:[{sizeOK:true}]};resolve()});
 r.h.queued({id:'old'});r.h.finish('old',Error('OOM'));
 const first=r.h.diagnose(),second=r.h.diagnose();a.equal(first,second);unblock();await first;
 a.equal(r.h.diagnostic.result.title,'本次语音生成成功');a.equal(r.counts().runs,1);
 const third=r.h.diagnose();a.notEqual(third,first);unblock();await third;a.equal(r.counts().runs,2);
});
test('校验过程中有正式生成到来：自动转为检查现有生成，不再报忙',async t=>{
 const r=rig(t);r.h.verify=async()=>{active(r);return 'busy'};
 const result=await r.h.diagnose();a.equal(result.phase,'done');a.equal(r.counts().runs,0);a.equal(result.result.cpu.state,'problem');
});
test('模型读取检查超时不显示模型完好或继续开始合成',async t=>{
 const r=rig(t);r.h.verify=async()=> 'timed-out';const result=await r.h.diagnose();a.match(result.result.title,/读取检查耗时过长/);a.equal(r.counts().runs,0);
});
test('有排队但无资源采样时，到时给出等待位置，不伪造硬件结论',async t=>{
 const r=rig(t),req={id:'queued'};r.lib.pool.queue=[{req}];r.h.queued(req);
 const result=await r.h.diagnose();a.match(result.result.title,/等待生成开始/);a.equal(result.result.cpu.state,'unknown');a.equal(result.result.memory.state,'unknown');
});
test('启动CPU指令异常和内存退出码在简明结论中保留',()=>{
 const check={state:'error',engine:'failed',files:[]};
 a.match(shortReport(null,{...check,exitCode:0xc000001d},{}).cpu.title,/兼容/);
 a.equal(shortReport(null,{...check,exitCode:0xc0000017},{}).memory.state,'problem');
});
test('真实文件校验遇到忙碌或耗时上限时退出，不将未完成哈希标成通过',async ctx=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const manifest=require('../app/tts/windows-model.json'),saved=manifest.files,dir=fs.mkdtempSync(path.join(os.tmpdir(),'one-click-hash-'));
 const bytes=Buffer.alloc(200000,7);fs.writeFileSync(path.join(dir,'test.gguf'),bytes);
 manifest.files=[{name:'test.gguf',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}];
 const lib={engine:dir,windowsWorker:()=>'/worker',pool:{queue:[],active:{req:{id:'real'}}}};
 const h=new VoiceHealth(lib,{platform:'win32',save:false,probe:(_p,args,_o,cb)=>cb(null,args[0]==='--cpu-profile'?'compat-x64':'version')});
 ctx.after(()=>{h.close();manifest.files=saved;fs.rmSync(dir,{recursive:true,force:true})});
 a.equal(await h.verify({yieldWhenBusy:true}),'busy');a.equal(h.verifying,undefined);
 lib.pool.active=null;h.onChange=s=>{if(s.check.files.some(f=>f.hash==='checking'))lib.pool.active={req:{id:'real'}}};
 a.equal(await h.verify({yieldWhenBusy:true}),'busy');a.equal(h.check.files[0].hash,'not-checked');a.equal(h.verifying,false);
 h.onChange=null;lib.pool.active=null;
 a.equal(await h.verify({yieldWhenBusy:true,deadline:Date.now()-1}),'timed-out');a.equal(h.check.files[0].hash,'not-checked');
 a.equal(await h.verify({yieldWhenBusy:true}),'complete');a.equal(h.check.files[0].hash,'ok');
});
test('一键检查走真实ResidentVoice调度和阶段回报，收到WAV才显示生成成功',async ctx=>{
 const Pool=require('../resident-voice'),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 let at=10000;const lib={engine:'/fixture',python:()=>'/python',options:()=>({engine:'base'})};
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),pid:20,kill(){return true}});
 const h=lib.health=new VoiceHealth(lib,{platform:'win32',save:false,now:()=>at,pause:async ms=>{
  at+=ms;const req=lib.pool.active?.req;if(!req)return;
  child.stdout.write(JSON.stringify({id:req.id,health:{phase:'decode-compute',cpuMs:(at-10000)*.5,threads:2,freeMB:6000,commitUsedMB:7000,commitLimitMB:20000}})+'\n');
  if(at>=34000)child.stdout.write(JSON.stringify({id:req.id,wav:wav().toString('base64')})+'\n');
 }});
 lib.pool=new Pool(lib,{makeLane:notify=>new Pool.Lane(lib,notify,()=>child)});
 h.scan=async()=>{h.check={state:'basic-ok',engine:'started',files:[]}};h.verify=async()=> 'complete';
 ctx.after(()=>{lib.pool.close();h.close()});
 const result=await h.diagnose();a.equal(result.result.title,'本次语音生成成功');a.equal(result.result.memory.state,'not-observed');
 a.equal(lib.pool.active,undefined);a.equal(h.tasks.length,1);a.equal(h.tasks[0].status,'complete');a.equal(h.tasks[0].outputSeconds,1);
});
