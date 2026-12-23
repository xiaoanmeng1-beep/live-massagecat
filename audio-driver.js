'use strict';

// One-click physical output setup. This module never downloads or installs a
// third-party driver. The preferred route is "physical output + companion
// speaker capture": the app plays to a real speaker/interface, and the
// streaming companion (抖音直播伴侣) captures that same speaker through the
// OS loopback, so every device in the path is real hardware. An analog loop
// (Plan B: USB interface out -> real mic/line input) needs no software at all.
//
// Older 2CatPrice builds installed a virtual cable (VB-CABLE on Windows,
// BlackHole on macOS). When the user explicitly clicks the one-click setup,
// those leftovers are removed through the OS's own administrator prompt so
// they stop appearing in the companion's device lists. Nothing else is
// installed, and no URL, path or command ever crosses IPC from the renderer.

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const windowsTool=(...parts)=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32',...parts);
const windowsPowerShell=windowsTool('WindowsPowerShell','v1.0','powershell.exe');
const CABLE_SERVICE='VBAudioVACMME';

// --- detection -------------------------------------------------------------

async function windowsCable(exec=run){
  try{
    await exec(windowsTool('reg.exe'),['query','HKLM\\SYSTEM\\CurrentControlSet\\Services\\'+CABLE_SERVICE,'/v','ImagePath'],
      {windowsHide:true,timeout:3500});
    return true;
  }catch{return false}
}

async function macBlackHoles(){
  const found=[];
  for(const n of [2,16,64,256]){
    const driver='/Library/Audio/Plug-Ins/HAL/BlackHole'+n+'ch.driver';
    if(await fs.access(driver).then(()=>true,()=>false))found.push('BlackHole '+n+'ch');
  }
  return found;
}

// Returns the virtual audio devices this app used to install. Voicemeeter
// (VBAudioVAIO) and other vendors' mixers are deliberately not touched.
async function virtualDrivers(platform=process.platform,exec=run){
  if(platform==='win32')return await windowsCable(exec)?['VB-CABLE']:[];
  if(platform==='darwin')return macBlackHoles();
  return [];
}

// --- removal (only after an explicit renderer click) -----------------------

// Fixed PowerShell body: no renderer input is interpolated. Only VB-CABLE
// packages and files are removed; Voicemeeter keeps its own driver.
const windowsScript=[
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$ProgressPreference = 'SilentlyContinue'",
  "& \"$env:SystemRoot\\System32\\sc.exe\" stop "+CABLE_SERVICE+" | Out-Null",
  "& \"$env:SystemRoot\\System32\\sc.exe\" delete "+CABLE_SERVICE+" | Out-Null",
  "$pn = Join-Path $env:SystemRoot 'System32\\pnputil.exe'",
  "$text = (& $pn /enum-drivers) -join \"`n\"",
  "foreach ($block in ($text -split \"`r?`n`r?`n\")) {",
  "  if ($block -match '(?i)VB[-_ ]?CABLE|VBCABLE|vbmmecable|"+CABLE_SERVICE+"|Virtual Cable') {",
  "    if ($block -match '(?i)oem\\d+\\.inf') { & $pn /delete-driver $Matches[0] /uninstall /force | Out-Null }",
  "  }",
  "}",
  "foreach ($f in @(",
  "  \"$env:SystemRoot\\System32\\drivers\\VBAudioVACMME.sys\",",
  "  \"$env:SystemRoot\\System32\\VBCABLE_ControlPanel.exe\",",
  "  \"$env:SystemRoot\\SysWOW64\\VBCABLE_ControlPanel.exe\"",
  ")) { Remove-Item -LiteralPath $f -Force }",
  "if (Test-Path \"$env:ProgramFiles\\VB\\CABLE\") { Remove-Item -LiteralPath \"$env:ProgramFiles\\VB\\CABLE\" -Recurse -Force }",
  "& $pn /scan-devices | Out-Null"
].join('\r\n');

function quotePs(value){return "'"+String(value).replaceAll("'","''")+"'"}

