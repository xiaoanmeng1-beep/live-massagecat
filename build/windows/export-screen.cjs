// Read only the app's file-origin IndexedDB and local-storage copy, never its session partitions.
const {app,BrowserWindow}=require('electron'),fs=require('fs'),os=require('os'),path=require('path');
const dest=path.resolve(process.argv[2]),profile=path.join(os.homedir(),'Library/Application Support/used-car-valuation');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'valuation-settings-package-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
  for(const rel of ['Local Storage/leveldb','IndexedDB/file__0.indexeddb.leveldb','IndexedDB/file__0.indexeddb.blob']){
    if(!fs.existsSync(path.join(profile,rel)))continue;
    fs.mkdirSync(path.dirname(path.join(tmp,rel)),{recursive:true});fs.cpSync(path.join(profile,rel),path.join(tmp,rel),{recursive:true,filter:p=>path.basename(p)!=='LOCK'});
  }
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true}});
  const blank=path.join(tmp,'read.html');fs.writeFileSync(blank,'<!doctype html>');
  await w.loadFile(blank);
  const prefs=await w.webContents.executeJavaScript(`(async()=>{
    const settings={};for(const k of ['valuation-banner-image-size-v1','account-panel-width','board-host-guide-v1','app.background-transparency-v1','app.card-transparency-v1','board.danmaku-scale-v1','live-board-text-copy-v1','live-board-height','vehicle-photo-position','live-voice-rules-v2','voice-editor-v1-Style','voice-editor-v1-Text']){
      const v=localStorage.getItem(k);if(v!==null)settings[k]=v;
    }
    let banner=null;
    if((await indexedDB.databases()).some(d=>d.name==='valuation-banner-media')){
      const row=await new Promise((res,rej)=>{const q=indexedDB.open('valuation-banner-media');q.onerror=()=>rej(q.error);q.onsuccess=()=>{
        const db=q.result;let r=db.transaction('images').objectStore('images').get('current');r.onsuccess=()=>{res(r.result);db.close()};r.onerror=()=>rej(r.error)}});
      if(row){const result=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsDataURL(row.blob)});
        banner={name:row.name,mime:row.blob.type,data:result.split(',')[1]};}
    }return {settings,banner};
  })()`);
  fs.writeFileSync(dest,JSON.stringify(prefs));console.log('设置项:',Object.keys(prefs.settings),'公屏图片字节:',prefs.banner?Buffer.from(prefs.banner.data,'base64').length:0);
  w.destroy();app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>{try{fs.rmSync(tmp,{recursive:true,force:true})}catch{}});
