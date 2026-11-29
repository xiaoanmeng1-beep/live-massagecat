'use strict';
const test=require('node:test'),a=require('node:assert/strict'),Pool=require('../resident-voice');
function capacity(open=true){
  return {state:{open,keep:open},start(f){this.change=f},read(){return this.state},close(){},set(open,keep=open){this.state={open,keep,reason:'测试压力'};this.change?.()}};
}
function fixture(idleMs=10,cap=capacity(),options={}){const lanes=[];
  const pool=new Pool(null,{idleMs,capacity:cap,maxChannels:2,...options,makeLane:notify=>{
    const l={begin(j){this.job=j},end(data){const j=this.job;this.job=null;this.loaded=j.req.engine;notify(j,null,data)},
      abort(){const j=this.job;this.job=null;notify(j,Object.assign(Error('cancel'),{cancelled:true}))},close(){this.closed=true;this.job=null}};
    lanes.push(l);return l;
  }});return {pool,lanes,job:(id,priority=3)=>pool.run({id,text:id,engine:'base'},priority)}
}
test('一个任务立即起跑；有积压才开旁路，快路连续取下一条，不需成对等待，空闲后回收旁路',async()=>{
  const {pool,lanes,job}=fixture();const one=job('慢');a.equal(lanes.length,1);a.equal(lanes[0].job.req.id,'慢');
  const two=job('快'),three=job('第三'),four=job('第四');a.equal(lanes.length,2);a.equal(lanes[1].job.req.id,'快');
  lanes[1].end('2');a.equal(lanes[1].job.req.id,'第三');lanes[1].end('3');a.equal(lanes[1].job.req.id,'第四');lanes[1].end('4');
  a.deepEqual(await Promise.all([two,three,four]),['2','3','4']);a.equal(lanes[0].job.req.id,'慢');lanes[0].end('1');a.equal(await one,'1');
  await new Promise(r=>setTimeout(r,25));a.equal(lanes[1].closed,true);a.equal(pool.lanes.length,1);pool.close();
});
test('预热与单条生成共用主路；取消排队项不会停其他任务',async()=>{
  const {pool,lanes,job}=fixture();const warm=pool.run({id:'w',engine:'base',warm:true},2),one=job('甲');
  a.equal(lanes.length,1);lanes[0].end();await warm;a.equal(lanes[0].job.req.id,'甲');
  const two=job('乙'),three=job('丙');pool.cancel('丙');await a.rejects(three,/取消/);
  lanes[1].end('b');lanes[0].end('a');a.deepEqual(await Promise.all([one,two]),['a','b']);pool.close();
});
test('两路忙时，新报价先用一路，已被取消的录音不重排',async()=>{
  const {pool,lanes,job}=fixture();const slow=job('慢'),other=job('另外'),quote=job('报价',0);
  const active=lanes.find(l=>l.job?.req.id==='报价');a.ok(active);pool.cancel('慢');await a.rejects(slow,/取消/);
  active.end('钱');lanes.find(l=>l.job?.req.id==='另外').end('好');a.deepEqual(await Promise.all([quote,other]),['钱','好']);pool.close();
});

test('Base 预热以来源和原话为准；同名新来源要重新准备，不让旧请求使用缓存',async()=>{
  const state={reference:{id:'A'}},lanes=[],began=[];
  const pool=new Pool(state,{capacity:capacity(),maxChannels:2,makeLane:notify=>{
    const lane={begin(job){this.job=job;if(!job.internal)began.push(job.req.id)},end(){const j=this.job;this.job=null;this.loaded=j.req.engine;this.profile=Pool.profileKey(j.req);notify(j,null,'ok')},close(){}};
    lanes.push(lane);return lane;
  }});
  try{
    const make=(id,refId='A',refText='原话',warm=false)=>({engine:'base',refDb:'来源库',refId,refText,warm,id});
    const w=pool.run(make('预热','A','原话',true),2);lanes[0].end();await w;
    a.ok(lanes[1].job.internal);lanes[1].end();
    await pool.run(make('已预热','A','原话',true),2);a.deepEqual(began,['预热']);
    const primary=pool.run(make('报价'),0),secondary=pool.run(make('试听'),1);
    const stale=pool.run(make('旧积压'),1);const dropped=a.rejects(stale,/参考录音已更换/);
    state.reference.id='B';
    lanes[0].end();lanes[1].end();await Promise.all([primary,secondary,dropped]);
    const fresh=pool.run(make('更换来源','B','原话',true),2);a.equal(lanes[0].job.req.id,'更换来源');lanes[0].end();await fresh;
    const edited=pool.run(make('改了原话','B','新原话',true),2);lanes[0].end();await edited;
    await pool.run(make('原话未变','B','新原话',true),2);
    a.deepEqual(began,['预热','报价','试听','更换来源','改了原话']);
  }finally{pool.close()}
});

