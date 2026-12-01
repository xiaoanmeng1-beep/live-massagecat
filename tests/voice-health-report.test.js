'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {VoiceHealth,shortReport}=require('../voice-health');
const {execution,sanitize,diagnosticReport}=require('../voice-health-report');
function rig(t,opts={}){
 let now=10000;const lib={engine:'/fixture/models',reference:{refText:'私有参考台词'},pool:{queue:[],active:null}};
 const h=lib.health=new VoiceHealth(lib,{save:false,platform:'win32',now:()=>now,...opts});
 h.hardware={cpu:'fixture',logicalCores:4,totalMB:16384};t.after(()=>h.close());
 return {h,lib,tick:ms=>now+=ms,now:()=>now};
}
function run(r,id='speech'){
 r.h.queued({id,text:'私有合成台词'});r.h.phase(id,'starting',{pid:12});r.h.phase(id,'generating');
}
function sample(r,i,extra={},id='speech'){
 r.h.telemetry(id,{diagnosticVersion:1,operation:'predictor',operationMs:100,frames:i,frameAgeMs:20,generationMs:i*4000,
  cpuMs:i*5000,threads:2,freeMB:3482,rssMB:4300,commitUsedMB:6000,commitLimitMB:20000,...extra});
}
test('实测帧推进低于实时，即使CPU不满载也给出慢的证据，不谎称硬件损坏',t=>{
 const r=rig(t);run(r);for(let i=0;i<=25;i++){sample(r,i);if(i<25)r.tick(4000)}
 const j=r.h.task('speech'),e=execution(j,r.now());
 a.equal(e.code,'SLOW_FRAME_PROGRESS');a.equal(e.framesPerSecond,.25);a.equal(e.computeSecondsPerAudioSecond,50);
 a.equal(e.encodedAudioSeconds,2);a.equal(e.frames,25);
 const result=shortReport(j,{files:[]},r.h.hardware,{limited:true,now:r.now()});
 a.match(result.title,/速度低于实时/);a.equal(result.outcome,'failed');a.match(result.detail,/50.0 秒计算/);a.equal(result.cpu.state,'not-observed');
});
test('具体首轮算子长时间不返回，与持续生成帧分开报告',t=>{
 const r=rig(t);run(r);sample(r,0,{operation:'prefill'});r.tick(45000);
 sample(r,0,{operation:'prefill',operationMs:45000,frameAgeMs:45000,generationMs:45000,cpuMs:56250});
 const e=execution(r.h.task('speech'),r.now());a.equal(e.code,'LONG_NATIVE_OPERATION');a.match(e.title,/talker_forward_prefill/);a.match(e.detail,/45 秒/);
 a.doesNotMatch(e.title,/CPU.*损坏|死锁/);
});
test('没有帧推进和心跳丢失分别识别；取消回调tokens不当作真实帧',t=>{
 const r=rig(t);run(r);r.h.phase('speech','generating',{tokens:999});
 a.equal(execution(r.h.task('speech'),r.now()).code,'MISSING_NATIVE_PROGRESS');
 sample(r,0,{operation:'idle',operationMs:20000,frameAgeMs:45000,generationMs:45000});
 a.equal(execution(r.h.task('speech'),r.now()).code,'NO_FRAME_PROGRESS');
 r.tick(12000);a.equal(execution(r.h.task('speech'),r.now()).code,'HEARTBEAT_LOST');
});
test('PID和执行段切换不混算速率、资源或旧的原生步骤',t=>{
 const r=rig(t);run(r);sample(r,100);r.tick(20000);
 r.h.phase('speech','starting',{pid:12});r.h.phase('speech','generating');
 a.equal(execution(r.h.task('speech'),r.now()).code,'MISSING_NATIVE_PROGRESS');
 sample(r,0);r.tick(1000);sample(r,1);
 a.equal(execution(r.h.task('speech'),r.now()).framesPerSecond,null);
});
test('保留原始错误、退出信号及日志，敏感文本和凭据脱敏，数量有界',t=>{
 const r=rig(t);run(r);
 for(let i=0;i<100;i++)r.h.nativeLog('speech','[Perf] '+i+' ms');
 r.h.nativeLog('speech','bad_alloc 私有合成台词 私有参考台词 token=secret-token');
 r.h.nativeLog('speech','failed "C:\\Users\\Some User\\model.bin" https://example.test/hook/ABC');
 r.h.terminating('speech','execution-timeout','SIGKILL');r.h.finish('speech',Error('timeout /private/model ggml graph failure'));
 const j=r.h.lastFailure;a.equal(j.logs.length,60);a.match(j.error.message,/ggml graph failure/);a.equal(j.termination.reason,'execution-timeout');
 const report=diagnosticReport({version:'test',hardware:r.h.hardware,reference:r.lib.reference,check:{},job:j,result:shortReport(j,{},r.h.hardware),now:r.now()});
 a.match(report,/VOICE_DIAG_V1/);a.match(report,/bad_alloc/);a.match(report,/SIGKILL/);
 a.doesNotMatch(report,/私有合成台词|私有参考台词|secret-token|Some User|example.test|private\/model/);
 a.ok(report.length<250000);
});
test('错误脱敏跨换行与路径，保留可定位函数和错误码',()=>{
 const s=sanitize('qt_synthesize ERROR 0xc0000017\nBearer mytoken\nUser: abc@example.com\nC:\\Users\\X\\data\nref_text=private words\n[Perf] 300 ms');
 a.match(s,/0xc0000017/);a.match(s,/qt_synthesize/);a.doesNotMatch(s,/mytoken|abc@|Users|private words/);
 a.equal(sanitize('x'.repeat(70000)),'[超长日志已省略]');
});
test('重启后保留原生卡点、错误和资源计数，但不复活运行任务',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'health-report-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const lib={engine:path.join(dir,'models'),pool:{queue:[]}};
 const h=new VoiceHealth(lib,{save:true,platform:'win32',now:()=>10000});
 h.queued({id:'old',warm:true});h.telemetry('old',{diagnosticVersion:1,operation:'prefill',operationMs:60000,frames:0,cpuMs:20000,pageFaults:10,ioReadBytes:30});
 h.nativeLog('old','ggml: allocation failed');h.finish('old',Error('bad_alloc'));h.close();
 const next=new VoiceHealth(lib,{save:true,platform:'win32'});t.after(()=>next.close());
 a.equal(next.lastFailure.native.operation,'prefill');a.equal(next.lastFailure.samples[0].ioReadBytes,30);
 a.match(next.lastFailure.error.message,/bad_alloc/);a.equal(next.lastFailure.logs.length,1);a.equal(next.tasks.length,0);
});
test('旧版失败缺少原生进度：自动补采一轮，并把旧失败附在报告中',async t=>{
 const r=rig(t);r.h.queued({id:'old',warm:true});r.h.finish('old',Error('语音任务执行超时（6分钟）'));
 r.h.scan=async()=>r.h.check={state:'basic-ok',files:[]};r.h.verify=async()=> 'complete';
 r.lib.options=()=>({engine:'base'});let runs=0;
 r.lib.pool.run=async req=>{runs++;r.h.queued(req);r.h.telemetry(req.id,{diagnosticVersion:1,operation:'prefill',operationMs:5000});r.h.finish(req.id,Error('ggml prefill compute failed'));throw Error('ggml prefill compute failed')};
 r.h.pause=async()=>{await Promise.resolve()};
 const d=await r.h.diagnose();a.equal(runs,1);a.match(d.reportText,/ggml prefill compute failed/);a.match(d.reportText,/previousFailure/);a.match(d.reportText,/6分钟/);
});
test('检查结束自动生成报告，即使文件缺失，也包含检查结果而非空泛成功',async t=>{
 const r=rig(t);r.h.scan=async()=>r.h.check={state:'error',files:[{name:'fixture.gguf',sizeOK:false}]};
 const d=await r.h.diagnose();a.match(d.reportText,/fixture.gguf/);a.match(d.reportText,/NO_TASK/);a.equal(d.result.outcome,'failed');
});
test('真实Lane按行接收stderr，跨数据块秘密不泄漏，下个任务不继承旧错误',t=>{
 const Pool=require('../resident-voice'),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 const r=rig(t);r.lib.python=()=>'/python';
 const c=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),pid:10,kill(){}});
 const lane=new Pool.Lane(r.lib,(j,e,b)=>r.h.finish(j.req.id,e,{bytes:b}),()=>c);t.after(()=>lane.close());
 lane.begin({req:{id:'one',text:'私有合成台词',engine:'base'}});c.stderr.write('error 私有');c.stderr.write('合成台词\n');
 c.stdout.write(JSON.stringify({id:'one',error:'first failure'})+'\n');
 lane.begin({req:{id:'two',engine:'base'}});c.emit('exit',1,'SIGTERM');
 a.doesNotMatch(JSON.stringify(r.h.task('one')),/私有合成台词/);a.match(r.h.task('two').error.message,/进程已退出/);a.equal(r.h.task('two').logs.length,0);
});
