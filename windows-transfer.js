'use strict';
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {blockMap,parseMap,plan,reusableRanges,MAX_INDEX}=require('./windows-blockmap');
const MB=1024*1024,LANES=4;
const percent=(n,size)=>size?Math.min(99,Math.floor(100*n/size)):99;
const partPath=(o,dir)=>path.join(dir,o.name+'.'+o.hash+'.part');
const diskError=e=>['ENOSPC','EDQUOT','EACCES','EPERM','EBUSY','EROFS','EIO','ECACHE'].includes(e.code);
const failure=(message,code)=>Object.assign(Error(message),{code});
async function digest(file){
  const hash=crypto.createHash('sha256');
  for await(const bytes of fs.createReadStream(file))hash.update(bytes);
  return hash.digest('hex');
}
async function localSize(file){
  try{
    const s=await fsp.lstat(file);
    if(!s.isFile()||s.nlink!==1)throw failure('更新缓存不是独立文件，请检查更新目录','ECACHE');
    return s.size;
  }catch(e){if(e.code==='ENOENT')return 0;throw e;}
}
const length=part=>part.end-part.start;
const sum=parts=>parts.reduce((n,p)=>n+length(p),0);

// .part is always a real contiguous prefix (also understood by old clients).
// .part.N contains bytes starting at N, not a sparse file. A crash can leave
// overlap during assembly: take the union, never count or append a byte twice.
async function fragments(o,dir){
  const tmp=partPath(o,dir),prefix=path.basename(tmp)+'.',files=[{start:0,file:tmp}];
  const names=await fsp.readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e});
  for(const name of names){
    if(!name.startsWith(prefix))continue;
    const n=name.slice(prefix.length);
    if(/^[1-9]\d{0,9}$/.test(n)&&Number(n)<o.size)files.push({start:Number(n),file:path.join(dir,name)});
  }
  return files.sort((a,b)=>a.start-b.start);
}
async function savedParts(o,dir){
  let upto=0;const result=[];
  for(const {start,file} of await fragments(o,dir)){
    const n=await localSize(file),end=start+n;
    if(end>o.size){await fsp.unlink(file);continue;}
    if(!n||end<=upto)continue;
    const begin=Math.max(start,upto);
    result.push({start:begin,end,file,offset:begin-start});upto=end;
  }
  return result;
}
async function saved(o,dir){return sum(await savedParts(o,dir))}
async function discard(o,dir){
  for(const {file} of await fragments(o,dir))await fsp.rm(file,{force:true});
}

// Only count newly received bytes toward throughput. Locally copied blocks
// and prefixes saved before a restart reduce ETA without inflating speed.
function meter(o,notify,clock=()=>performance.now()){
  let done=0,total=o.size,source='',samples=[],lastTime=-Infinity,lastPct=-1,stage='preparing';
  function emit(force=false){
    const now=clock(),pct=percent(done,total);
    if(!force&&now-lastTime<400&&!(lastPct===0&&pct>0))return;
    lastPct=pct;lastTime=now;
    let speed=0;
    if(stage==='transfer'){
      samples.push([now,done]);
      while(samples.length>2&&samples[1][0]<=now-4000)samples.shift();
      const [t,n]=samples[0];
      if(now-t>=300)speed=Math.round(1000*(done-n)/(now-t));
    }
    const eta=speed>0&&total>done?Math.ceil((total-done)/speed):null;
    notify(pct,{stage,source,receivedBytes:done,totalBytes:total,reusedBytes:o.size-total,
      bytesPerSecond:speed,remainingSeconds:eta});
  }
  const timer=setInterval(()=>{if(stage==='transfer')emit()},500);
  timer.unref?.();
  return {
    begin(n,reused=0){
      stage='transfer';source='';done=n;total=o.size-reused;
      samples=[[clock(),n]];emit(true);
    },
    route(url){
      const next=url===o.cnbUrl?'腾讯 CNB':'GitHub';
      if(source!==next){source=next;emit(true)}
    },
    add(n){done+=n;emit()},
    stage(s,n=done){stage=s;done=n;emit(true)},
    close(){clearInterval(timer)}
  };
}