test('资源不足不开旁路，等待报价串行完成，预热单路也不启动第二份',async()=>{
  const cap=capacity(false),{pool,lanes,job}=fixture(10,cap);
  const warm=pool.run({id:'warm',engine:'base',warm:true},2);lanes[0].end();await warm;
  const a1=job('1',0),a2=job('2',0);a.equal(lanes.length,1);
  lanes[0].end('1');lanes[0].end('2');a.deepEqual(await Promise.all([a1,a2]),['1','2']);pool.close();
});
test('压力升高后在跑的辅助报价回主路，原期限不重置；正常且主路恢复后才重试',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  const cap=capacity(),{pool,lanes,job}=fixture(5000,cap,{cooldownMs:120000});
  const q=(id,ms)=>pool.run({id,engine:'base',deadline:Date.now()+ms},0);
  const one=q('主路',15000),two=q('旁路',15000),late=q('过期',5000),fail=a.rejects(late,/取消/);
  cap.set(false);a.ok(lanes[1].closed);a.equal(lanes[0].job.req.id,'主路');cap.set(true);
  t.mock.timers.tick(6000);lanes[0].end('1');a.equal(lanes[0].job.req.deadline,25000);lanes[0].end('2');
  a.deepEqual(await Promise.all([one,two]),['1','2']);await fail;a.equal(pool.lanes.length,1);
  const x=job('下一单',0),y=job('再下一单',0);a.equal(pool.lanes.length,1);
  t.mock.timers.tick(120000);cap.set(true);a.equal(pool.lanes.length,2);lanes[0].end('x');lanes.at(-1).end('y');await Promise.all([x,y]);pool.close();
});
test('双路连续两次过期自动关闭辅助，上一单的超时只计一次；不依赖压力采样报警',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const {pool,lanes,job}=fixture();
  const q=id=>pool.run({id,engine:'base',deadline:15000},0);
  const timed=[a.rejects(q('a'),/取消/),a.rejects(q('b'),/取消/)];t.mock.timers.tick(5000);
  pool.cancel('a');a.equal(pool.lanes.length,2);pool.cancel('b');await Promise.all(timed);a.equal(pool.lanes.length,1);
  const next=job('恢复的报价',0);lanes[0].end('正常');a.equal(await next,'正常');pool.close();
});
test('辅助在高配机提前预热，主路无需等它；30 秒回收辅助，主路续单不延后回收',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const {pool,lanes,job}=fixture(30000);
  const warm=pool.run({id:'warm',engine:'base',warm:true},2);lanes[0].end();await warm;
  a.ok(lanes[1].job.internal);const one=job('首辆',0);a.equal(lanes[0].job.req.id,'首辆');lanes[1].end();lanes[0].end();await one;
  for(let i=0;i<6;i++){t.mock.timers.tick(5000);const q=job('新车'+i,0);lanes[0].end();await q}
  a.equal(pool.lanes.length,1);a.ok(lanes[1].closed);pool.close();
});
test('手动允许双路后看实际余量、压力和换页而非固定总内存门槛',()=>{
  const {classify,vmCounters}=require('../voice-capacity');const g=2**30;
  const c=o=>classify({total:32*g,available:8*g,level:1,swapRate:0,...o});
  a.equal(c({total:16*g}).open,true);a.equal(c({}).open,true);a.equal(c({available:3*g}).open,false);a.equal(c({available:3*g}).keep,true);
  for(const o of [{available:0},{level:2},{level:4},{level:NaN},{swapRate:50*2**20},{swapRate:NaN}])a.equal(c(o).keep,false);
  const vm=vmCounters('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 20.\nPages speculative: 3.\nSwapins: 4.\nSwapouts: 5.\n');
  a.deepEqual(vm,{available:120*16384,swap:9*16384});
});
test('24小时虚拟任务流，多次压力/恢复期间所有未过期报价各完成一次，不滞留任务或累积工作进程',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});const cap=capacity();
  const {pool}=fixture(30000,cap);let completed=0;
  for(let minute=0;minute<24*60;minute++){
    const req=i=>pool.run({engine:'base',id:minute+':'+i,deadline:Date.now()+15000},0);
    const jobs=[req(1),req(2)];
    if(minute%10===0)cap.set(false);
    if(minute%10===2)cap.set(true);
    while(pool.active){
      const lane=pool.lanes.find(l=>l.job);lane.end(lane.job.req.id);
    }
    a.deepEqual(await Promise.all(jobs),[minute+':1',minute+':2']);completed+=2;
    a.equal(pool.queue.length,0);a.ok(pool.lanes.length<=2);t.mock.timers.tick(60000);
  }
  a.equal(completed,2880);a.equal(pool.lanes.length,1);pool.close();
});
test('主路卡死不响应取消：只回收失联的进程，自动用新进程处理下一笔，不串用迟到音频',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
  const children=[],fake=()=>{const c=new EventEmitter();
    Object.assign(c,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(signal){
      this.killedWith=signal;this.emit('exit');return true;
    }});children.push(c);return c;
  };
  const pool=new Pool({engine:'/fixture',python:()=>'python'},{capacity:capacity(false),makeLane:f=>new Pool.Lane({engine:'/fixture',python:()=>'python'},f,fake)});
  const first=pool.run({engine:'design',id:'first',deadline:11000},0),failure=a.rejects(first,/取消/);
  const next=pool.run({engine:'design',id:'next',deadline:25000},0);
  t.mock.timers.tick(1000);pool.cancel('first');t.mock.timers.tick(3999);
  a.equal(children.length,1);a.equal(children[0].killedWith,undefined);t.mock.timers.tick(1);await failure;
  a.equal(children[0].killedWith,'SIGKILL');a.equal(children.length,2);
  const done=(child,id,bytes)=>child.stdout.write(JSON.stringify({id,done:true,wav:Buffer.from(bytes).toString('base64')})+'\n');
  done(children[0],'first','stale');done(children[1],'next','fresh');
  a.equal((await next).toString(),'fresh');pool.close();
});

