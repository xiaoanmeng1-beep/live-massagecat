'use strict';
const path=require('node:path'),fs=require('node:fs'),{spawn}=require('node:child_process');
function adapterPath(root=__dirname,platform=process.platform,arch=process.arch){
  const file=path.join(root,'app','douyin-im',platform+'-'+arch,'notifier'+(platform==='win32'?'.exe':''));
  return file.replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
}
function runAdapter(request,{binary=adapterPath(),spawnChild=spawn}={}){
  if(!fs.existsSync(binary))return Promise.resolve({ok:false,attempted:false,code:'ADAPTER_MISSING'});
  return new Promise(resolve=>{
    let output='',finished=false,started=false;const done=result=>{if(finished)return;finished=true;clearTimeout(timer);resolve(result);};
    const child=spawnChild(binary,[],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    const timer=setTimeout(()=>{child.kill();done({ok:false,attempted:started&&request.action==='send',code:'ADAPTER_TIMEOUT'});},70000);
    child.once('spawn',()=>{started=true;});child.once('error',()=>done({ok:false,attempted:false,code:'ADAPTER_START_FAILED'}));
    child.stdout.on('data',chunk=>{output+=String(chunk);if(output.length>32768){child.kill();done({ok:false,attempted:request.action==='send',code:'ADAPTER_RESPONSE_INVALID'});}});
    child.stderr.on('data',()=>{}); // Upstream diagnostics may contain signed URLs.
    child.stdin.on('error',()=>{});
    child.once('close',code=>{if(code!==0)return done({ok:false,attempted:started&&request.action==='send',code:'ADAPTER_EXITED'});
      try{const r=JSON.parse(output);done({ok:r.ok===true,attempted:r.attempted===true,code:String(r.code||'UNCONFIRMED'),senderUid:r.senderUid,nickname:r.nickname,handle:r.handle,serverMessageId:r.serverMessageId,historyVerified:r.historyVerified===true});}
      catch{done({ok:false,attempted:request.action==='send',code:'ADAPTER_RESPONSE_INVALID'});}});
    child.stdin.end(JSON.stringify(request));
  });
}
module.exports={runAdapter,adapterPath};