async function removeWindows(exec=run,temp=os.tmpdir()){
  const dir=await fs.mkdtemp(path.join(temp,'2cat-audio-'));
  const script=path.join(dir,'remove-cable.ps1');
  try{
    await fs.writeFile(script,'\ufeff'+windowsScript,{mode:0o600});
    // The launcher is fixed. Start-Process -Verb RunAs lets Windows show the
    // UAC prompt; a user cancel rejects and is reported as 'cancelled'.
    const launcher="$ErrorActionPreference = 'Stop'; "+
      "$p = Start-Process -FilePath "+quotePs(windowsPowerShell)+" "+
      "-ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',"+quotePs(script)+") "+
      "-Verb RunAs -Wait -PassThru; exit $p.ExitCode";
    await exec(windowsPowerShell,['-NoLogo','-NoProfile','-NonInteractive','-Command',launcher],
      {windowsHide:true,timeout:120000});
  }finally{
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
  return {restartRequired:true};
}

async function removeMac(exec=run){
  const command='rm -rf /Library/Audio/Plug-Ins/HAL/BlackHole2ch.driver '+
    '/Library/Audio/Plug-Ins/HAL/BlackHole16ch.driver '+
    '/Library/Audio/Plug-Ins/HAL/BlackHole64ch.driver '+
    '/Library/Audio/Plug-Ins/HAL/BlackHole256ch.driver; killall -9 coreaudiod';
  await exec('/usr/bin/osascript',['-e','do shell script "'+command+'" with administrator privileges'],{timeout:120000});
  return {restartRequired:false};
}

async function removeVirtualDrivers(platform,names,{exec=run,temp=os.tmpdir()}={}){
  if(platform==='darwin')return removeMac(exec);
  if(platform==='win32')return removeWindows(exec,temp);
  return {restartRequired:false};
}

// --- service ---------------------------------------------------------------

function cancelled(error){
  return /cancel|取消/i.test(String(error?.message||error));
}

function createSetupService({platform=process.platform,exec=run,temp=os.tmpdir(),detect,remove}={}){
  const list=detect||(()=>virtualDrivers(platform,exec));
  const clean=remove||((names)=>removeVirtualDrivers(platform,names,{exec,temp}));
  let task;
  async function status(){
    let virtual=[];
    try{virtual=await list()}catch{}
    return {platform,virtual,present:virtual.length>0};
  }
  function setup(){
    return task??=(async()=>{
      let names=[];
      try{names=await list()}catch{return {status:'failed',message:'读取虚拟声卡状态失败，请刷新后重试。'}}
      if(!names.length)return {status:'clean',removed:[]};
      try{await clean(names)}
      catch(error){
        return cancelled(error)
          ?{status:'cancelled',message:'已取消管理员授权，虚拟声卡保持原样。'}
          :{status:'failed',message:'卸载虚拟声卡失败，请检查系统权限后重试。'};
      }
      let remaining=[];
      try{remaining=await list()}catch{}
      if(remaining.length)
        return {status:'failed',removed:names,remaining,message:'虚拟声卡还没有完全移除，请重启电脑后再试一次。'};
      return {status:'done',removed:names,restartRequired:platform==='win32'};
    })().finally(()=>{task=null});
  }
  return {status,setup};
}

function registerAudioDriver({ipcMain,getWindow,platform=process.platform}){
  if(!['darwin','win32'].includes(platform))return;
  const url=require('node:url').pathToFileURL(path.join(__dirname,'app','index.html')).href;
  const service=createSetupService({platform});
  for(const [action,fn] of Object.entries({status:service.status,setup:service.setup})){
    ipcMain.handle('audio-driver:'+action,event=>{
      const wc=getWindow()?.webContents;
      if(!wc||wc.isDestroyed()||event.sender!==wc||event.senderFrame!==wc.mainFrame||event.senderFrame?.url!==url)
        throw Error('声卡操作仅限本机主窗口');
      return fn();
    });
  }
}

module.exports={registerAudioDriver,createSetupService,virtualDrivers,removeVirtualDrivers,windowsScript};
