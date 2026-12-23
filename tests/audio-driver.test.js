'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {registerAudioDriver,createSetupService,removeVirtualDrivers,windowsScript}=require('../audio-driver');

test('只接受本机主界面发起的状态与一键切换，不再暴露下载/安装入口',async()=>{
  const handlers=new Map(),ipcMain={handle:(name,fn)=>handlers.set(name,fn)};
  const mainFrame={url:pathToFileURL(path.resolve(__dirname,'../app/index.html')).href};
  const sender={mainFrame,isDestroyed:()=>false};
  registerAudioDriver({platform:'win32',ipcMain,getWindow:()=>({webContents:sender})});
  assert.deepEqual([...handlers.keys()],['audio-driver:status','audio-driver:setup']);
  for(const action of handlers.values()){
    assert.throws(()=>action({sender:{},senderFrame:mainFrame}),/本机主窗口/);
    assert.throws(()=>action({sender,senderFrame:{...mainFrame}}),/本机主窗口/);
  }
  const status=await handlers.get('audio-driver:status')({sender,senderFrame:mainFrame});
  assert.equal(status.platform,'win32');assert.ok(Array.isArray(status.virtual));
  mainFrame.url='https://example.invalid/';
  assert.throws(()=>handlers.get('audio-driver:setup')({sender,senderFrame:mainFrame}),/本机主窗口/);
});

test('没有虚拟声卡时一键切换只返回 clean，不执行任何卸载',async()=>{
  let removed=0;
  const service=createSetupService({platform:'win32',detect:async()=>[],
    remove:async()=>{removed++}});
  assert.deepEqual(await service.status(),{platform:'win32',virtual:[],present:false});
  assert.deepEqual(await service.setup(),{status:'clean',removed:[]});
  assert.equal(removed,0);
});

test('一键切换：卸载旧虚拟声卡并在复查为空后报告 done',async()=>{
  let present=true,cleaned=null;
  const service=createSetupService({platform:'win32',
    detect:async()=>present?['VB-CABLE']:[],
    remove:async names=>{cleaned=names;present=false;return {restartRequired:true}}});
  assert.deepEqual(await service.status(),{platform:'win32',virtual:['VB-CABLE'],present:true});
  assert.deepEqual(await service.setup(),{status:'done',removed:['VB-CABLE'],restartRequired:true});
  assert.deepEqual(cleaned,['VB-CABLE']);
  let macPresent=true;
  const mac=createSetupService({platform:'darwin',
    detect:async()=>macPresent?['BlackHole 2ch']:[],
    remove:async()=>{macPresent=false}});
  assert.deepEqual(await mac.setup(),{status:'done',removed:['BlackHole 2ch'],restartRequired:false});
});

test('取消管理员授权、卸载失败或仍有残留时给出明确结果，可再次尝试',async()=>{
  let state='cancel';
  const service=createSetupService({platform:'darwin',
    detect:async()=>['BlackHole 2ch'],
    remove:async()=>{if(state==='cancel')throw Error('exec: User canceled. (-128)');
      if(state==='fail')throw Error('permission denied')}});
  assert.equal((await service.setup()).status,'cancelled');
  state='fail';assert.equal((await service.setup()).status,'failed');
  state='ok';
  const remaining=createSetupService({platform:'darwin',detect:async()=>['BlackHole 2ch'],remove:async()=>{}});
  const out=await remaining.setup();
  assert.equal(out.status,'failed');assert.deepEqual(out.remaining,['BlackHole 2ch']);
});

test('重复点击共用同一次卸载任务',async()=>{
  let count=0,release;
  const gate=new Promise(resolve=>release=resolve);
  const service=createSetupService({platform:'darwin',
    detect:(()=>{let n=0;return async()=>n++===0?['BlackHole 2ch']:[]})(),
    remove:async()=>{count++;await gate}});
  const a=service.setup(),b=service.setup();
  assert.equal(a,b);release();
  assert.equal((await a).status,'done');assert.equal(count,1);
});

test('Windows 卸载脚本固定且只清理 VB-CABLE：不碰 Voicemeeter，不接收界面参数',async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-audio-test-'));
  try{
    let scriptText='',scriptExistedDuringRun=false;
    await removeVirtualDrivers('win32',['VB-CABLE'],{temp,exec:async(file,args,opts)=>{
      assert.match(file,/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
      assert.equal(opts.windowsHide,true);
      const launcher=args.at(-1);
      assert.match(launcher,/-Verb RunAs/);
      assert.match(launcher,/-Wait/);
      const match=launcher.match(/-File','(.+?)'\)/);
      assert.ok(match,'脚本路径应通过固定 -File 传入');
      scriptText=fs.readFileSync(match[1],'utf8');
      scriptExistedDuringRun=true;
      fs.accessSync(match[1]);
    }});
    assert.equal(scriptExistedDuringRun,true);
    assert.match(scriptText,/sc\.exe.*VBAudioVACMME/);
    assert.match(scriptText,/pnputil\.exe/);
    assert.match(scriptText,/\/delete-driver/);
    assert.match(scriptText,/VBCABLE_ControlPanel\.exe/);
    assert.match(scriptText,/\/scan-devices/);
    assert.doesNotMatch(scriptText,/VBAudioVAIO|Voicemeeter/i);
    assert.doesNotMatch(windowsScript,/https?:\/\//);
    // 临时脚本目录在结束后清理。
    assert.deepEqual(fs.readdirSync(temp),[]);
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
});

test('macOS 用系统管理员授权删除 BlackHole HAL 插件并重启 CoreAudio',async()=>{
  let got=null;
  await removeVirtualDrivers('darwin',['BlackHole 2ch'],{exec:async(file,args)=>{
    got={file,args};
  }});
  assert.equal(got.file,'/usr/bin/osascript');
  assert.equal(got.args[0],'-e');
  assert.match(got.args[1],/with administrator privileges/);
  for(const n of [2,16,64,256])assert.match(got.args[1],new RegExp('BlackHole'+n+'ch\\.driver'));
  assert.match(got.args[1],/killall -9 coreaudiod/);
});

test('安装包保留输出设置模块，旧版升级包继续带上它；模块内不再有厂商下载地址',()=>{
  const pkg=require('../package.json'),read=f=>fs.readFileSync(path.resolve(__dirname,'..',f),'utf8');
  assert.ok(pkg.build.files.includes('audio-driver.js')&&pkg.build.files.includes('app/**/*'));
  const manifest=read('build/windows/patch-0212.cjs');
  for(const f of ['audio-driver.js','app/voice-output.js','app/voice-output-view.js']){
    assert.ok(fs.existsSync(path.resolve(__dirname,'..',f)));
    assert.ok(manifest.includes("'"+f+"'"));
  }
  const source=read('audio-driver.js');
  assert.doesNotMatch(source,/https?:\/\//);
  assert.doesNotMatch(source,/BlackHole2ch-[0-9]|VBCABLE_Driver_Pack|\.pkg\b/);
});
