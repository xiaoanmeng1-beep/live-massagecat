'use strict';
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path'), crypto=require('node:crypto');
const {Transform,Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const REPO='xiaoanmeng1-beep/live-massagecat', API='https://api.github.com/repos/'+REPO+'/releases/latest';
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
  return {version:v,notes:String(r.body||'本次发布未填写更新说明。').slice(0,40000),url,name,size:a.size,hash:a.digest.slice(7)};
}
async function digest(file){
  const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}
async function download(o,dir,request,progress){
  await fsp.mkdir(dir,{recursive:true});
  const file=path.join(dir,o.name);
  if((await fsp.stat(file).catch(()=>null))?.size===o.size && await digest(file)===o.hash)return file;
  const tmp=file+'.'+crypto.randomUUID()+'.part';
  try{
    const res=await request(o.url,{credentials:'omit',signal:AbortSignal.timeout(30*60*1000)});
    if(!res.ok || !res.body)throw Error('下载更新包失败（HTTP '+res.status+'）');
    let n=0,last=-1;const h=crypto.createHash('sha256');
    const meter=new Transform({transform(chunk,enc,cb){
      n+=chunk.length;if(n>o.size)return cb(Error('更新包超过发布大小'));
      h.update(chunk);const pct=Math.floor(n/o.size*100);if(last!==pct){last=pct;progress(pct);}
      cb(null,chunk);
    }});
    await pipeline(Readable.fromWeb(res.body),meter,fs.createWriteStream(tmp,{flags:'wx',mode:0o600}));
    if(n!==o.size || h.digest('hex')!==o.hash)throw Error('更新包不完整或 SHA-256 不匹配，请重新下载');
    await fsp.rename(tmp,file);return file;
  }finally{await fsp.rm(tmp,{force:true}).catch(()=>{});}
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
    this.state={current,phase:'idle',version:'',notes:'',progress:0,error:'',skipped:false};this.offer=null;
  }
  set(p){Object.assign(this.state,p);this.changed({...this.state});return this.state;}
  async check(){
    if(['checking','downloading','ready','installing'].includes(this.state.phase))return this.state;
    this.offer=null;this.set({phase:'checking',version:'',notes:'',error:'',skipped:false,progress:0});
    try{
      const r=await this.request(API,{credentials:'omit',cache:'no-store',headers:{Accept:'application/vnd.github+json','User-Agent':'2CatPrice-Updater'},signal:AbortSignal.timeout(15000)});
      if(r.status===404)return this.set({phase:'empty'});
      if(!r.ok)throw Error('GitHub 检查失败（HTTP '+r.status+'）');
      const o=this.offer=offerFor(await r.json(),this.state.current);
      return this.set(o?{phase:'available',version:o.version,notes:o.notes,skipped:this.getSkip()===o.version}:{phase:'current'});
    }catch(e){return this.set({phase:'check-error',error:e.message});}
  }
  skip(){
    if(this.offer && this.state.phase==='available'){this.setSkip(this.offer.version);this.set({skipped:true});}
    return this.state;
  }
  async fetchPackage(){
    if(!this.offer || !['available','download-error'].includes(this.state.phase))return this.state;
    this.set({phase:'downloading',progress:0,error:''});
    try{this.file=await download(this.offer,this.dir,this.request,p=>this.set({progress:p}));return this.set({phase:'ready',progress:100});}
    catch(e){return this.set({phase:'download-error',error:e.message});}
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
      const m=/^2CatPrice-Update-(\d+\.\d+\.\d+)-win-x64\.exe$/.exec(e.name);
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
