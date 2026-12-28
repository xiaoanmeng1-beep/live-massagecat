'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{tmpdir}=require('node:os');
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {WindowsUpdater,offerFor,newer,API}=require('../windows-update');
const data=Buffer.from('synthetic installer'),v='0.10.0',name='2CatPrice-Update-'+v+'-win-x64.exe';
const asset={name,state:'uploaded',size:data.length,digest:'sha256:'+createHash('sha256').update(data).digest('hex'),browser_download_url:'https://github.com/xiaoanmeng1-beep/live-massagecat/releases/download/v'+v+'/'+name};
const release={tag_name:'v'+v,body:'新增\n- 新版说明 <script>',assets:[asset]};
test('只认准确仓库、稳定版本、x64 程序包及 API 提供的摘要',()=>{
  assert.ok(newer('1.10.3','1.9.99'));assert.ok(!newer('0.2.1','0.2.2'));assert.throws(()=>newer('1.2.3/..','0.2.2'));
  for(const args of [{prerelease:true},{draft:true},{tag_name:'v0.1.0'}])assert.equal(offerFor({...release,...args},'0.2.2'),null);
  for(const a of [{digest:null},{size:-2},{browser_download_url:'https://example.org/setup.exe'},{name:name.replace('Update','Setup')}]){
    assert.throws(()=>offerFor({...release,assets:[{...asset,...a}]},'0.2.2'));
  }
  assert.equal(offerFor(release,'0.2.2').hash,asset.digest.slice(7));
});
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(tmpdir(),'wu-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const events=[];let skip='';const u=new WindowsUpdater({current:'0.2.2',dir,
    request:async url=>url===API?Response.json(release):new Response(data),
    getSkip:()=>skip,setSkip:v=>skip=v,changed:s=>events.push(s.phase),install:async()=>events.push('spawn'),quit:()=>events.push('quit')});
  return {u,events,dir};
}
test('发现新版→跳过仍可手动更新→校验→只有明确安装才退出，安装失败不退出',async t=>{
  const {u,events}=await fixture(t);await u.check();assert.equal(u.state.phase,'available');u.skip();await u.check();assert.ok(u.state.skipped);
  await u.apply();assert.ok(!events.includes('spawn'));await Promise.all([u.fetchPackage(),u.fetchPackage()]);
  assert.equal(u.state.phase,'ready');assert.ok(!events.includes('quit'));await fs.writeFile(u.file,'changed');
  await u.apply();assert.equal(u.state.phase,'download-error');assert.ok(!events.includes('spawn'));
  await u.fetchPackage();u.install=async()=>{throw Error('安装器未启动');};await u.apply();assert.ok(!events.includes('quit'));
  await u.fetchPackage();u.install=async()=>events.push('spawn');await u.apply();assert.deepEqual(events.slice(-2),['spawn','quit']);
});
test('没有 Release、限流、网络失败、更新包损坏分别处理，临时文件不残留',async t=>{
  const {u,dir}=await fixture(t),request=u.request;
  for(const [status,phase] of [[404,'empty'],[403,'check-error']]){
    u.request=async()=>new Response(null,{status});await u.check();assert.equal(u.state.phase,phase);
  }
  u.request=async()=>{throw Error('连接超时')};await u.check();assert.equal(u.state.phase,'check-error');
  u.request=request;await u.check();for(const body of [new Uint8Array(data.length),data.subarray(1),Buffer.concat([data,data])]){
    u.request=async()=>new Response(body);await u.fetchPackage();assert.equal(u.state.phase,'download-error');assert.deepEqual(await fs.readdir(dir),[]);
  }
});
const withId={...release,assets:[{...asset,id:421,url:'https://invalid.example/other'}]};
const assetAPI=API.replace(/latest$/,'assets/421');
const part=name+'.'+asset.digest.slice(7)+'.part';
const range=i=>'bytes '+i+'-'+(data.length-1)+'/'+data.length;
const tail=i=>new Response(data.subarray(i),{status:206,headers:{'Content-Range':range(i),'Content-Length':data.length-i}});
const cut=i=>new Response(data.subarray(0,i),{headers:{'Content-Length':data.length}});
test('检查只读版本；下载只用固定仓库的 API 数字 ID，支持原入口备用，不读任意 URL',async t=>{
  const {u}=await fixture(t),seen=[];
  u.request=async(url,options)=>{
    seen.push({url,options});
    if(url===API)return Response.json(withId);
    return url===assetAPI?new Response(null,{status:403}):new Response(data);
  };
  await u.check();assert.equal(seen.length,1);await u.fetchPackage();
  assert.equal(u.state.phase,'ready');
  assert.deepEqual(seen.map(s=>s.url),[API,assetAPI,asset.browser_download_url]);
  for(const {options} of seen.slice(1)){
    assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');
    assert.equal(options.headers.Accept,'application/octet-stream');assert.equal(options.headers.Range,undefined);
  }
  for(const id of ['123',-1,0,4.2,Number.MAX_SAFE_INTEGER+1])assert.equal(offerFor({...release,assets:[{...asset,id}]},'0.2.2').apiUrl,null);
});
test('首个入口下载中断，原入口只补剩余字节，校验前不报 100%',async t=>{
  const {u,dir}=await fixture(t),seen=[],states=[];
  u.changed=s=>states.push(s);
  u.request=async(url,{headers})=>{
    if(url===API)return Response.json(withId);
    seen.push([url,headers.Range]);return url===assetAPI?cut(7):tail(7);
  };
  await u.check();await u.fetchPackage();
  assert.deepEqual(seen,[[assetAPI,undefined],[asset.browser_download_url,'bytes=7-']]);
  assert.equal(u.state.phase,'ready');assert.deepEqual(await fs.readFile(u.file),data);assert.deepEqual(await fs.readdir(dir),[name]);
  assert(states.filter(s=>s.phase==='downloading').every(s=>s.progress<100));
});
test('两个入口均中断，重启重新查版本，从实际落盘字节续传；下载完成后再开只恢复待安装',async t=>{
  const {u,dir,events}=await fixture(t);
  u.request=async url=>{
    if(url===API)return Response.json(withId);
    if(url===assetAPI)return cut(9);
    throw Error('断网');
  };
  await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'download-error');assert(u.state.resumable);assert.equal(u.state.progress,Math.floor(900/data.length));
  assert.deepEqual(await fs.readFile(path.join(dir,part)),data.subarray(0,9));
  const sent=[],restart=()=>new WindowsUpdater({current:u.state.current,dir,request:async(url,options)=>{
    if(url===API)return Response.json(withId);
    sent.push([url,options.headers.Range]);return tail(9);
  },install:u.install,quit:u.quit});
  const a=restart();await a.check();assert.equal(a.state.phase,'ready');assert.deepEqual(await fs.readFile(a.file),data);
  const b=restart();await b.check();assert.equal(b.state.phase,'ready');
  assert.deepEqual(sent,[[assetAPI,'bytes=9-']]);assert(!events.includes('spawn'));assert(!events.includes('quit'));
});
test('服务端忽略 Range 返回整包或 416 时，不能重复拼接已保存部分',async t=>{
  for(const status of [200,416]){
    const {u,dir}=await fixture(t),seen=[];
    await fs.writeFile(path.join(dir,part),data.subarray(0,6));
    u.request=async(url,{headers})=>{
      if(url===API)return Response.json(withId);
      seen.push(headers.Range);
      if(status===416&&url===assetAPI)return new Response(null,{status});
      return new Response(data,{headers:{'Content-Length':data.length}});
    };
    await u.check();assert.equal(u.state.phase,'ready');assert.deepEqual(await fs.readFile(u.file),data);
    assert.deepEqual(seen,status===416?['bytes=6-',undefined]:['bytes=6-']);
  }
});
test('错位、错误总长度、HTML 和错误的局部响应均保留原断点，拒绝安装，手动继续可恢复',async t=>{
  const {u,dir,events}=await fixture(t),tmp=path.join(dir,part),prefix=data.subarray(0,5);
  await u.check();await fs.writeFile(tmp,prefix);
  for(const headers of [{'Content-Range':range(6)},{'Content-Range':range(5)+'0'},
    {'Content-Range':range(5),'Content-Length':'999'},{'Content-Range':range(5),'Content-Type':'text/html'},{}]){
    u.request=async()=>new Response(data.subarray(5),{status:206,headers});
    await u.fetchPackage();await u.apply();
    assert.equal(u.state.phase,'download-error');assert.deepEqual(await fs.readFile(tmp),prefix);
  }
  assert(!events.includes('spawn'));u.request=async()=>tail(5);
  await u.fetchPackage();assert.equal(u.state.phase,'ready');assert.deepEqual(await fs.readFile(u.file),data);
});
test('坏前缀不安装；同名换包、用户跳过的版本都不擅自续传',async t=>{
  const {u,dir,events}=await fixture(t),tmp=path.join(dir,part),seen=[];
  await fs.writeFile(tmp,Buffer.alloc(5));u.request=async url=>{
    if(url===API)return Response.json(release);
    seen.push(url);return tail(5);
  };
  await u.check();assert.equal(u.state.phase,'download-error');assert.match(u.state.error,/SHA-256/);
  assert(!u.state.resumable);await u.apply();assert(!events.includes('spawn'));assert.deepEqual(await fs.readdir(dir),[]);
  await fs.writeFile(tmp,data.subarray(0,5));
  const skipped=new WindowsUpdater({current:u.state.current,dir,request:u.request,getSkip:()=>v});
  await skipped.check();assert(skipped.state.resumable);assert.equal(skipped.state.phase,'available');
  const replaced=new WindowsUpdater({current:u.state.current,dir,request:async url=>{
    if(url!==API)seen.push(url);
    return Response.json({...release,assets:[{...asset,digest:'sha256:'+'e'.repeat(64)}]});
  }});
  await replaced.check();assert(!replaced.state.resumable);assert.equal(replaced.state.phase,'available');
  assert.equal(seen.length,1);
});
test('断电发生在写完和改名之间可就地校验；超长临时文件不作为断点',async t=>{
  for(const valid of [true,false]){
    const {u,dir}=await fixture(t);
    await fs.writeFile(path.join(dir,part),valid?data:Buffer.concat([data,data]));
    u.request=async url=>{assert.equal(url,API);return Response.json(release);};
    await u.check();assert.equal(u.state.phase,valid?'ready':'available');
    assert.deepEqual(await fs.readdir(dir),valid?[name]:[]);
  }
});
test('流读取抛错不会抹掉已写前缀，重试不会沿用失效的临时跳转链接',async t=>{
  const {u,dir}=await fixture(t);
  await u.check();
  let controller;
  u.request=async()=>new Response(new ReadableStream({
    start(c){controller=c;c.enqueue(data.subarray(0,6));}
  }));
  u.changed=s=>{if(s.phase==='downloading'&&s.progress>0)controller.error(Error('连接断开'));};
  await u.fetchPackage();
  assert(u.state.resumable);assert.deepEqual(await fs.readFile(path.join(dir,part)),data.subarray(0,6));
  u.changed=()=>{};
  u.request=async(url,{headers})=>{
    assert.equal(url,asset.browser_download_url);assert.equal(headers.Range,'bytes=6-');return tail(6);
  };
  await u.fetchPackage();assert.equal(u.state.phase,'ready');
});
test('更新面板保留断点、恢复联网继续下载；校验后仍要点击才安装',async()=>{
  const vm=require('node:vm'),elements={},events={},actions=[];
  const el=id=>elements[id]??={classList:{toggle(){},add(){}},addEventListener(){},focus(){}};
  const state={current:'0.2.2',version:v,phase:'download-error',progress:42,resumable:true,error:'断网'};
  const api={state:async()=>state,onState(){},check:async()=>state,download:async()=>{
    actions.push('download');return {...state,phase:'ready',progress:100,resumable:false};
  },install:async()=>{actions.push('install');return {...state,phase:'installing'};}};
  const context={window:{desktop:{winUpdate:api},ButtonLoading:{wrap:f=>f},addEventListener:(key,f)=>events[key]=f},
    document:{body:el('body'),getElementById:el},setInterval(){}};
  await vm.runInNewContext(await fs.readFile(path.join(__dirname,'../app/windows-update-view.js'),'utf8'),context);
  await new Promise(r=>setImmediate(r));
  assert.equal(el('wuAction').textContent,'继续下载');assert.equal(el('wuProgress').value,42);assert(!el('wuProgress').hidden);
  events.online();await new Promise(r=>setImmediate(r));events.online();
  assert.deepEqual(actions,['download']);assert.equal(el('wuAction').textContent,'重启并安装');
  await el('wuAction').onclick();assert.deepEqual(actions,['download','install']);
});
