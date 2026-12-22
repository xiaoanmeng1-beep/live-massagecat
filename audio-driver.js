'use strict';

// User-initiated, independent vendor installers. No drivers are bundled with
// 2CatPrice. The renderer cannot supply a URL, path, command or package hash.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const run=require('node:util').promisify(require('node:child_process').execFile);

const packages={
  darwin:{
    url:'https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg',
    home:'https://existential.audio/blackhole/',
    file:'BlackHole2ch-0.7.1.pkg',size:103021,
    sha256:'57b540f27a3e29c37e310e01bee0fdfab76733087e47f997ef9dccf851400dcf'
  },
  win32:{
    url:'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
    home:'https://vb-audio.com/Cable/',
    file:'VB-CABLE.zip',size:1324680,
    sha256:'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90'
  }
};
const windowsTool=(...parts)=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32',...parts);
const powershell=windowsTool('WindowsPowerShell','v1.0','powershell.exe');
const psArgs=['-NoLogo','-NoProfile','-NonInteractive','-Command'];
const winCheck=[
  "$ErrorActionPreference = 'Stop'",
  "Expand-Archive -LiteralPath '.\\VB-CABLE.zip' -DestinationPath '.\\driver'",
  "$setup = '.\\driver\\VBCABLE_Setup_x64.exe'",
  "if ((Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash -ne '734c35dfa6d98f48782a451633ceb471166ec70d60482fd89a1123d0ee3c4f41') {exit 10}",
  "$sig = Get-AuthenticodeSignature -LiteralPath $setup",
  "if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike '*CN=BUREL VINCENT Entrepreneur individuel*') {exit 11}"
].join('; ');
const winOpen="$ErrorActionPreference = 'Stop'; Start-Process -FilePath '.\\VBCABLE_Setup_x64.exe' -WorkingDirectory (Get-Location).Path -Verb RunAs";

// A driver can be present before CoreAudio or Windows exposes a usable output.
// Device enumeration in the renderer, not this hint, determines routing.
async function installed(platform,exec=run){
  if(platform==='darwin'){
    for(const n of [2,16,64]){
      const driver='/Library/Audio/Plug-Ins/HAL/BlackHole'+n+'ch.driver/Contents/MacOS/BlackHole';
      if(await fs.access(driver).then(()=>true,()=>false))return true;
    }
  }else if(platform==='win32'){
    try{
      await exec(windowsTool('reg.exe'),['query','HKLM\\SYSTEM\\CurrentControlSet\\Services\\VBAudioVACMME','/v','ImagePath'],
        {windowsHide:true,timeout:3500});
      return true;
    }catch{}
  }
  return false;
}

async function download(pkg,request){
  const response=await request(pkg.url,{credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!response.ok||!response.body)throw Error('Download failed');
  const bytes=Buffer.alloc(pkg.size);
  let length=0;
  for await(const chunk of response.body){
    if(length+chunk.byteLength>bytes.length)throw Error('Unexpected package size');
    bytes.set(chunk,length);
    length+=chunk.byteLength;
  }
  if(length!==pkg.size||createHash('sha256').update(bytes).digest('hex')!==pkg.sha256)throw Error('Unexpected package digest');
  return bytes;
}

// Keep verification separate from opening the installer so it can be exercised
// on a build machine without requesting elevation or installing any software.
async function prepareDriver({platform,request,exec=run,temp=os.tmpdir()}){
  const pkg=packages[platform];
  const bytes=await download(pkg,request);
  const dir=await fs.mkdtemp(path.join(temp,'2cat-audio-'));
  const file=path.join(dir,pkg.file);
  try{
    await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});
    if(platform==='darwin'){
      const {stdout}=await exec('/usr/sbin/pkgutil',['--check-signature',file],{timeout:30000});
      if(!stdout.includes('(Q5C99V536K)'))throw Error('Unexpected BlackHole signer');
    }else{
      await exec(powershell,[...psArgs,winCheck],{cwd:dir,windowsHide:true,timeout:60000});
    }
    return {dir,file};
  }catch(e){
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
    throw e;
  }
}

function createDriverService({platform=process.platform,request,shell,exec=run,detect=installed,prepare=prepareDriver,temp}){
  let task;
  async function install(){
    if(await detect(platform,exec))return {status:'present'};
    let ready;
    try{ready=await prepare({platform,request,exec,temp})}
    catch{return {status:'failed',message:'官方安装包下载或校验失败，请重试。'}}
    try{
      // Do not install silently or restart the computer. The OS owns all
      // admin prompts and the user completes the vendor's UI.
      if(platform==='darwin'){
        if(await shell.openPath(ready.file))throw Error('Installer did not open');
      }else{
        await exec(powershell,[...psArgs,winOpen],{cwd:path.join(ready.dir,'driver'),windowsHide:true,timeout:120000});
      }
      return {status:'opened'};
    }catch{return {status:'failed',message:'安装程序未打开，请检查系统授权后重试。'}}
  }
  return {
    status:async()=>({present:await detect(platform,exec)}),
    install:()=>task??=(install().finally(()=>{task=null})),
    website:()=>shell.openExternal(packages[platform].home)
  };
}

function registerAudioDriver({ipcMain,getWindow,net,shell,platform=process.platform}){
  if(!Object.hasOwn(packages,platform))return;
  const url=pathToFileURL(path.join(__dirname,'app','index.html')).href;
  const service=createDriverService({platform,request:(...args)=>net.fetch(...args),shell});
  for(const [action,fn] of Object.entries(service)){
    ipcMain.handle('audio-driver:'+action,event=>{
      const wc=getWindow()?.webContents;
      if(!wc||wc.isDestroyed()||event.sender!==wc||event.senderFrame!==wc.mainFrame||event.senderFrame?.url!==url)
        throw Error('声卡操作仅限本机主窗口');
      return fn();
    });
  }
}
module.exports={registerAudioDriver,createDriverService,prepareDriver};
