'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createHash,generateKeyPairSync,sign}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {WindowsUpdater,API,CNB_FEED,CNB_REPO,manifestBytes}=require('../windows-update');
const {meter,saved,partPath}=require('../windows-transfer');
const {parseMap,blockMap,plan,reusableRanges,installerName,MAX_INDEX}=require('../windows-blockmap');
const {writeIndex,verifyIndex}=require('../build/windows/update-index.cjs');
const MB=1048576,old='1.2.6',next='1.2.7',pair=generateKeyPairSync('ed25519');
const sha=b=>createHash('sha256').update(b).digest('hex');
const github=(v=next)=>'https://github.com/xiaoanmeng1-beep/live-massagecat/releases/download/v'+v+'/'+installerName(v);
const domestic=(v=next)=>'https://cnb.cool/'+CNB_REPO+'/-/releases/download/v'+v+'/'+installerName(v);
function bytes(n,seed=5){
  const b=Buffer.alloc(n);
  for(let i=0;i<n;i++){
    seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;b[i]=seed&255;
  }
  return b;
}
function signed(b,v=next){
  const m={version:v,size:b.length,sha256:sha(b),githubAssetId:679,notes:'测试发行'};
  return {...m,signature:sign(null,manifestBytes(m),pair.privateKey).toString('base64')};
}
function release(b,v=next){
  return {tag_name:'v'+v,assets:[{id:679,name:installerName(v),size:b.length,digest:'sha256:'+sha(b),
    browser_download_url:github(v),state:'uploaded'}]};
}
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'2cat-multi-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
const range=(b,from,to,delivered=to)=>new Response(b.subarray(from,delivered),{status:206,
  headers:{'Content-Length':to-from,'Content-Range':'bytes '+from+'-'+(to-1)+'/'+b.length}});