test('未设置默认只用一条，资源充足也不预热辅助或为积压新增通道；手动切换立即生效',async()=>{
  const cap=capacity(),{pool,lanes}=fixture(30000,cap,{maxChannels:undefined});
  a.deepEqual(pool.channelStatus(),{max:1,count:1,reason:''});
  const warm=pool.run({engine:'design',id:'预热',warm:true},2);lanes[0].end();await warm;
  const deadline=Date.now()+30000,q=id=>pool.run({engine:'design',id,deadline},0);
  const one=q('第一'),two=q('第二'),three=q('第三');
  a.equal(lanes.length,1);
  const events=[];pool.onChannels=s=>events.push(s);
  pool.setMaxChannels(2);a.equal(pool.lanes.length,2);a.equal(lanes[1].job.req.id,'第二');
  pool.setMaxChannels(1);a.equal(pool.lanes.length,1);a.ok(lanes[1].closed);a.equal(lanes[0].job.req.id,'第一');
  lanes[0].end('1');a.equal(lanes[0].job.req.id,'第二');a.equal(lanes[0].job.req.deadline,deadline);lanes[0].end('2');
  lanes[0].end('3');a.deepEqual(await Promise.all([one,two,three]),['1','2','3']);cap.set(true);
  a.deepEqual(events.map(s=>[s.max,s.count]),[[2,2],[1,1]]);
  a.equal(lanes.length,2);pool.close();
});
test('手动选两条时，临时回退显示原因但保留设置值',async()=>{
  const cap=capacity(false),{pool,lanes,job}=fixture(30000,cap);
  cap.set(false);a.deepEqual(pool.channelStatus(),{max:2,count:1,reason:'测试压力'});
  const one=job('a',0),two=job('b',0);cap.set(true);a.equal(pool.channelStatus().count,2);
  cap.set(false);a.equal(pool.channelStatus().max,2);a.match(pool.channelStatus().reason,/测试压力/);
  lanes[0].end();lanes[0].end();await Promise.all([one,two]);pool.close();
});
