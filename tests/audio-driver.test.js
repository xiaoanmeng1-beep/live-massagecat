'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {registerAudioDriver,createDriverService}=require('../audio-driver');

test('只接受本机主界面发起的固定声卡操作，不对外暴露参数或命令',async()=>{
  const handlers=new Map(),ipcMain={handle:(name,fn)=>handlers.set(name,fn)};
  const mainFrame={url:pathToFileURL(path.resolve(__dirname,'../app/index.html')).href};
  const sender={mainFrame,isDestroyed:()=>false},sites=[];
  registerAudioDriver({platform:'win32',ipcMain,getWindow:()=>({webContents:sender}),
    shell:{openExternal:url=>sites.push(url)}});
  assert.deepEqual([...handlers.keys()],['audio-driver:status','audio-driver:install','audio-driver:website']);
  for(const action of handlers.values()){
    assert.throws(()=>action({sender:{},senderFrame:mainFrame}),/本机主窗口/);
    assert.throws(()=>action({sender,senderFrame:{...mainFrame}}),/本机主窗口/);
  }
  const site=handlers.get('audio-driver:website');
  await site({sender,senderFrame:mainFrame},'https://example.invalid/driver.exe');
  assert.deepEqual(sites,['https://vb-audio.com/Cable/']);
  mainFrame.url='https://example.invalid/';
  assert.throws(()=>site({sender,senderFrame:mainFrame}),/本机主窗口/);
});

test('Windows 驱动已登记但设备未就绪时不再启动安装',async()=>{
  let count=0;
  const service=createDriverService({platform:'win32',exec:async(cmd,args)=>{
    assert.match(cmd,/\\System32\\reg.exe$/);
    assert.equal(args[0],'query');assert.match(args[1],/\\VBAudioVACMME$/);count++;
  },request:()=>assert.fail('不得重复下载')});
  assert.deepEqual(await service.status(),{present:true});
  assert.deepEqual(await service.install(),{status:'present'});
  assert.equal(count,2);
});

test('只点安装才下载，重复点击只开一个 Mac 官方安装程序，不把打开当成装好',async()=>{
  const calls=[];
  const service=createDriverService({platform:'darwin',detect:()=>false,
    prepare:async()=>{calls.push('prepare');return {file:'BlackHole2ch.pkg'}},
    shell:{openPath:file=>{calls.push(file);return ''}}});
  assert.deepEqual(await service.status(),{present:false});assert.deepEqual(calls,[]);
  const a=service.install(),b=service.install();
  assert.equal(a,b);
  assert.deepEqual(await a,{status:'opened'});
  assert.deepEqual(calls,['prepare','BlackHole2ch.pkg']);
  assert.deepEqual(await service.status(),{present:false});
});

test('Windows 只在用户点击后打开已核对的厂商程序，保留 UAC，取消可重试',async()=>{
  const dir=path.join(os.tmpdir(),"测试文件夹 & '");let calls=0;
  const service=createDriverService({platform:'win32',detect:()=>false,prepare:async()=>({dir}),
    exec:async(cmd,args,opts)=>{
      assert.match(cmd,/\\System32\\WindowsPowerShell\\v1.0\\powershell.exe$/i);
      assert.equal(opts.cwd,path.join(dir,'driver'));
      assert.equal(opts.windowsHide,true);
      assert.match(args.at(-1),/VBCABLE_Setup_x64\.exe/);
      assert.match(args.at(-1),/-Verb RunAs/);
      assert.doesNotMatch(args.join(' '),/测试文件夹|Bypass|Silent|Restart-Computer/i);
      if(!calls++)throw Error('cancelled');
    }});
  assert.equal((await service.install()).status,'failed');
  assert.equal((await service.install()).status,'opened');
  assert.equal(calls,2);
});

for(const [platform,url,size] of [
  ['darwin','https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg',103021],
  ['win32','https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',1324680]
])test(platform+'：校验失败、截断、超长和下载错误均不解压、不启动',async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-invalid-driver-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  let tries=0,runs=0;
  const s=createDriverService({platform,temp,detect:()=>false,exec:()=>{runs++},shell:{openPath:()=>{runs++}},
    request:async(u,opts)=>{
      assert.equal(url,u);assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
      switch(tries++){
        case 0:return new Response(Buffer.alloc(size));
        case 1:return new Response(Buffer.alloc(size-1));
        case 2:return new Response(Buffer.alloc(size+1));
        case 3:return new Response('',{status:502});
        default:throw Error('network failed');
      }
    }});
  for(let i=0;i<5;i++)assert.equal((await s.install()).status,'failed');
  assert.equal(tries,5);assert.equal(runs,0);assert.deepEqual(fs.readdirSync(temp),[]);
});

test('安装包和旧版升级包同时包含输出设置模块，不内置第三方驱动',()=>{
  const pkg=require('../package.json'),read=f=>fs.readFileSync(path.resolve(__dirname,'..',f),'utf8');
  assert.ok(pkg.build.files.includes('audio-driver.js')&&pkg.build.files.includes('app/**/*'));
  const manifest=read('build/windows/patch-0212.cjs');
  for(const f of ['audio-driver.js','app/voice-output.js','app/voice-output-view.js']){
    assert.ok(fs.existsSync(path.resolve(__dirname,'..',f)));
    assert.ok(manifest.includes("'"+f+"'"));
  }
  assert.doesNotMatch(manifest,/\.pkg|VBCABLE_Driver|BlackHole2ch/);
});