function indices(opts){
  const m=/^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range);
  assert(m,'expected bounded Range, saw '+opts.headers.Range);
  return [Number(m[1]),Number(m[2])+1];
}
async function fixture(t,b,base){
  const dir=await temp(t),prefix=path.join(dir,installerName(old)),target=path.join(dir,installerName(next));
  if(base)await fs.writeFile(prefix,base);
  const gh=release(b),cn=signed(b);
  const f={dir,prefix,target,gh,cn,requests:[],states:[],actions:[]};
  f.make=()=>new WindowsUpdater({current:old,dir,publicKey:pair.publicKey,changed:s=>f.states.push(s),
    install:async()=>f.actions.push('install'),quit:()=>f.actions.push('quit'),request:async (url,o)=>{
      f.requests.push([url,o.headers.Range]);
      if(url===CNB_FEED)return Response.json(f.cn);
      if(url===API)return Response.json(f.gh);
      if(url.endsWith('.blockmap'))return f.map?Response.json(f.map):new Response(null,{status:404});
      return f.fetch(url,o);
    }});
  return f;
}
test('Windows 双源比版本：国内指针滞后不掩盖 GitHub；同版摘要冲突不下载',async t=>{
  const b=bytes(MB*2),f=await fixture(t,b);
  f.cn=signed(b,old);
  const u=f.make();
  assert.equal((await u.check()).phase,'available');assert.equal(u.offer.version,next);
  assert.equal(u.offer.cnbUrl,undefined);
  f.cn=signed(b,'1.2.8');await u.check();assert.equal(u.offer.version,'1.2.8');
  assert.equal(u.offer.cnbUrl,domestic('1.2.8'));
  f.cn=signed(bytes(b.length,337));await u.check();assert.equal(u.state.phase,'check-error');
  assert.match(u.state.error,/不一致/);assert.equal(u.offer,null);
  await u.fetchPackage();assert.equal(f.requests.length,6);assert.deepEqual(f.actions,[]);
});
test('分块发布只认程序包，校验长度、大小上限、块摘要，拒绝多余的目标地址',async t=>{
  const dir=await temp(t),filename=path.join(dir,installerName(next)),b=bytes(3*MB+633);
  await fs.writeFile(filename,b);
  const m=await writeIndex(filename),o={hash:sha(b),size:b.length};
  assert.equal(m.sha256,o.hash);assert.equal(m.size,o.size);
  assert.deepEqual(parseMap(await verifyIndex(filename,o),o),m);
  assert.equal(await fs.readFile(filename+'.sha256','utf8'),o.hash+'  '+path.basename(filename)+'\n');
  await assert.rejects(writeIndex(path.join(dir,'2CatPrice-Setup-'+next+'-win-x64.exe')),/只为/);
  for(const other of [{...m,format:'other'},{...m,sha256:'a'.repeat(64)},{...m,url:'http://fake'},
      {...m,blocks:[[-1,o.hash]]},{...m,blocks:[[b.length,o.hash]]},{...m,blocks:m.blocks.slice(1)},
      {...m,blocks:m.blocks.map(([n])=>[n,'xx'])}])
    assert.throws(()=>parseMap(Buffer.from(JSON.stringify(other)),o));
  assert.throws(()=>parseMap(Buffer.alloc(MAX_INDEX+1),o),/过大/);
  await fs.appendFile(filename+'.blockmap','x');
  await assert.rejects(verifyIndex(filename,o),/不匹配/);
});
test('增量多路复用相同内容（整体错位），只下缺失块，合并字节级一致，安装仍需确认',async t=>{
  const a=bytes(12*MB);
  const b=Buffer.concat([bytes(71,8),a.subarray(0,4*MB),bytes(2*MB,9),a.subarray(6*MB),bytes(50,2)]);
  const f=await fixture(t,b,a);const releaseDir=await temp(t);
  const published=path.join(releaseDir,installerName(next));await fs.writeFile(published,b);
  f.map=await writeIndex(published);
  const gaps=plan(b.length,[],reusableRanges(await blockMap(f.prefix),f.map)).filter(p=>p.kind==='net');
  const expected=gaps.reduce((acc,p)=>acc+p.end-p.start,0);assert(expected<b.length*.4);
  let active=0,peak=0,net=0;
  f.fetch=async(url,opts)=>{
    assert.equal(url,domestic());assert.equal(opts.credentials,'omit');
    const [i,j]=indices(opts);peak=Math.max(peak,++active);await wait(14);active--;
    assert(gaps.some(g=>i>=g.start&&j<=g.end));net+=j-i;return range(b,i,j);
  };
  const u=f.make();await u.check();assert.equal(u.state.phase,'available');
  await Promise.all([u.fetchPackage(),u.fetchPackage()]);
  assert.equal(u.state.phase,'ready',u.state.error);
  assert.equal(peak,4);assert.equal(net,expected);
  assert.deepEqual(await fs.readFile(u.file),b);assert.deepEqual(await fs.readFile(f.prefix),a);
  assert.equal((await fs.readdir(f.dir)).length,2);
  const dl=f.states.filter(s=>s.phase==='downloading');
  assert(dl.every(s=>s.progress<100));
  assert(dl.some(s=>s.transfer?.stage==='transfer'&&s.transfer.totalBytes===expected&&s.transfer.reusedBytes===b.length-expected));
  assert(dl.some(s=>s.transfer?.stage==='assemble'));
  assert(dl.some(s=>s.transfer?.stage==='verify'));assert.deepEqual(f.actions,[]);
  await u.apply();assert.deepEqual(f.actions,['install','quit']);
});
test('国内发布前核对 GitHub 三个附件，缺失、旧摘要或重名时不发布',async t=>{
  const {verifyAttachments}=require('../build/windows/cnb-manifest.cjs');
  const dir=await temp(t),b=bytes(2*MB),gh=release(b),exe=installerName(next);
  await fs.writeFile(path.join(dir,exe),b);await writeIndex(path.join(dir,exe));
  for(const ext of ['.blockmap','.sha256']){
    await assert.rejects(verifyAttachments(gh,dir,next),/缺少匹配/);
    const data=await fs.readFile(path.join(dir,exe+ext));
    gh.assets.push({name:exe+ext,state:'uploaded',size:data.length,digest:'sha256:'+sha(data)});
  }
  assert.equal((await verifyAttachments(gh,dir,next)).hash,sha(b));
  const [file,index,check]=gh.assets;
  for(const assets of [[file,index,index,check],[file,{...index,digest:file.digest},check],
      [file,index,{...check,size:3}],[file,index,{...check,state:'new'}]])
    await assert.rejects(verifyAttachments({...gh,assets},dir,next),/缺少匹配/);
});
test('网络中断和进程重启：非连续断点逐字节续传，不再次下载已保存片段',async t=>{
  const b=bytes(6*MB+345),f=await fixture(t,b);
  let issued=0;
  const writes=[];
  f.fetch=async(url,o)=>{
    if(url!==domestic())throw Error('断网');
    const [i,j]=indices(o),part=Math.min(j-i,65000+(++issued));
    writes.push([i,i+part]);
    await wait(issued===1?90:3);return range(b,i,j,i+part);
  };
  const u=f.make();await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'download-error');assert(u.state.resumable);
  const n=await saved(u.offer,f.dir);assert(n>0&&n<b.length);
  const files=await fs.readdir(f.dir);assert(files.some(x=>/\.part\.\d+$/.test(x)));
  let bytesAfter=0;const spans=[];
  f.fetch=async(url,o)=>{
    const [i,j]=indices(o);bytesAfter+=j-i;spans.push([i,j]);return range(b,i,j);
  };
  const v=f.make();await v.check();assert.equal(v.state.phase,'ready',v.state.error);
  assert.equal(bytesAfter+n,b.length);assert(spans.every(([i,j])=>j>i));
  assert.deepEqual(await fs.readFile(v.file),b);assert.deepEqual(await fs.readdir(f.dir),[installerName(next)]);
});
test('增量下载中断后重启，按差量进度恢复，续传排除已有分片和可复用块',async t=>{
  const a=bytes(9*MB),b=Buffer.from(a);bytes(2*MB,71).copy(b,3*MB);
  const f=await fixture(t,b,a),dir=await temp(t),file=path.join(dir,installerName(next));
  await fs.writeFile(file,b);f.map=await writeIndex(file);
  const gaps=plan(b.length,[],reusableRanges(await blockMap(f.prefix),f.map)).filter(p=>p.kind==='net');
  const total=gaps.reduce((n,g)=>n+g.end-g.start,0);
  assert(total>MB&&total<b.length/2);
  f.fetch=async(url,o)=>{
    if(url!==domestic())throw Error('断网');
    const [i,j]=indices(o);
    return range(b,i,j,Math.min(j,i+60000));
  };
  const u=f.make();await u.check();await u.fetchPackage();
  const cached=await saved(u.offer,f.dir);
  assert.equal(u.state.phase,'download-error');assert(cached>0&&cached<total);
  assert.equal(u.state.progress,Math.floor(100*cached/total));
  let wire=0;
  f.fetch=async(url,o)=>{
    const [i,j]=indices(o);wire+=j-i;
    return range(b,i,j);
  };
  const v=f.make();await v.check();
  assert.equal(v.state.phase,'ready',v.state.error);
  assert.equal(wire+cached,total);assert.deepEqual(await fs.readFile(v.file),b);
});
test('服务端忽略首段并中断整包，下一次从收到的字节起续传，不重复拼接',async t=>{
  const b=bytes(3*MB),f=await fixture(t,b),u=f.make();
  const seen=[];
  f.fetch=async(url,o)=>{
    seen.push(o.headers.Range);
    if(seen.length===1)return new Response(b.subarray(0,99),{headers:{'Content-Length':b.length}});
    return range(b,99,b.length);
  };
  await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'ready',u.state.error);
  assert.deepEqual(seen,['bytes=0-786431','bytes=99-']);
  assert.deepEqual(await fs.readFile(u.file),b);
});
test('独立校验模式在国内附件缺失时不会请求 GitHub 的索引、浏览器地址或 API',async t=>{
  const b=bytes(2*MB),f=await fixture(t,b,bytes(2*MB,88)),u=f.make();
  u.domesticOnly=true;
  f.fetch=async()=>new Response(null,{status:404});
  await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'download-error');
  assert.deepEqual(f.requests.map(([url])=>url),[CNB_FEED,domestic()+'.blockmap',domestic()]);
});
test('正式 Windows 入口只清理过期更新缓存，保留当前基包、未来断点与其他文件',async t=>{
  const root=await temp(t),dir=path.join(root,'updates'),mod={exports:{}};
  await fs.mkdir(dir);
  const part=v=>installerName(v)+'.'+'a'.repeat(64)+'.part';
  const keep=[installerName(old),installerName(next),part(next),part(next)+'.456','notes.txt','2CatPrice-Setup-1.2.4-win-x64.exe'];
  for(const name of [...keep,installerName('1.2.5'),part(old),part('1.2.3')+'.12'])
    await fs.writeFile(path.join(dir,name),'test');
  const entry=require.resolve('../windows-update');
  vm.runInNewContext(await fs.readFile(entry,'utf8'),{
    process:{platform:'win32'},Buffer,__dirname:path.dirname(entry),module:mod,
    require:require('node:module').createRequire(entry)
  });
  const handles=new Map();
  mod.exports.registerWindowsUpdater({dir:root,app:{isPackaged:true,getVersion:()=>old},
    ipcMain:{handle:(k,fn)=>handles.set(k,fn)}});
  assert(handles.has('win-update:download'));
  for(let i=0;i<100&&(await fs.readdir(dir)).length>keep.length;i++)await wait(10);
  assert.deepEqual((await fs.readdir(dir)).sort(),keep.sort());
});
test('已合并一半时断电，有重叠文件、旧前缀及缺口时只补真正缺失的区间',async t=>{
  const b=bytes(3*MB),f=await fixture(t,b),u=f.make();await u.check();
  const file=partPath(u.offer,f.dir);
  await fs.writeFile(file,b.subarray(0,MB+1000));
  await fs.writeFile(file+'.'+MB,b.subarray(MB,2*MB));
  await fs.writeFile(file+'.'+(2*MB+133),b.subarray(2*MB+133));
  assert.equal(await saved(u.offer,f.dir),b.length-133);
  const got=[];
  f.fetch=async(_,o)=>{const [i,j]=indices(o);got.push([i,j]);return range(b,i,j)};
  const v=f.make();await v.check();assert.equal(v.state.phase,'ready',v.state.error);
  assert.deepEqual(got,[[2*MB,2*MB+133]]);
  assert.deepEqual(await fs.readFile(v.file),b);
});
test('忽略 Range 的站点只收一次整包，绝不并发四个 200',async t=>{
  const b=bytes(2*MB),f=await fixture(t,b),u=f.make();
  let calls=0;
  f.fetch=async()=>{calls++;return new Response(b,{headers:{'content-length':b.length}})};
  await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'ready');assert.equal(calls,1);assert.deepEqual(await fs.readFile(u.file),b);
});
test('腾讯部分响应后断流，其余字节转到 GitHub，下载不重复、保留进入安装的完整校验',async t=>{
  const b=bytes(4*MB),f=await fixture(t,b);
  let wire=0,cn=0,gh=0;
  f.fetch=async(url,o)=>{
    const [i,j]=indices(o);
    if(url===domestic()){cn++;wire+=1024;return range(b,i,j,i+1024)}
    assert.equal(url,github());gh++;wire+=j-i;return range(b,i,j);
  };
  const u=f.make();await u.check();await u.fetchPackage();
  assert.equal(u.state.phase,'ready',u.state.error);
  assert(cn>0&&gh>0);assert.equal(wire,b.length);assert.deepEqual(await fs.readFile(u.file),b);
});
test('格式损坏的索引退回并发整包；结构正确但内容伪造须整包校验重取',async t=>{
  for(const tamper of [false,true]){
    const a=bytes(4*MB),b=bytes(4*MB,123),f=await fixture(t,b,a);
    f.map=tamper?{...await blockMap(f.prefix),sha256:sha(b)}:{format:'evil',urls:['https://other.invalid/']};
    let full=0,ranges=0;
    f.fetch=async(url,o)=>{
      assert.equal(url,domestic());
      if(!o.headers.Range){full++;return new Response(b)}
      ranges++;return range(b,...indices(o));
    };
    const u=f.make();await u.check();await u.fetchPackage();
    assert.equal(u.state.phase,'ready',u.state.error);assert.deepEqual(f.actions,[]);
    assert.deepEqual(await fs.readFile(f.target),b);
    assert.equal(full,tamper?1:0);assert.equal(ranges,tamper?0:4);
  }
});
test('分段返回错位、HTML、错误总长度不拼进原断点，不误报可安装',async t=>{
  const b=bytes(2*MB),f=await fixture(t,b),u=f.make();await u.check();
  const tmp=partPath(u.offer,f.dir);
  await fs.writeFile(tmp,b.subarray(0,437));
  for(const kind of ['wrong','html','other']){
    f.fetch=async(url,o)=>{
      const [i,j]=indices(o);
      return new Response(b.subarray(i,j),{status:206,headers:{
        'content-type':kind==='html'?'text/html':'application/octet-stream',
        'content-range':'bytes '+(kind==='wrong'?i-1:i)+'-'+(j-1)+'/'+(kind==='other'?b.length-1:b.length)
      }});
    };
    await u.fetchPackage();assert.equal(u.state.phase,'download-error');
    assert.equal(await saved(u.offer,f.dir),437);
    await u.apply();assert.deepEqual(f.actions,[]);
  }
});
test('测速只累加本次下载字节，扣除本地复用和上次断点；停滞一段时间后不虚报速度',()=>{
  let now=0;const changes=[];
  const m=meter({size:100*MB,cnbUrl:'cn'},(pct,d)=>changes.push({pct,...d}),()=>now);
  try{
    m.begin(10*MB,60*MB);m.route('cn');now=1000;m.add(5*MB);
    const s=changes.at(-1);
    assert.equal(s.bytesPerSecond,5*MB);assert.equal(s.remainingSeconds,5);
    assert.equal(s.source,'腾讯 CNB');assert.equal(s.totalBytes,40*MB);assert.equal(s.pct,37);
    for(let i=0;i<11;i++){now+=500;m.add(0)}
    assert.equal(changes.at(-1).bytesPerSecond,0);assert.equal(changes.at(-1).remainingSeconds,null);
    m.stage('verify');assert.equal(changes.at(-1).stage,'verify');
  }finally{m.close()}
});
test('右侧更新显示来源、速度及预计时间，切到校验和安装时清掉过期速度',async()=>{
  const elements={};let render;
  const el=id=>elements[id]??={classList:{toggle(){},add(){}},addEventListener(){},focus(){}};
  const s={current:old,version:next,phase:'downloading',progress:25,transfer:{
    stage:'transfer',bytesPerSecond:2*MB,remainingSeconds:72,totalBytes:192*MB,receivedBytes:48*MB,reusedBytes:68*MB,source:'腾讯 CNB'}};
  const api={state:async()=>s,onState:f=>render=f};
  const context={window:{desktop:{winUpdate:api},ButtonLoading:{wrap:f=>f},addEventListener(){}},
    document:{body:el('body'),getElementById:el},setInterval(){}};
  await vm.runInNewContext(await fs.readFile(path.join(__dirname,'../app/windows-update-view.js'),'utf8'),context);
  assert.equal(el('wuTransfer').hidden,false);
  assert.match(el('wuTransfer').textContent,/腾讯 CNB.*增量.*2\.0 MB\/s.*1 分 12 秒/);
  assert.match(el('wuStatus').textContent,/25%.*48\.0 MB.*192\.0 MB/);
  render({...s,transfer:{stage:'verify'}});
  assert.match(el('wuTransfer').textContent,/校验/);assert.doesNotMatch(el('wuTransfer').textContent,/MB/);
  render({...s,phase:'ready',progress:100});assert.equal(el('wuTransfer').hidden,true);
  assert.equal(el('wuAction').textContent,'重启并安装');
});
