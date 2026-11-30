'use strict';
// Local diagnostic. Requires only the Node runtime inside the installed Electron app.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawn}=require('node:child_process'), {createInterface}=require('node:readline'), {StringDecoder}=require('node:string_decoder');
const root=path.dirname(process.execPath),worker=path.join(root,'resources','voice-win','valuation-voice.exe');
const modelDir=path.join(root,'data','qwen3-tts'), logFile=path.join(root,'data','runtime.log');
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), now=()=>Date.now(),mb=n=>Math.round(n/1048576),stamp=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const out=process.env.DIAG_REPORT; function say(s){console.log(s);if(out)fs.appendFileSync(out,s+'\r\n','utf8')}
function event(line){
 try{
  const {message,time}=JSON.parse(line);
  if(typeof message!=='string'||!Number.isFinite(time))return;
  const at=message.indexOf(' {');if(at<0)return;
  const type=message.slice(0,at);
  if(!/^(报价合成引擎：(超时|完成)|直播报价已送往播报调度|直播报价语音：(开始合成|音频就绪|开始播放|播完|合成失败|播放失败|取消))$/.test(type))return;
  const d=JSON.parse(message.slice(at+1)),id=d['报价ID']??d.id;if(!Number.isSafeInteger(id))return;
  const n=k=>Number.isFinite(d[k])?Math.round(d[k]):null;
  const limit=/^生成超过 (\d+) 秒$/.exec(String(d['原因']||''));
  return {time,id,type,wait:n('等待毫秒'),run:n('执行毫秒'),elapsed:n('耗时毫秒'),limit:limit?Number(limit[1]):null,lane:['主','辅助','未执行'].includes(d['通道'])?d['通道']:null};
 }catch{}
}
function format(e){return [stamp(e.time),'#'+e.id,e.type,e.lane&&('通道='+e.lane),e.wait!==null&&('等待='+e.wait+'ms'),e.run!==null&&('执行='+e.run+'ms'),e.elapsed!==null&&('总耗时='+e.elapsed+'ms'),e.limit!==null&&('上限='+e.limit+'s')].filter(Boolean).join(' ')}
// Read only an allowed tail of runtime.log. Do not export raw lines, profile data or identities.
class Tail{
 constructor(file){this.file=file;this.pos=0;this.partial='';this.decoder=new StringDecoder('utf8');this.initial=true}
 read(){
  let fd;
  try{fd=fs.openSync(this.file,'r');const size=fs.fstatSync(fd).size;
   if(size<this.pos){this.pos=0;this.partial='';this.decoder=new StringDecoder('utf8')}
   const skip=Math.max(0,size-this.pos-2*1024*1024);
   if(skip){this.pos+=skip;this.partial='';this.decoder=new StringDecoder('utf8')}
   const bytes=Buffer.alloc(size-this.pos);let count=0;
   while(count<bytes.length){const got=fs.readSync(fd,bytes,count,bytes.length-count,this.pos+count);if(!got)break;count+=got}
   this.pos+=count;const lines=(this.partial+this.decoder.write(bytes.subarray(0,count))).split('\n');this.partial=lines.pop();
   if(skip)lines.shift();return lines.map(event).filter(Boolean);
  }catch(e){if(e.code!=='ENOENT')throw e;return []}finally{if(fd!==undefined)fs.closeSync(fd)}
 }
}
const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
// One PowerShell instance throughout observation; no repeated WMI scan. No profile or policy changes.
const snapshot=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
function snap {
 $a=@(Get-Process -Name '2CatPrice' -ErrorAction SilentlyContinue | Where-Object {$_.Id -ne [int]$env:DIAG_PID -and $_.Path -eq $env:DIAG_APP});
 $vis=@($a | Where-Object {$_.MainWindowHandle -ne [IntPtr]::Zero}).Count;
 $ids=@($a | ForEach-Object {$_.Id});
 $v=@(Get-Process -Name 'valuation-voice' -ErrorAction SilentlyContinue | ForEach-Object {
   try { if($_.Path -eq $env:DIAG_WORKER){[pscustomobject]@{pid=$_.Id;born=$_.StartTime.ToFileTimeUtc().ToString();cpu=$_.TotalProcessorTime.TotalSeconds;mb=[int]($_.WorkingSet64/1MB)}} } catch {}
 });
 [Console]::WriteLine((ConvertTo-Json -InputObject ([pscustomobject]@{app=$a.Count;vis=$vis;ids=$ids;v=$v}) -Depth 3 -Compress));[Console]::Out.Flush()
}; `;
function watch(once,on){
 return new Promise((resolve,reject)=>{
  const p=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',snapshot+(once?'snap':'while(Get-Process -Id ([int]$env:DIAG_PID) -ErrorAction SilentlyContinue){snap;Start-Sleep -Seconds 2}')],{windowsHide:true,stdio:['ignore','pipe','ignore'],env:{...process.env,DIAG_PID:String(process.pid),DIAG_WORKER:worker,DIAG_APP:process.execPath}});
  let settled=false,last,closed=false;const stop=()=>{closed=true;p.kill()};
  const timer=setTimeout(()=>{if(!settled){stop();reject(Error('无法读取 Windows 进程列表'))}},12000);
  p.on('error',()=>{clearTimeout(timer);reject(Error('Windows PowerShell 进程采样未启动'))});
  const rl=createInterface({input:p.stdout});
  rl.on('line',s=>{try{const x=JSON.parse(s.replace(/^\uFEFF/,''));if(!Array.isArray(x.v)||!Number.isInteger(x.app))return;
   last={...x,t:now()};on?.(last);if(!settled){settled=true;clearTimeout(timer);resolve({first:last,stop,get alive(){return !closed},get last(){return last}})}
  }catch{}});
  p.on('close',()=>{closed=true;clearTimeout(timer);if(!settled)reject(Error('Windows 未返回进程数据'))});
 })
}
// Never log command lines. Query only the two package-specific executable names
// and compare the exact install path before classifying Electron roles.
async function tree(){
 const cmd=`$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
 $rows=@(Get-CimInstance Win32_Process -Filter "Name='2CatPrice.exe' OR Name='valuation-voice.exe'" -OperationTimeoutSec 6 | ForEach-Object {
 if(($_.ExecutablePath -eq $env:DIAG_APP -or $_.ExecutablePath -eq $env:DIAG_WORKER) -and $_.ProcessId -ne [int]$env:DIAG_PID){
 $role='main-or-node'; $h=0; $ws=0; $type=$_.CommandLine;
 if($_.ExecutablePath -eq $env:DIAG_WORKER){$role='TTS'} elseif($type -match '--type=(renderer|gpu-process|utility|crashpad-handler)'){$role=$Matches[1]} elseif($type -match 'douyin-bridge-service\\.mjs'){$role='capture-node'}
 try{$proc=Get-Process -Id $_.ProcessId -ErrorAction Stop; $h=[int]($proc.MainWindowHandle -ne [IntPtr]::Zero);$ws=[int]($proc.WorkingSet64/1MB)}catch{}
 [pscustomobject]@{pid=$_.ProcessId;parent=$_.ParentProcessId;role=$role;window=$h;mb=$ws}
 }});[Console]::WriteLine((ConvertTo-Json -InputObject $rows -Depth 3 -Compress))`;
 const {execFile}=require('node:child_process');
 try{const raw=await new Promise((res,rej)=>execFile(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:10000,encoding:'utf8',env:{...process.env,DIAG_APP:process.execPath,DIAG_WORKER:worker,DIAG_PID:String(process.pid)}},(e,s)=>e?rej(e):res(s)));
 const rows=JSON.parse(raw.trim().replace(/^\uFEFF/,''));say('同一安装目录的应用进程树快照（不含诊断自身）：');
 if(!rows.length)say('  无');for(const r of rows)say('  PID '+r.pid+'，父 PID '+r.parent+'，角色 '+r.role+'，主窗口句柄 '+(r.window?'有':'无')+'，工作集 '+r.mb+' MiB');
 }catch{say('未取得进程树（CIM 不可用）；不能据此断定没有残留进程。')}
}
function loadCPU(){let total=0,idle=0;for(const c of os.cpus()){idle+=c.times.idle;for(const n of Object.values(c.times))total+=n}return {total,idle}}
async function live(){
 say('2CatPrice 语音诊断 v1 | '+new Date().toISOString());say('CPU: '+(os.cpus()[0]?.model||'?')+'，逻辑处理器 '+os.cpus().length+'；物理内存 '+mb(os.totalmem())+' MiB；Windows '+os.release());
 for(const f of [worker,path.join(modelDir,'qwen-talker-1.7b-base-Q4_K_M.gguf'),path.join(modelDir,'qwen-tokenizer-12hz-BF16.gguf')]){
  say(path.basename(f)+': '+(fs.existsSync(f)?fs.statSync(f).size+' 字节':'缺失'));
 }
 if(!fs.existsSync(logFile))say('未找到运行日志；无历史样本。');
 const tail=new Tail(logFile),history=tail.read();
 say('\n最近的历史记录（不是本次进程观察）：');
 for(const e of history.filter(x=>x.type.startsWith('报价合成引擎')||x.limit!==null).slice(-18))say(format(e));
 const seen=[],changes=[],observedAt=now();let lastKey=null,lowFree=Infinity,peak=0,prevSys=loadCPU(),prev=null,count=0;
 let hiddenSince=null,wasVisible=false;
 const monitor=await watch(false,s=>{
  if(s.vis){wasVisible=true;hiddenSince=null}else if(s.app){hiddenSince??=s.t}else hiddenSince=null;
  const ids=s.v.map(x=>x.pid+':'+x.born).sort().join(','),sys=loadCPU();let pct=Math.round(100*(1-(sys.idle-prevSys.idle)/Math.max(1,sys.total-prevSys.total)));
  pct=Math.min(100,Math.max(0,pct));prevSys=sys;peak=Math.max(peak,pct);const free=mb(os.freemem());lowFree=Math.min(lowFree,free);
  if(ids!==lastKey){changes.push({t:s.t,ids,old:lastKey});say(stamp(s.t)+' 引擎 PID：'+(s.v.map(x=>x.pid).join(',')||'未观察到'));lastKey=ids}
  if(count++%3===0){const workers=s.v.map(v=>{const old=prev?.v.find(y=>y.pid===v.pid&&y.born===v.born);
   return 'PID '+v.pid+' 工作集 '+v.mb+'MiB'+(old?'，占用约 '+((v.cpu-old.cpu)*1000/Math.max(1,s.t-prev.t)).toFixed(2)+' 个逻辑核':'')});
   say(stamp(s.t)+' 整机CPU约 '+pct+'%，可用内存 '+free+'MiB；'+(workers.join('；')||'未见目标引擎'))}
  prev=s;
 });
 try{
  await tree();
  if(!monitor.first.app&&!monitor.first.v.length){say('估价应用未运行，未采集直播现场。');return}
  say('\n已开始现场观察，保持直播。最多 3 分钟；采到两次引擎超时后再观察 10 秒。');
  while(now()-observedAt<180000){
   await sleep(1100);for(const x of tail.read()){seen.push(x);say(format(x))}
   const hits=seen.filter(x=>x.type==='报价合成引擎：超时');
   if(hits.length>=2&&now()-hits[1].time>10000)break;
   if(hiddenSince&&now()-hiddenSince>=12000){say('同一安装目录的应用进程持续至少 12 秒没有可见主窗口句柄（'+(wasVisible?'本次曾看到窗口':'首次采样就无主窗口')+'）。并非仅凭名称判定是语音模型；见下列 PID。');await tree();break}
   if(!monitor.last.app&&!monitor.last.v.length){say('本次观察到程序和语音引擎均已退出。');break}
   if(!monitor.alive)break;
  }
  say('\n现场结论：');
  const hits=seen.filter(x=>x.type==='报价合成引擎：超时');
  if(!hits.length)say('观察期间没有捕获到新的引擎超时，不把历史超时与当前 PID 混用。');
  for(const h of hits){
   const total=h.wait+h.run,exec=total>0?h.run/total:NaN;
   say('#'+h.id+'：'+(h.wait===null||h.run===null?'缺分项':exec>=.9?'耗时主要在执行，不是排队':exec<=.1?'耗时主要在排队':'等待和执行均占用了时限')+'。');
   const before=changes.filter(x=>x.t<=h.time).at(-1),after=changes.filter(x=>x.t>h.time&&x.t<=h.time+8500);
   if(before?.ids&&after.some(x=>before.ids.split(',').some(pid=>!x.ids.split(',').includes(pid))))say('  超时后约 8 秒内观察到原引擎 PID 消失，与取消后引擎退出一致；仅凭 PID 不判断是崩溃或强制退出。');
   else if(before?.ids&&monitor.last.t>=h.time+8500)say('  该超时前后 8 秒内未观察到原 PID 消失（2 秒采样）。');
   else say('  进程覆盖不足，未判定此次超时是否退出引擎。');
  }
  say('观察期最低可用物理内存 '+lowFree+' MiB，整机CPU采样峰值 '+peak+'%；占用率本身不是故障原因。');
 }finally{monitor.stop()}
}
function reference(file){
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(file,{readOnly:true});
 try{db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1200');const r=db.prepare('SELECT id, seconds, ref_text, length(wav) bytes FROM voice_source WHERE slot=1').get();
 if(!r)throw Error('没有配置声音来源');if(!(r.bytes>44&&r.bytes<=24*1024*1024))throw Error('声音来源大小异常');
 return {...r,wav:Buffer.from(db.prepare('SELECT wav FROM voice_source WHERE id=?').get(r.id).wav)};
 }finally{db.close()}
}
const dateMs=()=>Number(process.hrtime.bigint()/1000000n);
async function measure(engine,models,r,report=say,guard,limitMs=240000){
 let current=null,dead=false,stopped=false,reason='',sampler;
 const start=dateMs(),p=spawn(engine,[],{cwd:models,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const halt=why=>{if(stopped)return;stopped=true;reason=why;p.kill();current?.reject(Error(why))};
 const shutdown=()=>{p.kill()};process.once('exit',shutdown);
 const onExit=()=>{halt('用户结束诊断');process.exit(130)};process.once('SIGINT',onExit);
 const lost=msg=>{dead=true;reason=reason||msg;current?.reject(Error(reason))};
 p.on('error',e=>lost('测试引擎启动错误：'+(e.code||'未知')));
 p.on('exit',(c,s)=>lost('测试引擎退出：'+(c??s)));p.stdin.on('error',()=>lost('测试引擎输入管道关闭'));
 const stage=(key,publicName)=>{if(!current||current.marks[key]!==undefined)return;current.marks[key]=dateMs()-current.started;current.last=publicName;report('  +'+(current.marks[key]/1000).toFixed(2)+'s '+publicName)};
 const perfRx=/^\[Perf\] (CodecDecode|Prefill|TalkerDecode|CodePredictor|Total)\s+([\d.]+) ms/;
 const errLines=createInterface({input:p.stderr}),respLines=createInterface({input:p.stdout});
 errLines.on('line',line=>{
  if(!current)return;
  if(line.includes('[Pipeline] Generation done'))stage('codesDone','语音编码已生成，进入波形解码');
  const perf=perfRx.exec(line);if(perf)current.perf[perf[1]]=Number(perf[2]);
  const th=/CPU threads:\s*(\d+)/.exec(line);if(th&&!current.threads){current.threads=+th[1];report('  引擎实际 CPU 线程数：'+th[1])}
 });
 respLines.on('line',line=>{
  let m;try{m=JSON.parse(line)}catch{return}if(!current||m.id!==current.id)return;
  if(m.stage==='loading')stage('load','开始加载模型');
  if(m.stage==='preparing')stage('ref','准备参考音色');
  if(m.stage==='generating')stage('gen','开始语音合成');
  if(m.stage==='finishing')stage('finish','波形已返回，正在封装 WAV');
  if(m.error||m.cancelled){current.reject(Error(m.cancelled?'测试被取消':'引擎返回错误：'+String(m.error).replace(/[^\u4e00-\u9fa5a-zA-Z0-9 .,：:，_-]/g,' ').slice(0,130)));return}
  if(m.done){try{const b=Buffer.from(m.wav||'','base64');if(b.length<45||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')throw Error('返回数据不是有效 WAV');
   current.wall=dateMs()-current.started;current.wavBytes=b.length;current.resolve()}catch(e){current.reject(e)}}
 });
 const results=[];
 try{
  if(guard)sampler=await guard(halt);
  for(let i=0;i<2;i++){
   if(stopped||dead)throw Error(reason||'引擎已退出');
   const id='diag-'+i,marks={},perf={};let timer;
   const s={id,started:i?dateMs():start,marks,perf,last:'启动引擎'};current=s;
   report(i?'\n同一进程第二次：复用同一模型和音色，不再发送 WAV':'\n第一次：从新进程加载模型和参考音色');
   const wait=new Promise((resolve,reject)=>{s.resolve=resolve;s.reject=reject;timer=setTimeout(()=>halt('单次超过 '+limitMs/1000+' 秒；最后阶段：'+s.last),limitMs)});wait.catch(()=>{});
   const args={id,engine:'base',refId:r.id,refText:r.ref_text||'',seed:42,clean:true,text:'奥迪A4，零点六二到零点八一万。'};
   if(!i)args.refWav=r.wav.toString('base64');
   try{p.stdin.write(JSON.stringify(args)+'\n');await wait;await sleep(150)}finally{clearTimeout(timer)}
   const sec=x=>Number.isFinite(x)?(x/1000).toFixed(2)+'s':'未上报';
   const summary={wall:s.wall,load:marks.ref-marks.load,ref:marks.gen-marks.ref,perf:{...perf}};
   results.push(summary);report('  有效 WAV '+s.wavBytes+' 字节；总耗时 '+sec(s.wall)+'；模型加载 '+(i?'复用':sec(summary.load))+'；参考音色准备 '+sec(summary.ref)+'；预填充 '+sec(perf.Prefill)+'；声码生成 '+sec(perf.TalkerDecode+perf.CodePredictor)+'；波形解码 '+sec(perf.CodecDecode));
   current=null;
  }
  const a=results[0],b=results[1],limit=60000;report('\n对照结论（同一句、同种子，与原故障的 60 秒上限比较）：');
  if(b.wall>=limit)report('热进程中单次仍超过 60 秒：即使没有直播队列和冷启动，这条测试报价也赶不上时限。');
  else if(a.wall>=limit)report('首次超过 60 秒、同进程复用后低于 60 秒：冷启动/首次准备足以让这句超时；需结合现场 PID 判断是否反复发生。');
  else report('两次离线测试均低于 60 秒：不能把现场超时直接归咎于该机每次合成都慢。应结合现场进程变化、并行负载和实际报价长度。');
  if(b.perf.CodecDecode>b.wall/2)report('热测试中，超过一半时间花在把语音编码解成波形。');
  if((b.perf.Prefill||0)+(b.perf.TalkerDecode||0)+(b.perf.CodePredictor||0)>b.wall/2)report('热测试中，超过一半时间花在预填充及语音编码生成。');
  return results;
 }finally{if(current&&current.wall===undefined)report('  未拿到 WAV；最后观察到：'+current.last+'，已用 '+Math.round((dateMs()-current.started)/1000)+'s。');
 current=null;sampler?.stop();p.stdin.end();shutdown();process.removeListener('exit',shutdown);process.removeListener('SIGINT',onExit);respLines.close();errLines.close()}
}
async function bench(){
 say('\n=== 本机独立对照（不会启动直播或播放声音）===');
 const check=await watch(true);await tree();
 if(check.first.app||check.first.v.length){say('估价应用或原有引擎仍在运行；未启动第二份模型。请先保留报告。确认没有直播、保存或估价任务后，按上面的 PID 核对并退出原应用，再重试本阶段。');process.exitCode=4;return}
 const r=reference(path.join(root,'data','valuation.sqlite'));
 say('沿用本机当前声音来源，时长 '+Number(r.seconds).toFixed(1)+'s，参考原话'+(r.ref_text?.trim()?'已填写':'为空')+'。不输出原话和录音。');
 // Start continuous guard before starting the test. Only terminate our own child.
 let cancelled=false,cancel=()=>{cancelled=true},samples=0,prior;
 const mon=await watch(false,s=>{if(s.app)cancel('估价应用已重新打开，已终止诊断自己的引擎');
 if(s.v.length&&samples++%4===0){const v=s.v[0],old=prior?.v.find(x=>x.pid===v.pid&&x.born===v.born);
 say('  测试采样：PID '+v.pid+'，工作集 '+v.mb+' MiB，可用内存 '+mb(os.freemem())+' MiB'+(old?'，约 '+((v.cpu-old.cpu)*1000/Math.max(1,s.t-prior.t)).toFixed(2)+' 个逻辑核':''));
 }prior=s});
 try{
  if(mon.first.app||mon.first.v.length||cancelled){say('估价或语音进程已启动；跳过测试。');return}
  await measure(worker,modelDir,r,say,async abort=>{cancel=abort;if(cancelled||mon.last.app)abort('估价应用正在运行');return null});
 }finally{mon.stop()}
}
if(require.main===module){
 (async()=>{
 if(process.platform!=='win32')throw Error('请在 Windows 上运行');
 if(!out)throw Error('请使用随包的 Start.cmd');
 if(process.argv[2]==='live')await live();else if(process.argv[2]==='bench')await bench();else throw Error('未知模式');
 })().catch(e=>{try{say('该诊断阶段未完成：'+e.message)}catch{console.error(e.message)}process.exitCode=1});
}
module.exports={event,Tail,measure,reference};
