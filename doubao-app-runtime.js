'use strict';
// OS lifecycle only. Questions and credentials never enter process arguments.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const execute=promisify(execFile),PORT=9225;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function debugArgs(){return ['--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${PORT}`];}
function windowsCandidates(env){return [env.LOCALAPPDATA,env.ProgramFiles,env['ProgramFiles(x86)']].filter(Boolean).flatMap(p=>[
  path.win32.join(p,'Doubao','Application','Doubao.exe'),path.win32.join(p,'Doubao','Doubao.exe'),path.win32.join(p,'Programs','Doubao','Doubao.exe')]);}
class DoubaoAppRuntime{
  constructor({platform=process.platform,home=os.homedir(),env=process.env,run=execute,exists=fs.existsSync,spawnApp=spawn,wait=sleep,checkPid=pid=>process.kill(pid,0)}={}){
    Object.assign(this,{platform,home,env,run,exists,spawnApp,wait,checkPid});this.managedPath='';this.listenerPids=[];
    this.probeId=0;this.switching=null;
  }
  async command(file,args){return (await this.run(file,args,{timeout:10000,maxBuffer:1024*1024,windowsHide:true})).stdout.trim();}
  async powershell(script){
    return this.command('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from('$ErrorActionPreference="Stop"; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); '+script,'utf16le').toString('base64')]);
  }
  async processes(){
    if(this.platform==='darwin'){
      const rows=await this.command('/bin/ps',['-axo','pid=,comm=']);
      return rows.split('\n').flatMap(line=>{const m=line.trim().match(/^(\d+)\s+(.+)$/);return m&&/\/Doubao(?: Browser)?$/.test(m[2])?[{pid:Number(m[1]),exe:m[2]}]:[];});
    }
    if(this.platform==='win32'){
      const json=await this.powershell("@(Get-CimInstance Win32_Process -Filter \"Name='Doubao.exe' OR Name='Doubao Browser.exe'\" | Select-Object @{n='pid';e={$_.ProcessId}},@{n='ppid';e={$_.ParentProcessId}},@{n='exe';e={$_.ExecutablePath}}) | ConvertTo-Json -Compress");
      return json?[].concat(JSON.parse(json)).filter(p=>p.exe):[];
    }
    throw Error('UNSUPPORTED_PLATFORM');
  }
  async validate(appPath){
    if(typeof appPath!=='string'||!this.exists(appPath))return false;
    if(this.platform==='darwin'){
      if(!appPath.endsWith('.app')||!this.exists(path.join(appPath,'Contents/MacOS/Doubao')))return false;
      try{return await this.command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(appPath,'Contents/Info.plist')])==='com.bot.pc.doubao';}catch{return false;}
    }
    return this.platform==='win32'&&path.win32.isAbsolute(appPath)&&/^doubao\.exe$/i.test(path.win32.basename(appPath));
  }
  async discover(preferred=''){
    if(preferred&&await this.validate(preferred))return preferred;
    const running=await this.processes();let candidates=[];
    if(this.platform==='darwin')candidates=[...running.map(p=>p.exe.match(/^(.*\.app)\/Contents\/MacOS\/Doubao$/)?.[1]).filter(Boolean),'/Applications/Doubao.app',path.join(this.home,'Applications/Doubao.app')];
    else{
      candidates=running.filter(p=>/^doubao\.exe$/i.test(path.win32.basename(p.exe))).map(p=>p.exe);
      // Installer registration covers non-default drive locations.
      try{
        const registered=await this.powershell("$paths=@(); foreach($key in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Doubao.exe','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Doubao.exe')) { if(Test-Path $key){$paths+= (Get-Item $key).GetValue('')} }; $paths | ConvertTo-Json -Compress");
        if(registered)candidates.push(...[].concat(JSON.parse(registered)));
      }catch{}
      candidates.push(...windowsCandidates(this.env));
    }
    for(const p of [...new Set(candidates)])if(await this.validate(p))return p;
    return '';
  }
  belongs(exe,appPath){
    if(this.platform==='darwin')return exe===path.join(appPath,'Contents/MacOS/Doubao')||exe===path.join(appPath,'Contents/Helpers/Doubao Browser.app/Contents/MacOS/Doubao Browser');
    const base=path.win32.dirname(appPath).toLowerCase()+'\\';
    return exe.toLowerCase().startsWith(base)&&/^doubao(?: browser)?\.exe$/i.test(path.win32.basename(exe));
  }
  async listeners(){
    if(this.platform==='darwin'){
      let output;try{output=await this.command('/usr/sbin/lsof',['-nP',`-iTCP:${PORT}`,'-sTCP:LISTEN','-Fpfn']);}catch(e){if(e.code===1)return [];throw e;}
      let pid;const rows=[];
      for(const line of output.split('\n')){if(line[0]==='p')pid=Number(line.slice(1));if(line[0]==='n')rows.push({pid,address:line.slice(1).replace(/:\d+$/,'')});}
      return rows;
    }
    const result=await this.powershell(`@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {$_.LocalPort -eq ${PORT}} | Select-Object @{n='pid';e={$_.OwningProcess}},@{n='address';e={$_.LocalAddress}}) | ConvertTo-Json -Compress`);
    return result?[].concat(JSON.parse(result)):[];
  }
  async portState(appPath){
    // A Windows status probe takes multiple PowerShell calls. Don't briefly
    // publish an empty PID list to an otherwise healthy in-flight question.
    const probe=++this.probeId;
    try{
      const listeners=await this.listeners();if(!listeners.length){if(probe===this.probeId)this.listenerPids=[];return 'closed';}
      if(listeners.some(p=>p.address!=='127.0.0.1'))throw Error('DEBUG_PORT_NOT_LOOPBACK');
      const processes=await this.processes();
      if(!appPath||listeners.some(l=>!processes.some(p=>p.pid===l.pid&&this.belongs(p.exe,appPath))))throw Error('DEBUG_PORT_IN_USE');
      if(probe===this.probeId)this.listenerPids=listeners.map(p=>p.pid);
      return 'ready';
    }catch(error){if(probe===this.probeId)this.listenerPids=[];throw error;}
  }
  assertChannel(){
    // Only a verified, still-live listener may be reused. Avoid spawning
    // PowerShell/CIM or lsof on every question; the adapter also validates the
    // Doubao target and authenticated renderer on every CDP connection.
    if(!this.listenerPids.length)throw Error('CHANNEL_CLOSED');
    try{for(const pid of this.listenerPids)this.checkPid(pid);}catch{this.listenerPids=[];throw Error('CHANNEL_CLOSED');}
  }
  async stop(appPath,signal){
    const all=(await this.processes()).filter(p=>this.belongs(p.exe,appPath));
    signal?.throwIfAborted();
    if(!all.length)return false;
    const root=all.filter(p=>this.platform==='darwin'?p.exe===path.join(appPath,'Contents/MacOS/Doubao'):!all.some(other=>other.pid===p.ppid));
    for(const p of root){
      try{
        if(this.platform==='darwin')await this.command('/bin/kill',['-TERM',String(p.pid)]);
        else await this.command('taskkill.exe',['/PID',String(p.pid),'/T']);
      }catch(error){
        // taskkill can return non-zero for a child which already exited.
        // Verify the actual processes below; never force-kill the user's app.
        if(this.platform!=='win32'&&error.code!=='ESRCH')throw error;
      }
    }
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
      if(!(await this.processes()).some(p=>this.belongs(p.exe,appPath)))return true;
      await this.wait(250);
    }
    throw Error('APP_EXIT_TIMEOUT');
  }
  async launch(appPath,debug){
    const args=debug?debugArgs():[];
    if(this.platform==='darwin')await this.command('/usr/bin/open',['-a',appPath,...(args.length?['--args',...args]:[])]);
    else await new Promise((resolve,reject)=>{
      const child=this.spawnApp(appPath,args,{detached:true,stdio:'ignore',windowsHide:false,shell:false});
      child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
    });
  }
  async startManaged(appPath,signal){
    const wasRunning=await this.stop(appPath,signal);
    if(signal?.aborted){
      if(wasRunning)await this.launch(appPath,false);
      this.managedPath='';
      signal.throwIfAborted();
    }
    this.managedPath=appPath; // Keep ownership even if startup times out: cleanup can still restore it.
    await this.launch(appPath,true);
  }
  async connect(appPath,{confirmed=false}={},signal){
    if(!confirmed)throw Error('CONFIRM_LOCAL_CHANNEL_REQUIRED');
    if(!await this.validate(appPath))throw Error('APP_NOT_FOUND');
    signal?.throwIfAborted();
    const ready=await this.portState(appPath)==='ready';
    signal?.throwIfAborted();
    if(ready)return {managed:Boolean(this.managedPath),restarted:false};
    this.switching=this.startManaged(appPath,signal);
    try{await this.switching;}finally{this.switching=null;}
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){
      signal?.throwIfAborted();
      if(await this.portState(appPath)==='ready')return {managed:true,restarted:true};
      await this.wait(250);
    }
    throw Error('APP_START_TIMEOUT');
  }
  async disconnect(){
    // Only a stop/launch already in progress needs to finish. A late port
    // probe, login check or send can safely be discarded without waiting.
    if(this.switching)await this.switching.catch(()=>{});
    const appPath=this.managedPath;
    this.probeId++;this.listenerPids=[];
    if(!appPath)return {closed:true,appKeptRunning:true};
    await this.stop(appPath);
    if(await this.portState(appPath)!=='closed')throw Error('DEBUG_PORT_STILL_OPEN');
    await this.launch(appPath,false);this.managedPath='';
    return {closed:true,restoredNormalApp:true};
  }
}
module.exports={DoubaoAppRuntime,windowsCandidates,debugArgs};
