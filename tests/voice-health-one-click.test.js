'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const {VoiceHealth,shortReport}=require('../voice-health');
function wav(){const b=Buffer.alloc(48044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(48000,40);for(let i=44;i<b.length;i+=2)b.writeInt16LE(Math.round(Math.sin(i/40)*6000),i);return b}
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
 a.equal(result.phase,'done');a.equal(result.result.title,'本次有音频输出，原先故障尚未复现');a.deepEqual(r.counts(),{runs:1,verifies:1,cancels:[]});
 a.equal(r.h.tasks.length,1);a.equal(r.h.tasks[0].kind,'selftest');
 a.equal(result.result.cpu.state,'unknown');a.match(result.result.cpu.title,/证据不足/);
});
test('没有连接直播但正在自动预热：直接检查，不再抛出忙碌拦截',async t=>{
 const r=rig(t);active(r);const result=await r.h.diagnose();
 a.match(result.result.title,/CPU 侧问题/);a.equal(result.result.cpu.state,'problem');a.equal(result.result.memory.state,'not-observed');
 a.match(result.result.detail,/计算声音波形/);a.deepEqual(r.counts(),{runs:0,verifies:0,cancels:[]});
 a.equal(r.lib.pool.active.req.id,'existing');a.equal(r.h.task('existing').status,'running');
});
test('CPU与内存都出现问题时，一次检查同时给两项结论和解决建议',async t=>{
 const r=rig(t);active(r,{freeMB:300,commitUsedMB:19600});const result=(await r.h.diagnose()).result;
 a.equal(result.title,'CPU 和内存都有问题');a.match(result.cpu.advice,/CPU/);a.match(result.memory.advice,/内存|通道/);
 a.equal(result.cpu.state,'problem');a.equal(result.memory.state,'problem');
});
test('现有生成完成后直接报告，不再让用户选择任务或重复生成',async t=>{
 const r=rig(t);const sample=active(r,{warm:false});r.onTick(()=>{sample();if(r.now()>=30000){r.h.finish('existing',null,{bytes:wav()});r.lib.pool.active=null}});
 const result=await r.h.diagnose();a.match(result.result.title,/有音频输出/);a.equal(r.counts().runs,0);
});
test('预热很快结束时自动接着检查文件与短句，用户不需要再点一步',async t=>{
 const r=rig(t);active(r);r.onTick(()=>{r.h.finish('existing',null);r.lib.pool.active=null});
 const result=await r.h.diagnose();a.equal(result.result.title,'本次有音频输出，原先故障尚未复现');a.equal(r.counts().runs,1);a.equal(r.counts().verifies,1);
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
test('错误和无效音频以结论返回，保留脱敏原始错误供定位',async t=>{
 const r=rig(t);r.lib.pool.run=async()=>{throw Error('ggml graph compute failed /private/path token=SECRET')};
 const result=await r.h.diagnose();a.equal(result.phase,'done');a.match(result.result.title,/引擎异常/);a.doesNotMatch(JSON.stringify(result),/SECRET|private\/path/);a.match(result.reportText,/ggml graph compute failed/);
 r.lib.pool.run=async()=>Buffer.alloc(0);a.equal((await r.h.diagnose()).result.title,'引擎没有生成有效音频');
});
test('重复点击共享检查，优先分析原来的真实失败而非再运行模型',async t=>{
 const r=rig(t);let unblock;r.h.scan=()=>new Promise(resolve=>unblock=()=>{r.h.check={state:'basic-ok',files:[{sizeOK:true}]};resolve()});
 r.h.queued({id:'old'});r.h.telemetry('old',{diagnosticVersion:1,operation:'decode-allocate'});r.h.finish('old',Error('OOM'));
 const first=r.h.diagnose(),second=r.h.diagnose();a.equal(first,second);unblock();await first;
 a.equal(r.h.diagnostic.result.source,'recorded-failure');a.equal(r.h.diagnostic.result.memory.state,'problem');a.equal(r.counts().runs,0);
 const third=r.h.diagnose();a.notEqual(third,first);unblock();await third;a.equal(r.counts().runs,0);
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
 const result=await h.diagnose();a.equal(result.result.title,'本次有音频输出，原先故障尚未复现');a.equal(result.result.memory.state,'not-observed');
 a.equal(lib.pool.active,undefined);a.equal(h.tasks.length,1);a.equal(h.tasks[0].status,'complete');a.equal(h.tasks[0].outputSeconds,1);
});
test('全静音文件头合法也报告失败，不显示生成成功',async t=>{
 const r=rig(t),silent=wav();silent.fill(0,44);
 r.lib.pool.run=req=>{r.h.queued(req);r.h.finish(req.id,null,{bytes:silent});return Promise.resolve(silent)};
 const result=(await r.h.diagnose()).result;a.equal(result.outcome,'failed');a.match(result.title,/静音/);a.equal(r.h.tasks[0].status,'audio-error');
});
test('没有返回声音但进程宣称结束时，实际任务仍判为生成失败',async t=>{
 const r=rig(t);active(r,{warm:false});r.onTick(()=>{r.h.finish('existing',null);r.lib.pool.active=null});
 const result=(await r.h.diagnose()).result;a.equal(result.outcome,'failed');a.match(result.title,/没有生成有效音频/);
});
test('生成超时而CPU和内存未定位时，不把硬件分项当总体通过',async t=>{
 const r=rig(t),sample=active(r);r.onTick(()=>{sample();const j=r.h.task('existing');j.samples.forEach(s=>s.cpuMs=0)});
 const result=(await r.h.diagnose()).result;a.equal(result.outcome,'failed');a.match(result.title,/未生成完成/);
 a.doesNotMatch(result.title,/通过|成功|正常/);a.match(result.cpu.title,/不等于生成正常/);a.match(result.memory.title,/不等于生成正常/);
});
test('只有预热结束或文件检查通过，尚无音频也不通过',()=>{
 const check={state:'basic-ok',files:[]},hw={};
 const warm=shortReport({kind:'warm',status:'complete',phase:'finishing',created:1,ended:100},check,hw);
 a.equal(warm.outcome,'inconclusive');a.match(warm.title,/只完成预热/);
 const empty=shortReport(null,check,hw);a.equal(empty.outcome,'inconclusive');a.match(empty.title,/未取得语音/);
});
test('保留最近失败跨应用重启，忽略文件里的原文/音频/未知字段',async ctx=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-failure-'));
 const lib={engine:path.join(dir,'models'),pool:{queue:[]}};const h=new VoiceHealth(lib,{platform:'win32'});
 h.queued({id:'real',text:'SECRET'});h.phase('real','decode-compute');h.finish('real',Error('OOM SECRET'));h.close();
 const file=path.join(dir,'voice-health.json'),json=JSON.parse(fs.readFileSync(file));json.lastFailure.secret='SECRET';json.lastFailure.samples=[{at:1,phase:'decoding',secret:'SECRET'}];fs.writeFileSync(file,JSON.stringify(json));
 const next=new VoiceHealth(lib,{platform:'win32'});ctx.after(()=>{next.close();fs.rmSync(dir,{recursive:true,force:true})});
 a.equal(next.lastFailure.status,'memory-error');a.equal(next.tasks.length,0);a.doesNotMatch(JSON.stringify(next.snapshot()),/SECRET/);
});
test('检查进度有真实阶段与时间，卡住时不伪装已完成100%',async t=>{
 const r=rig(t);active(r);const seen=[];r.h.onChange=s=>{if(s.diagnostic.progress)seen.push(structuredClone(s.diagnostic))};
 await r.h.diagnose();a.ok(seen.some(s=>s.progress.step===1));a.ok(seen.some(s=>s.progress.step===3));a.ok(seen.some(s=>s.progress.step===4));
 const computing=seen.filter(s=>s.phase==='checking'&&s.progress.step===3);a.ok(computing.length>1);
 a.equal(computing[0].progress.startedAt,10000);a.ok(computing.every(s=>s.progress.total===undefined));
});
test('未知进度消息不再提前结束ResidentVoice任务',()=>{
 const Pool=require('../resident-voice'),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),pid:12,kill(){}});let finishes=0;
 const lane=new Pool.Lane({engine:'/fixture',python:()=>'/python'},()=>finishes++,()=>child);
 lane.begin({req:{id:'p',engine:'base'}});child.stdout.write(JSON.stringify({id:'p',progress:40})+'\n');a.equal(finishes,0);a.ok(lane.job);
 child.stdout.write(JSON.stringify({id:'p',done:true,wav:wav().toString('base64')})+'\n');a.equal(finishes,1);lane.close();
});
test('一键真实文件校验的进度来自读取字节，达到文件总长才是100%',async ctx=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const manifest=require('../app/tts/windows-model.json'),saved=manifest.files,dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-progress-'));
 const bytes=Buffer.alloc(1024*1024,7);fs.writeFileSync(path.join(dir,'model.gguf'),bytes);manifest.files=[{name:'model.gguf',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}];
 const lib={engine:dir,windowsWorker:()=>'/worker',options:()=>({engine:'base'}),pool:{queue:[],active:null}};
 const h=new VoiceHealth(lib,{platform:'win32',save:false,probe:(_p,args,_o,cb)=>cb(null,args[0]==='--cpu-profile'?'compat-x64':'version')});
 const seen=[];h.onChange=s=>{if(s.diagnostic.progress?.total)seen.push({...s.diagnostic.progress})};
 lib.pool.run=req=>{h.queued(req);h.finish(req.id,null,{bytes:wav()});return Promise.resolve(wav())};
 ctx.after(()=>{h.close();manifest.files=saved;fs.rmSync(dir,{recursive:true,force:true})});
 await h.diagnose();a.ok(seen.some(p=>p.completed>0&&p.completed<p.total));a.ok(seen.some(p=>p.completed===bytes.length));
 a.ok(seen.every(p=>p.total===bytes.length&&p.completed<=p.total));
});
test('预热六分钟超时后点击检查直接分析原始卡点，不让用户再跑一次预热',async t=>{
 const r=rig(t);r.h.queued({id:'warm-timeout',warm:true});r.h.phase('warm-timeout','decode-compute');r.h.telemetry('warm-timeout',{diagnosticVersion:1,operation:'codec'});r.h.finish('warm-timeout',Error('语音任务执行超时（6分钟）'));
 const result=(await r.h.diagnose()).result;a.equal(result.source,'recorded-failure');a.equal(result.outcome,'failed');
 a.match(result.title,/预热失败/);a.match(result.detail,/生成已超时/);a.equal(r.counts().runs,0);
});
test('有历史失败时，即使另一次测试有音频也不覆盖实际失败证据',()=>{
 const prior={id:'failed',kind:'preview',status:'memory-error',phase:'decode-allocate',created:1,ended:100,samples:[]};
 const probe={id:'test',kind:'selftest',status:'complete',phase:'finishing',created:200,ended:300,audio:{valid:true,seconds:1}};
 const report=shortReport(probe,{state:'basic-ok',files:[]},{},{previousFailure:prior});
 a.equal(report.source,'recorded-failure');a.equal(report.outcome,'failed');a.equal(report.memory.state,'problem');a.match(report.detail,/未复现原先故障/);
});
test('六分钟预热失败使用该次真实采样分开判断CPU、内存和两者并存',async t=>{
 for(const [cores,freeMB,commitUsedMB,cpu,memory] of [[1.8,4000,8000,'problem','not-observed'],[.1,300,19600,'not-observed','problem'],[1.8,300,19600,'problem','problem']]){
  const r=rig(t);active(r,{freeMB,commitUsedMB});const start=r.now();
  r.onTick(()=>r.h.telemetry('existing',{diagnosticVersion:1,operation:'codec',cpuMs:(r.now()-start)*cores,threads:2,freeMB,commitUsedMB,commitLimitMB:20000}));
  for(let n=0;n<180;n++)await r.h.pause(2000);
  r.h.finish('existing',Error('语音任务执行超时（6分钟）'));r.lib.pool.active=null;
  const result=(await r.h.diagnose()).result;a.equal(result.source,'recorded-failure');a.equal(result.outcome,'failed');
  a.equal(result.cpu.state,cpu);a.equal(result.memory.state,memory);a.equal(r.counts().runs,0);a.match(result.detail,/360 秒/);
 }
});