async function getMap(o,request){
  const urls=o.githubFirst?[o.url,o.cnbUrl]:[o.cnbUrl,o.url];
  for(const url of urls.filter(Boolean)){
    const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),3500);
    try{
      const res=await request(url+'.blockmap',{credentials:'omit',cache:'no-store',signal:ctrl.signal,
        headers:{Accept:'application/octet-stream','User-Agent':'2CatPrice-Updater'}});
      if(res.status!==200||!res.body||Number(res.headers.get('content-length'))>MAX_INDEX){
        await res.body?.cancel().catch(()=>{});continue;
      }
      let n=0;const chunks=[];
      for await(const bytes of Readable.fromWeb(res.body,{signal:ctrl.signal})){
        n+=bytes.length;if(n>MAX_INDEX)throw Error('增量索引过大');chunks.push(bytes);
      }
      return parseMap(Buffer.concat(chunks),o);
    }catch{/* Optional optimization: other mirror or regular range download. */}
    finally{clearTimeout(timer);ctrl.abort()}
  }
  return null;
}

async function findReusable(o,base,request){
  if(!base)return [];
  try{
    const size=await localSize(base);
    if(!size||size>=2**31)return [];
    const target=await getMap(o,request);
    if(!target)return [];
    const local=await blockMap(base);
    const reuse=reusableRanges(local,target);
    // An unhelpful or fragmented hint must not turn one download into
    // thousands of requests or make the client fetch arbitrary locations.
    return sum(reuse)>=o.size*.05&&reuse.length<=96?reuse:[];
  }catch{return []}
}

function responseStart(res,start,end,size){
  if(res.status===416)throw failure('下载地址不支持此续传位置','ERANGE');
  if(!res.body||![200,206].includes(res.status))throw failure('下载更新包失败（HTTP '+res.status+'）','EHTTP');
  if(/^(?:text\/|application\/(?:[^;]+\+)?json)/i.test(res.headers.get('content-type')||'')||
     !/^(identity)?$/i.test(res.headers.get('content-encoding')||''))throw Error('下载地址没有返回原始更新包');
  const range=res.headers.get('content-range'),len=res.headers.get('content-length');
  if(res.status===206){
    const m=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(range||'');
    if(!m||Number(m[1])!==start||Number(m[2])!==end-1||Number(m[3])!==size)
      throw Error('续传位置不匹配');
  }else if(range)throw Error('下载响应范围异常');
  const want=res.status===206?end-start:size;
  if(len!==null&&(!/^\d+$/.test(len)||Number(len)!==want))throw Error('更新包大小不匹配');
  return res.status===206?start:0;
}

// One append-only writer per range. Never truncate a good prefix on a
// disconnect, an invalid Content-Range or a server that ignores Range.
async function receive({o,url,tmp,request,stats,part,fromStart,first,onRanges,active}){
  const split=!!part;
  let file=split&&part.start?tmp+'.'+part.start:tmp;
  let base=part?.start??0,end=part?.end??o.size,offset=await localSize(file);
  const start=base+offset;
  if(start===end)return;
  if(start>end)throw failure('更新缓存已变动，请重试','ECACHE');
  const headers={Accept:'application/octet-stream','User-Agent':'2CatPrice-Updater'};
  if(split)headers.Range='bytes='+start+'-'+(end-1);
  else if(offset&&!fromStart)headers.Range='bytes='+offset+'-';
  const ctrl=new AbortController();active?.add(ctrl);
  let idle=setTimeout(()=>ctrl.abort(),split?8000:30000),res,whole=false;
  try{
    res=await request(url,{headers,credentials:'omit',cache:'no-store',signal:ctrl.signal});
    let pos=responseStart(res,fromStart?0:start,end,o.size);
    if(split&&res.status===200){
      if(!first)throw failure('下载地址不支持分段','ERANGE');
      // First response is already the full installer. Consume it once;
      // do not launch three more full downloads or throw away this body.
      whole=true;file=tmp;base=0;end=o.size;offset=await localSize(file);stats.begin(offset);
    }else if(split)onRanges();
    clearTimeout(idle);idle=setTimeout(()=>ctrl.abort(),30000);
    stats.route(url);
    const h=await fsp.open(file,'a',0o600);
    try{
      const info=await h.stat();
      if(!info.isFile()||info.nlink!==1||info.size!==offset)throw failure('更新缓存已变动，请重试','ECACHE');
      let flushed=base+offset;
      for await(const bytes of Readable.fromWeb(res.body,{signal:ctrl.signal})){
        idle.refresh();
        if(pos+bytes.length>end){
          await h.truncate(offset);
          throw Error('更新包超过发布大小');
        }
        const skip=Math.max(0,base+offset-pos);
        pos+=bytes.length;
        if(skip>=bytes.length)continue;
        await h.writeFile(bytes.subarray(skip));
        stats.add(bytes.length-skip);
        if(pos-flushed>=4*MB){await h.sync();flushed=pos;}
      }
      if(pos!==end){
        if(res.status===200&&!res.headers.has('content-length'))await h.truncate(offset);
        throw Error('更新包下载中断');
      }
    }finally{try{await h.sync()}finally{await h.close()}}
    return res.status===200?'full':'range';
  }catch(e){
    const timeout=ctrl.signal.aborted;
    ctrl.abort();
    if(res?.body&&!res.body.locked)await res.body.cancel().catch(()=>{});
    if(diskError(e))throw e;
    if(whole)throw failure('整包传输中断，继续下载','EFULL');
    if(timeout)throw Error('下载超时');
    throw e;
  }finally{clearTimeout(idle);active?.delete(ctrl)}
}

