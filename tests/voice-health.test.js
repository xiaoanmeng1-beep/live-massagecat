'use strict';
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {VoiceHealth,findings}=require('../voice-health'),Pool=require('../resident-voice');
function rig(){let at=10000;const lib={engine:'/fixture/models',windowsWorker:()=>'/fixture/worker',pool:{queue:[]}};
 const h=new VoiceHealth(lib,{platform:'win32',now:()=>at,save:false});lib.health=h;return {h,lib,tick:n=>at+=n}}
t('阶段时长、分块进展、真实资源指标分开；报告不包含文本、录音、路径和原始错误',()=>{
 const {h,tick}=rig();h.queued({id:'a',text:'SECRET_TEXT',refWav:'SECRET_AUDIO',warm:true});
 h.phase('a','loading');tick(2200);h.phase('a','preparing');tick(34000);h.phase('a','generating');tick(80000);
 h.telemetry('a',{phase:'chunk-start',chunk:1,chunks:3,cpuMs:10,freeMB:900,rssMB:4329,secret:'TOKEN'});tick(2000);
 h.telemetry('a',{phase:'decode-compute',cpuMs:3010,freeMB:900,rssMB:4329});tick(120000);
 h.finish('a',Error('timeout /private/path SECRET'));
 const j=h.snapshot().tasks[0];a.equal(j.spans.loading,2200);a.equal(j.chunk,1);a.equal(j.status,'timeout');
 a.match(j.findings.join(' '),/计算解码波形/);a.match(j.findings.join(' '),/系统可用 900/);
 a.doesNotMatch(JSON.stringify(h.snapshot()),/SECRET|TOKEN|private\/path|refWav/);
});
t('取消不报告故障，退出码记录兼容错误；无资源数据不编造硬件原因',()=>{
 const {h}=rig();h.queued({id:'a'});h.finish('a',Object.assign(Error('cancel'),{cancelled:true}));
 a.equal(h.task('a').status,'cancelled');
 h.queued({id:'b'});h.finish('b',Error('native failure'),{exitCode:-1073741795});
 a.match(findings(h.task('b')).join(' '),/CPU 指令执行异常/);
 a.doesNotMatch(findings(h.task('b')).join(' '),/疑似内存压力|疑似计算耗时/);
});
t('已结束任务不接受晚到进度；采样、历史有界；重复入队不清空前次执行证据',()=>{
 const {h,tick}=rig();h.queued({id:'a'});
 for(let n=0;n<1000;n++){tick(2000);h.telemetry('a',{phase:'sample',cpuMs:n});h.phase('a','generating')}
 a.equal(h.task('a').samples.length,180);a.equal(h.task('a').timeline.length,300);
 h.queued({id:'a'});a.equal(h.task('a').samples.length,180);h.finish('a',null);h.phase('a','loading');a.equal(h.task('a').phase,'generating');
 for(let n=0;n<60;n++){h.queued({id:'b'+n});h.finish('b'+n,null)}a.equal(h.tasks.length,24);
});
t('自检只使用现有队列、固定测试句，返回WAV后才成功；忙碌时不另开模型',async()=>{
 const {h,lib}=rig();let calls=0;lib.pool.active={};await a.rejects(h.test(),/现有语音任务/);a.equal(calls,0);
 lib.pool.active=null;lib.options=()=>({engine:'base',refId:'source'});
 lib.pool.run=async(req,priority)=>{calls++;a.equal(priority,3);a.equal(req.healthTest,true);const b=Buffer.alloc(46);b.write('RIFF');b.write('WAVE',8);return b};
 await h.test();a.equal(calls,2);a.match(h.testMessage,/两次合成均返回/);a.equal(h.testing,false);
 lib.pool.run=async()=>Buffer.alloc(0);await h.test();a.match(h.testMessage,/校验失败/);
});
t('自检取消只取消自己的任务，不影响当前正式任务；重复点击不重复运行',async()=>{
 const {h,lib}=rig();lib.options=()=>({engine:'base'});let reject,calls=0,id;
 lib.pool.run=req=>{calls++;id=req.id;return new Promise((_,r)=>reject=r)};
 lib.pool.cancel=next=>{a.equal(next,id);reject(Object.assign(Error('cancel'),{cancelled:true}))};
 const p=h.test();await h.test();a.equal(calls,1);h.cancelTest();await p;a.equal(h.testMessage,'已取消自检');
});
t('启动检查区分文件大小和SHA，探针失败不报健康',async ctx=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-health-'));ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const h=new VoiceHealth({engine:dir,windowsWorker:()=>'/worker'},{save:false,platform:'win32',probe:(_p,args,_o,cb)=>cb(args[0]==='--version'?Error('dll'):null,'compat-x64')});
 await h.scan();a.equal(h.check.profile,'compat-x64');a.equal(h.check.engine,'failed');a.equal(h.check.state,'error');a.ok(h.check.files.every(f=>!f.sizeOK&&f.hash==='not-checked'));
});
t('Lane 收到 health 消息不误判为音频完成，多个任务按ID隔离',async()=>{
 const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 const {h,lib}=rig();lib.python=()=>'/python';
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){},pid:10});
 let finished=0;const lane=new Pool.Lane(lib,()=>finished++,()=>child);
 lane.begin({req:{id:'a',engine:'base'}});child.stdout.write(JSON.stringify({id:'a',health:{phase:'decode-compute',cpuMs:20,rssMB:4000}})+'\n');
 child.stdout.write(JSON.stringify({id:'stale',health:{phase:'loading'}})+'\n');
 a.equal(finished,0);a.equal(h.task('a').phase,'decode-compute');
 child.stdout.write(JSON.stringify({id:'a',done:true,wav:'AA=='})+'\n');a.equal(finished,1);lane.close();
});
t('基础检查不并行重入；验证期间跳过重新扫描',async()=>{
 const {h}=rig();let scans=0,done;h.inspect=()=>{scans++;return new Promise(r=>done=r)};
 const p=h.scan(),q=h.scan();a.equal(scans,1);done();await Promise.all([p,q]);
 h.verifying=true;await h.scan();a.equal(scans,1);
});
t('真实Lane六分钟时限记录超时与最后解码阶段，不伪装模型加载失败',async ctx=>{
 ctx.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 const lib={engine:'/fixture',python:()=>'/python'};
 const h=lib.health=new VoiceHealth(lib,{save:false,platform:'win32'});
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),pid:17,kill(){this.emit('exit',1);return true}});
 const pool=lib.pool=new Pool(lib,{makeLane:notify=>new Pool.Lane(lib,notify,()=>child)});ctx.after(()=>{pool.close();h.close()});
 const pending=pool.run({id:'timed',engine:'design'},1),rejected=a.rejects(pending,/执行超时/);
 child.stdout.write(JSON.stringify({id:'timed',health:{phase:'decode-compute',cpuMs:100,rssMB:4300}})+'\n');
 ctx.mock.timers.tick(360000);await rejected;
 a.equal(h.task('timed').status,'timeout');a.equal(h.task('timed').phase,'decode-compute');
 a.equal(h.task('timed').exitCode,1);
});
t('界面通知故障不打断生成；跨PID的CPU计时不混算',()=>{
 const {h,tick}=rig();h.onChange=()=>{throw Error('window closed')};
 h.queued({id:'a'});h.phase('a','generating',{pid:1});h.telemetry('a',{phase:'sample',cpuMs:100000});tick(2000);
 h.phase('a','starting',{pid:2});h.telemetry('a',{phase:'sample',cpuMs:5});tick(2000);
 h.telemetry('a',{phase:'sample',cpuMs:2005});
 const lines=h.snapshot().tasks[0].findings.join(' ');a.match(lines,/1.00 个逻辑核/);
});
t('完整校验能区分同大小损坏文件；忙碌时不读整份模型',async ctx=>{
 const m=require('../app/tts/windows-model.json'),saved=m.files,dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-health-hash-'));
 const expected=require('node:crypto').createHash('sha256').update('GOOD').digest('hex');
 m.files=[{name:'fixture.gguf',size:4,sha256:expected}];
 ctx.after(()=>{m.files=saved;fs.rmSync(dir,{recursive:true,force:true})});
 fs.writeFileSync(path.join(dir,'fixture.gguf'),'EVIL');
 const lib={engine:dir,windowsWorker:()=>'/worker',pool:{queue:[]}};
 const h=new VoiceHealth(lib,{save:false,platform:'win32',probe:(_p,args,_o,cb)=>cb(null,args[0]==='--cpu-profile'?'compat-x64':'version')});
 ctx.after(()=>h.close());await h.verify();a.equal(h.check.files[0].sizeOK,true);a.equal(h.check.files[0].hash,'mismatch');a.equal(h.check.state,'error');
 fs.writeFileSync(path.join(dir,'fixture.gguf'),'GOOD');await h.verify();a.equal(h.check.files[0].hash,'ok');
 lib.pool.active={};await a.rejects(h.verify(),/当前有语音任务/);
});
t('只记录实际WAV时长，不把长话术正常计算误当慢，也不导出音频',()=>{
 const {h}=rig(),b=Buffer.alloc(48044);
 b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);
 b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(48000,40);
 h.queued({id:'wav',text:'价格测试'});h.finish('wav',null,{bytes:b});
 a.equal(h.task('wav').outputSeconds,1);a.equal(h.task('wav').textChars,4);
 a.ok(!JSON.stringify(h.snapshot()).includes('RIFF'));
});
