// node scripts/check-installed-storage.cjs — two isolated Electron boots, no production IPC or profile.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if (!process.versions.electron) {
  const {spawnSync}=require('node:child_process');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'installed-profile-'));
  const dir=path.join(tmp,'估价 安装');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'fixture.html'),'<!doctype html><title>Profile regression</title>');
  try {
    for(const mode of ['write','read']){
      const r=spawnSync(require('electron'),[__filename,dir,mode],{stdio:'inherit',timeout:45000});
      if(r.error)throw r.error;
      assert.equal(r.status,0,mode+' process');
    }
    console.log('PASS: settings, IndexedDB image and persistent session survive two separate Electron boots in the installation tree.');
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
} else {
  const {app,BrowserWindow,session}=require('electron');
  const {configureWindowsStorage}=require('../portable-data');
  const [dir,mode]=process.argv.slice(-2),data=path.join(dir,'data');
  configureWindowsStorage(app,data);
  app.whenReady().then(async()=>{
    const profile=app.getPath('userData');
    for(const key of ['userData','sessionData','logs','crashDumps','temp']){
      assert.ok(fs.realpathSync(app.getPath(key)).startsWith(fs.realpathSync(data)+path.sep),key);
    }
    assert.equal(fs.realpathSync(session.defaultSession.storagePath),fs.realpathSync(profile));
    const separate=session.fromPartition('persist:test-account');
    assert.ok(fs.realpathSync(separate.storagePath).startsWith(fs.realpathSync(profile)+path.sep));
    const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
    await w.loadFile(path.join(dir,'fixture.html'));
    const write=mode==='write',url='https://example.invalid/';
    if(write)await separate.cookies.set({url,name:'fixture',value:'kept',expirationDate:Date.now()/1000+10000});
    assert.equal((await separate.cookies.get({url,name:'fixture'}))[0]?.value,'kept');
    assert.equal(await w.webContents.executeJavaScript(`(async()=>{
      const write=${write};
      const db=await new Promise((res,rej)=>{const r=indexedDB.open('valuation-banner-media',1);
        r.onupgradeneeded=()=>r.result.createObjectStore('images');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});
      if(write)localStorage.setItem('valuation-banner-image-size-v1','kept');
      const value=await new Promise((res,rej)=>{const tx=db.transaction('images',write?'readwrite':'readonly'),s=tx.objectStore('images');
        const r=write?s.put(new Blob(['stored-image-bytes']),'current'):s.get('current');
        tx.oncomplete=()=>res(r.result);tx.onabort=()=>rej(tx.error);});
      db.close();return localStorage.getItem('valuation-banner-image-size-v1')==='kept'&&(write||await value.text()==='stored-image-bytes');
    })()`),true);
    await separate.cookies.flushStore();session.defaultSession.flushStorageData();
    w.destroy();app.quit();
  }).catch(e=>{console.error(e);app.exit(1);});
}
