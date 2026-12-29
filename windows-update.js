'use strict';
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path'), crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {spawn}=require('node:child_process');
const {installerName}=require('./windows-blockmap');
const {download,localSize,digest,percent,saved}=require('./windows-transfer');
const {pathToFileURL}=require('node:url');
const REPO='xiaoanmeng1-beep/live-massagecat', RELEASES='https://api.github.com/repos/'+REPO+'/releases', API=RELEASES+'/latest';
const CNB_REPO='twocatprice/windows-updates', CNB='https://cnb.cool/'+CNB_REPO+'/-/';
// Public raw files work without a CNB session. The CNB OpenAPI is for the
// publisher only: it can require authentication even on a public repository.
const CNB_FEED=CNB+'git/raw/main/latest.json',MAX_FEED_BYTES=64*1024;
const PUBLIC_KEY=crypto.createPublicKey({type:'spki',format:'der',
  key:Buffer.from('MCowBQYDK2VwAyEA+KZf8L2/WY1WERSF8O2GrTX7js98mn7D7loa9fWBBVU=','base64')});
const version=/^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/;
function newer(a,b){
  if(!version.test(a)||!version.test(b))throw Error('版本号格式无效');
  const v=a.split('.').map(Number),w=b.split('.').map(Number);
  return (v[0]-w[0]||v[1]-w[1]||v[2]-w[2])>0;
}
function offerFor(r,current){
  if(r.draft||r.prerelease)return null;
  const tag=String(r.tag_name),v=tag.replace(/^v/,'');
  if(!newer(v,current))return null;
  const name=installerName(v),url='https://github.com/'+REPO+'/releases/download/'+tag+'/'+name;
  const a=r.assets?.find(a=>a.name===name && a.state==='uploaded');
  if(!a || a.browser_download_url!==url || !/^sha256:[0-9a-f]{64}$/.test(a.digest) ||
      !Number.isSafeInteger(a.size)||a.size<=0||a.size>=2**31)throw Error('新版尚未提供可校验的 Windows x64 更新包');
  // Never follow an API URL supplied by a release note or an untrusted asset field.
  const apiUrl=Number.isSafeInteger(a.id)&&a.id>0?RELEASES+'/assets/'+a.id:null;
  return {version:v,notes:String(r.body||'本次发布未填写更新说明。').slice(0,40000),apiUrl,url,name,size:a.size,hash:a.digest.slice(7)};
}
function manifestBytes({version,size,sha256,githubAssetId,notes}){
  return Buffer.from(JSON.stringify(['2CatPrice/windows-x64/v1',version,size,sha256,githubAssetId,notes]));
}
function withMirror(offer){
  if(!offer)return null;
  return {...offer,cnbUrl:CNB+'releases/download/v'+offer.version+'/'+offer.name};
}
function cnbOffer(manifest,current,key=PUBLIC_KEY){
  // Never trust a redirect URL, hash, release note, or version taken from an
  // unsigned mirror. The only file paths are derived from a signed stable version.
  const {version:v,size,sha256,githubAssetId:id,notes,signature}=manifest||{};
  if(typeof v!=='string'||!version.test(v)||!Number.isSafeInteger(size)||size<=0||size>=2**31||
    typeof sha256!=='string'||!/^[0-9a-f]{64}$/.test(sha256)||!Number.isSafeInteger(id)||id<1||
    typeof notes!=='string'||notes.length>40000||typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature)||
    Object.keys(manifest).length!==6)throw Error('国内更新清单格式无效');
  const sig=Buffer.from(signature,'base64');
  if(sig.toString('base64')!==signature||!crypto.verify(null,manifestBytes(manifest),key,sig))
    throw Error('国内更新清单签名不匹配');
  if(!newer(v,current))return null;
  const name=installerName(v);
  return withMirror({version:v,notes,name,size,hash:sha256,apiUrl:RELEASES+'/assets/'+id,
    url:'https://github.com/'+REPO+'/releases/download/v'+v+'/'+name});
}
async function readManifest(res){
  if(res.status!==200||!res.body){
    await res.body?.cancel().catch(()=>{});
    throw Error('国内检查失败（HTTP '+res.status+'）');
  }
  if(Number(res.headers.get('content-length'))>MAX_FEED_BYTES){
    await res.body.cancel().catch(()=>{});
    throw Error('国内更新清单过大');
  }
  const chunks=[];let size=0;
  for await(const chunk of Readable.fromWeb(res.body)){
    size+=chunk.length;
    if(size>MAX_FEED_BYTES)throw Error('国内更新清单过大');
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw Error('国内更新清单无效');}
}
// Compare both validated feeds instead of treating a stale, reachable CNB
// pointer as "latest". Only publication verification is deliberately isolated.
async function latest(request,current,key,domesticOnly){
  const deadline=new AbortController();
  const signal=AbortSignal.any([deadline.signal,AbortSignal.timeout(8000)]);
  const options=accept=>({credentials:'omit',cache:'no-store',headers:{Accept:accept,'User-Agent':'2CatPrice-Updater'},
    signal});
  async function domestic(){
    const res=await request(CNB_FEED,options('application/json, */*'));
    if(res.status===404){await res.body?.cancel().catch(()=>{});return undefined}
    return cnbOffer(await readManifest(res),current,key);
  }
  async function github(){
    const res=await request(API,options('application/vnd.github+json'));
    if(!res.ok){
      await res.body?.cancel().catch(()=>{});
      if(res.status===404)return undefined;
      throw Error('GitHub 检查失败（HTTP '+res.status+'）');
    }
    return offerFor(await res.json(),current);
  }
  if(domesticOnly)return domestic();
  // Never cut the other check short on a "no updates" result. Once there is
  // an actionable release, a blocked route gets a short grace period.
  let grace;
  function actionable(offer){
    if(offer&&!grace)grace=setTimeout(()=>deadline.abort(),2200);
    return offer;
  }
  const [cn,gh]=await Promise.allSettled([domestic().then(actionable),github().then(actionable)]);
  clearTimeout(grace);
  const a=cn.value,b=gh.value;
  if(a&&b&&a.version===b.version&&(a.hash!==b.hash||a.size!==b.size))
    throw Error('两个来源的同版本更新包不一致，请稍后重试');
  if(a&&(!b||!newer(b.version,a.version)))return a;
  // A verified older domestic pointer means a newer GitHub upload has not
  // been mirrored yet. Avoid requesting a newer EXE from the stale mirror.
  if(b&&a!==undefined)return b;
  if(b)return cn.status==='rejected'?{...withMirror(b),githubFirst:true}:withMirror(b);
  if(a===null||b===null)return null;
  if(cn.status==='fulfilled'&&gh.status==='fulfilled')return undefined;
  throw Error('腾讯 CNB：'+(cn.reason?.message||'未发布')+'；GitHub：'+(gh.reason?.message||'未发布'));
}
function launchInstaller(file,installDir){
  return new Promise((resolve,reject)=>{
    const c=spawn(file,[],{cwd:path.dirname(file),detached:true,stdio:'ignore',env:{
      ...process.env,TWOCAT_UPDATE_DIR:installDir,TWOCAT_UPDATE_PID:String(process.pid)
    }});
    c.once('error',reject);c.once('spawn',()=>{c.unref();resolve();});
  });
}
class WindowsUpdater{
  constructor({current,dir,request,install,quit,changed=()=>{},getSkip=()=>'',setSkip=()=>{},publicKey=PUBLIC_KEY,domesticOnly=false}){
    Object.assign(this,{dir,request,install,quit,changed,getSkip,setSkip,publicKey,domesticOnly});
    this.state={current,phase:'idle',version:'',notes:'',progress:0,error:'',skipped:false,resumable:false,transfer:null};
    this.offer=null;this.attemptedHash=null;
  }
  set(p){Object.assign(this.state,p);this.changed({...this.state});return this.state;}
  async check(){
    if(['checking','downloading','ready','installing'].includes(this.state.phase))return this.state;
    this.offer=null;this.set({phase:'checking',version:'',notes:'',error:'',skipped:false,progress:0,resumable:false,transfer:null});
    try{
      const o=this.offer=await latest(this.request,this.state.current,this.publicKey,this.domesticOnly);
      if(o===undefined)return this.set({phase:'empty'});
      if(!o)return this.set({phase:'current'});
      const n=await saved(o,this.dir),skipped=this.getSkip()===o.version;
      const file=path.join(this.dir,o.name);
      if(!skipped&&await localSize(file)===o.size&&await digest(file)===o.hash){
        this.file=file;
        return this.set({phase:'ready',version:o.version,notes:o.notes,progress:100});
      }
      this.set({phase:'available',version:o.version,notes:o.notes,skipped,progress:percent(n,o.size),resumable:n>0});
      // Resume only a download the user already started for these exact bytes.
      // A background version check must never start a new download or install.
      if(n>0&&!skipped&&this.attemptedHash!==o.hash)return this.fetchPackage();
      return this.state;
    }catch(e){return this.set({phase:'check-error',error:e.message});}
  }
  skip(){
    if(this.offer && this.state.phase==='available'){this.setSkip(this.offer.version);this.set({skipped:true});}
    return this.state;
  }
  async fetchPackage(){
    if(!this.offer || !['available','download-error'].includes(this.state.phase))return this.state;
    this.attemptedHash=this.offer.hash;
    this.set({phase:'downloading',error:'',transfer:null});
    try{
      const routes=this.domesticOnly?{...this.offer,apiUrl:null,url:null}:this.offer;
      this.file=await download(routes,this.dir,this.request,(progress,transfer)=>this.set({progress,transfer}),
        {base:path.join(this.dir,installerName(this.state.current))});
      return this.set({phase:'ready',progress:100,resumable:false,transfer:null});
    }catch(e){
      const n=await saved(this.offer,this.dir).catch(()=>0);
      // A partial delta is progress against the missing blocks, not the whole
      // installer. Assembly, by contrast, can already include copied blocks.
      const t=this.state.transfer;
      const size=t?.stage==='transfer'&&t.totalBytes?t.totalBytes:this.offer.size;
      return this.set({phase:'download-error',error:e.message,transfer:null,resumable:n>0,progress:percent(n,size)});
    }
  }
  async apply(){
    if(this.state.phase!=='ready')return this.state;
    this.set({phase:'installing',error:''});
    try{
      if(await digest(this.file)!==this.offer.hash)throw Error('本机更新包校验失败，请重新下载');
      await this.install(this.file);this.quit();return this.state;
    }catch(e){return this.set({phase:'download-error',error:e.message});}
  }
}
function registerWindowsUpdater({app,ipcMain,net,getWindow,store,dir}){
  if(process.platform!=='win32'||!app.isPackaged)return;
  const url=pathToFileURL(path.join(__dirname,'app','index.html')).href;
  const service=new WindowsUpdater({current:app.getVersion(),dir:path.join(dir,'updates'),request:(...args)=>net.fetch(...args),
    getSkip:()=>store.getSetting('windows.update.skip',''),setSkip:v=>store.setSetting('windows.update.skip',v),
    changed:s=>{const w=getWindow();if(w&&!w.isDestroyed()&&!w.webContents.isDestroyed()&&w.webContents.getURL()===url)w.webContents.send('win-update:state',s);},
    install:f=>launchInstaller(f,path.dirname(app.getPath('exe'))),quit:()=>app.quit()});
  // Keep exactly the current installer for the next delta. Do not delete
  // partial downloads of future versions. Locked files can wait one start.
  void fsp.readdir(service.dir,{withFileTypes:true}).then(async entries=>{
    for(const e of entries){
      const m=/^2CatPrice-Update-(\d+\.\d+\.\d+)-win-x64\.exe(?:\.[a-f0-9]{64}\.part(?:\.\d{1,10})?)?$/.exec(e.name);
      if(e.isFile() && m && version.test(m[1]) && !newer(m[1],service.state.current) && e.name!==installerName(service.state.current))
        await fsp.unlink(path.join(service.dir,e.name)).catch(()=>{});
    }
  }).catch(()=>{});
  for(const [key,fn] of Object.entries({state:()=>service.state,check:()=>service.check(),skip:()=>service.skip(),
    download:()=>service.fetchPackage(),install:()=>service.apply()})){
    ipcMain.handle('win-update:'+key,e=>{
      if(e.sender!==getWindow()?.webContents || e.senderFrame!==e.sender.mainFrame || e.senderFrame.url!==url)throw Error('更新操作仅限本机主窗口');
      return fn();
    });
  }
}
module.exports={API,CNB_REPO,CNB_FEED,MAX_FEED_BYTES,manifestBytes,cnbOffer,offerFor,newer,download,WindowsUpdater,registerWindowsUpdater};