async function complete(ctx){
  const {tmp,file,o,dir,stats}=ctx;
  stats.stage('verify');
  if(await localSize(tmp)!==o.size)throw Error('更新包下载中断');
  if(await digest(tmp)!==o.hash){
    await discard(o,dir);
    throw failure('更新包 SHA-256 不匹配，请重新下载','EHASH');
  }
  await fsp.rename(tmp,file);
  await discard(o,dir).catch(()=>{});
  return file;
}

// Legacy open-ended ranges also cover small installers and hosts without
// multi-range support. This is the fallback after a failed reconstruction.
async function sequential(ctx){
  const {o,stats,tmp}=ctx;
  const urls=(o.githubFirst?[o.apiUrl,o.url,o.cnbUrl]:[o.cnbUrl,o.apiUrl,o.url]).filter(Boolean);
  let retried=false,fromStart=false;
  for(const [i,url] of urls.entries()){
    const offset=await localSize(tmp);
    stats.begin(offset);
    try{
      if(offset<o.size)await receive({...ctx,url,fromStart});
      return await complete(ctx);
    }catch(e){
      if(!offset&&await localSize(tmp)===0)await fsp.rm(tmp,{force:true});
      if(diskError(e))throw e;
      if(url===o.cnbUrl&&!retried&&(e.code==='ERANGE'||await localSize(tmp)>offset)){
        retried=true;urls.splice(i+1,0,url);
      }
      if(i===urls.length-1)throw e;
      fromStart=e.code==='ERANGE';
    }
  }
  throw Error('缺少更新地址');
}

function requests(pieces){
  const missing=pieces.filter(p=>p.kind==='net');
  const span=Math.max(256*1024,Math.min(16*MB,Math.ceil(sum(missing)/LANES)));
  const tasks=[];
  for(const p of missing){
    for(let start=p.start;start<p.end;start+=span)tasks.push({start,end:Math.min(p.end,start+span)});
  }
  return tasks;
}

