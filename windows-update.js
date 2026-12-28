'use strict';
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path'), crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const REPO='xiaoanmeng1-beep/live-massagecat', RELEASES='https://api.github.com/repos/'+REPO+'/releases', API=RELEASES+'/latest';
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
  const name='2CatPrice-Update-'+v+'-win-x64.exe',url='https://github.com/'+REPO+'/releases/download/'+tag+'/'+name;
  const a=r.assets?.find(a=>a.name===name && a.state==='uploaded');
  if(!a || a.browser_download_url!==url || !/^sha256:[0-9a-f]{64}$/.test(a.digest) ||
      !Number.isSafeInteger(a.size)||a.size<=0||a.size>=2**31)throw Error('新版尚未提供可校验的 Windows x64 更新包');
  // Never follow an API URL supplied by a release note or an untrusted asset field.
  const apiUrl=Number.isSafeInteger(a.id)&&a.id>0?RELEASES+'/assets/'+a.id:null;
  return {version:v,notes:String(r.body||'本次发布未填写更新说明。').slice(0,40000),apiUrl,url,name,size:a.size,hash:a.digest.slice(7)};
}
async function digest(file){
  const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}
// The hash binds a saved prefix to one exact file, even if an asset is replaced in-place.
const partPath=(o,dir)=>path.join(dir,o.name+'.'+o.hash+'.part');
const percent=(n,size)=>Math.min(99,Math.floor(n*100/size));
async function localSize(file){
  try{
    const s=await fsp.lstat(file);
    if(!s.isFile()||s.nlink!==1)throw Error('更新缓存不是独立文件，请检查更新目录');
    return s.size;
  }catch(e){if(e.code==='ENOENT')return 0;throw e;}
}
async function saved(o,dir){
  const n=await localSize(partPath(o,dir));
  if(n>o.size){await fsp.unlink(partPath(o,dir));return 0;}
  return n;
}
function responseStart(res,offset,size){
  if(!res.body||![200,206].includes(res.status))throw Error('下载更新包失败（HTTP '+res.status+'）');
  if(/^(?:text\/|application\/(?:[^;]+\+)?json)/i.test(res.headers.get('content-type')||''))
    throw Error('下载地址没有返回更新包');
  const range=res.headers.get('content-range'),len=res.headers.get('content-length');
  // Range is open-ended. Never append a different file or a shifted segment.
  if(res.status===206){
    const m=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(range||'');
    if(!m||Number(m[1])!==offset||Number(m[2])!==size-1||Number(m[3])!==size)
      throw Error('续传位置不匹配');
  }else if(range)throw Error('下载响应范围异常');
  const start=res.status===206?offset:0;
  if(len!==null&&Number(len)!==size-start)throw Error('更新包大小不匹配');
  return start;
}
async function transfer(o,url,tmp,offset,request,progress,fromStart){
  const headers={Accept:'application/octet-stream','User-Agent':'2CatPrice-Updater'};
  if(offset&&!fromStart)headers.Range='bytes='+offset+'-';
  const ctrl=new AbortController();
  // A slow, progressing transfer must not expire because of a fixed total time limit.
  const idle=setTimeout(()=>ctrl.abort(),30000);
  try{
    const res=await request(url,{headers,credentials:'omit',cache:'no-store',signal:ctrl.signal});
    if(res.status===416)throw Object.assign(Error('下载地址不支持此续传位置'),{code:'ERANGE'});
    let pos=responseStart(res,offset,o.size);
    const handle=await fsp.open(tmp,'a',0o600);
    try{
      const info=await handle.stat();
      if(!info.isFile()||info.nlink!==1||info.size!==offset)throw Error('更新缓存已变动，请重试');
      let flushed=offset,last=percent(offset,o.size);
      for await(const chunk of Readable.fromWeb(res.body,{signal:ctrl.signal})){
        idle.refresh();
        if(pos+chunk.length>o.size)throw Error('更新包超过发布大小');
        // A server may ignore Range and send the whole file. Keep the saved
        // prefix until the response crosses it; never append the prefix twice.
        const from=Math.max(0,offset-pos);
        pos+=chunk.length;
        if(from>=chunk.length)continue;
        await handle.writeFile(chunk.subarray(from));
        if(pos-flushed>=4*1024*1024){await handle.sync();flushed=pos;}
        const pct=percent(pos,o.size);
        if(last!==pct){last=pct;progress(pct);}
      }
      if(pos!==o.size){
        // A clean EOF on an unlabelled, short 200 can be a different file.
        // Network exceptions and correctly sized but interrupted transfers
        // keep all received bytes; an invalid response keeps the prior prefix.
        if(res.status===200&&!res.headers.has('content-length'))await handle.truncate(offset);
        throw Error('更新包下载中断');
      }
    }finally{try{await handle.sync();}finally{await handle.close();}}
  }catch(e){
    if(ctrl.signal.aborted)throw Error('下载超时');
    ctrl.abort();
    throw e;
  }finally{clearTimeout(idle);}
}
async function download(o,dir,request,progress=()=>{}){
  await fsp.mkdir(dir,{recursive:true});
  const file=path.join(dir,o.name),tmp=partPath(o,dir);
  if(await localSize(file)===o.size && await digest(file)===o.hash)return file;
  // Ask the API for a fresh redirect on each attempt, never persist signed URLs.
  const urls=o.apiUrl?[o.apiUrl,o.url]:[o.url];
  let fromStart=false;
  for(const [i,url] of urls.entries()){
    const offset=await saved(o,dir);
    progress(percent(offset,o.size));
    try{
      if(offset<o.size)await transfer(o,url,tmp,offset,request,progress,fromStart);
      if(await localSize(tmp)!==o.size)throw Error('更新包下载中断');
      if(await digest(tmp)!==o.hash){
        await fsp.unlink(tmp);
        throw Error('更新包 SHA-256 不匹配，请重新下载');
      }
    }catch(e){
      if(!offset&&await localSize(tmp)===0)await fsp.rm(tmp,{force:true});
      if(i===urls.length-1||['ENOSPC','EDQUOT','EACCES','EPERM','EBUSY','EROFS'].includes(e.code))throw e;
      fromStart=e.code==='ERANGE';
      continue;
    }
    await fsp.rename(tmp,file);
    return file;
  }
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
  constructor({current,dir,request,install,quit,changed=()=>{},getSkip=()=>'',setSkip=()=>{}}){
    Object.assign(this,{dir,request,install,quit,changed,getSkip,setSkip});
    this.state={current,phase:'idle',version:'',notes:'',progress:0,error:'',skipped:false,resumable:false};
    this.offer=null;this.attemptedHash=null;
  }
  set(p){Object.assign(this.state,p);this.changed({...this.state});return this.state;}
  async check(){
    if(['checking','downloading','ready','installing'].includes(this.state.phase))return this.state;
    this.offer=null;this.set({phase:'checking',version:'',notes:'',error:'',skipped:false,progress:0,resumable:false});
    try{
      const r=await this.request(API,{credentials:'omit',cache:'no-store',headers:{Accept:'application/vnd.github+json','User-Agent':'2CatPrice-Updater'},signal:AbortSignal.timeout(15000)});
      if(r.status===404)return this.set({phase:'empty'});
      if(!r.ok)throw Error('GitHub 检查失败（HTTP '+r.status+'）');
      const o=this.offer=offerFor(await r.json(),this.state.current);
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
    this.set({phase:'downloading',error:''});
    try{
      this.file=await download(this.offer,this.dir,this.request,p=>this.set({progress:p}));
      return this.set({phase:'ready',progress:100,resumable:false});
    }catch(e){
      const n=await saved(this.offer,this.dir).catch(()=>0);
      return this.set({phase:'download-error',error:e.message,resumable:n>0,progress:percent(n,this.offer.size)});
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
  // A previous updater EXE may still be running just after relaunch; retry cleanup on a later startup.
  void fsp.readdir(service.dir,{withFileTypes:true}).then(async entries=>{
    for(const e of entries){
      const m=/^2CatPrice-Update-(\d+\.\d+\.\d+)-win-x64\.exe(?:\.[a-f0-9]{64}\.part)?$/.exec(e.name);
      if(e.isFile() && m && version.test(m[1]) && !newer(m[1],service.state.current))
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
module.exports={API,offerFor,newer,download,WindowsUpdater,registerWindowsUpdater};