// One GET doubles as the range probe. Only a valid 206 opens the other
// lanes. On failure, drain all writers before retrying, merging or falling back.
async function parallel(ctx,tasks){
  const {o,tmp}=ctx;
  // Prefer the browser URL to spending a GitHub API request on every range.
  const urls=(o.githubFirst?[o.url,o.apiUrl,o.cnbUrl]:[o.cnbUrl,o.url,o.apiUrl]).filter(Boolean);
  const active=new Set(),workers=[],unavailable=new Set(),degraded=new Set();
  let began=false,failed,full=false,cursor=0,noRanges=false;
  const onRanges=()=>{
    if(began||failed)return;
    began=true;
    while(workers.length<LANES-1&&cursor<tasks.length)workers.push(worker());
  };
  async function worker(){
    try{
      while(!failed&&!full&&cursor<tasks.length){
        const part=tasks[cursor++];
        const file=part.start?tmp+'.'+part.start:tmp;
        const routes=urls.slice().sort((a,b)=>Number(degraded.has(a))-Number(degraded.has(b)));
        let last,retried=false,success=false;
        for(const [i,url] of routes.entries()){
          if(failed||unavailable.has(url))continue;
          const first=!began;
          try{
            const mode=await receive({...ctx,url,part,active,first,onRanges});
            if(mode==='full')full=true;
            success=true;break;
          }catch(e){
            if(failed)return;
            if(diskError(e)||e.code==='EFULL')throw e;
            last=e;
            if(e.code==='ERANGE')noRanges=true;
            if(e.code==='EHTTP'||e.code==='ERANGE')unavailable.add(url);
            else if(!retried&&url===o.cnbUrl&&await localSize(file)>0){
              // A transient disconnect should not require a working VPN.
              retried=true;routes.splice(i+1,0,url);
            }else degraded.add(url);
          }
        }
        if(!success&&!failed){
          if(noRanges)throw failure('改用单连接续传','ERANGE');
          throw last||Error('更新线路暂时不可用');
        }
      }
    }catch(e){
      if(!failed){failed=e;for(const ctrl of active)ctrl.abort()}
    }
  }
  await worker();
  await Promise.all(workers);
  if(failed)throw failed;
  return full;
}

// Assemble in order, in the existing prefix file, not in a second full-size
// copy. A verified final hash is mandatory even after reusing local content.
async function assemble(ctx,reuse){
  const {o,dir,tmp,base,stats}=ctx;
  const parts=plan(o.size,await savedParts(o,dir),reuse);
  if(parts.some(p=>p.kind==='net'))throw Error('更新包分段未下载完整');
  if(parts.length===1&&parts[0].file===tmp)return;
  stats.stage('assemble');
  const h=await fsp.open(tmp,'a',0o600);
  try{
    const current=await h.stat();
    if(!current.isFile()||current.nlink!==1)throw failure('更新缓存已变动，请重试','ECACHE');
    let at=current.size;
    for(const p of parts){
      if(p.file===tmp)continue;
      if(at!==p.start)throw failure('更新缓存已变动，请重试','ECACHE');
      const input=p.kind==='local'?base:p.file;
      const stream=fs.createReadStream(input,{start:p.offset,end:p.offset+length(p)-1,highWaterMark:MB});
      try{
        for await(const bytes of stream){await h.writeFile(bytes);at+=bytes.length;}
      }catch(e){
        if(e.code==='ENOENT')throw failure('本地更新包已移走','EBASE');
        throw e;
      }
      if(at!==p.end)throw failure('本地更新包已变动','EBASE');
      // Delete only a fragment already committed to the output. This keeps
      // peak disk use near one extra range instead of a second entire copy.
      if(p.kind==='saved'){
        await h.sync();
        await fsp.unlink(p.file).catch(()=>{});
      }
    }
  }finally{try{await h.sync()}finally{await h.close()}}
}

async function download(o,dir,request,progress=()=>{},{base}={}){
  await fsp.mkdir(dir,{recursive:true});
  const file=path.join(dir,o.name),tmp=partPath(o,dir);
  if(await localSize(file)===o.size&&await digest(file)===o.hash)return file;
  const stats=meter(o,progress),ctx={o,dir,file,tmp,request,base,stats};
  try{
    const parts=await savedParts(o,dir);
    if(o.size<MB)return await sequential(ctx);
    stats.stage('preparing',sum(parts));
    const reuse=sum(parts)===o.size?[]:await findReusable(o,base,request);
    const pieces=plan(o.size,parts,reuse);
    stats.begin(sum(parts),sum(pieces.filter(p=>p.kind==='local')));
    try{
      if(!await parallel(ctx,requests(pieces)))await assemble(ctx,reuse);
      return await complete(ctx);
    }catch(e){
      // Never discard completed ranges just because the network went away.
      // An untrusted map, a bad base or an ignored Range is recoverable.
      if(['EHASH','EBASE','ERANGE','EFULL'].includes(e.code))return await sequential(ctx);
      throw e;
    }
  }finally{stats.close()}
}

module.exports={download,localSize,digest,percent,saved,partPath,meter};
