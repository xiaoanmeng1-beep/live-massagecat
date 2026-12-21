'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const readline=require('node:readline');

class DoubaoClient {
  constructor({profile,electronPath,spawnChild=spawn,onLog=()=>{}}={}) {
    this.profile=path.resolve(profile||path.join(__dirname,'data','.doubao-profile'));
    this.electronPath=electronPath;this.spawnChild=spawnChild;this.onLog=onLog;
    this.child=null;this.starting=null;this.pending=new Map();this.sequence=0;
  }
  async start() {
    if(this.starting)return this.starting;
    this.starting=new Promise((resolve,reject)=>{
      let electron=this.electronPath;
      if(!electron){const found=require('electron');electron=typeof found==='string'?found:process.execPath;}
      const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
      const child=this.spawnChild(electron,[__dirname,'--doubao-bridge-worker','--doubao-profile='+this.profile],
        {env,stdio:['pipe','pipe','pipe'],windowsHide:true});
      this.child=child;
      const startupTimer=setTimeout(()=>{reject(Error('BRIDGE_START_TIMEOUT'));child.kill();},30000);
      const fail=error=>{
        clearTimeout(startupTimer);reject(error);
        for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(error);}
        this.pending.clear();if(this.child===child){this.child=null;this.starting=null;}
      };
      child.once('error',fail);child.once('exit',(code,signal)=>fail(Error(`BRIDGE_EXIT:${code??signal}`)));
      child.stderr.on('data',data=>this.onLog(data.toString().slice(0,4000)));
      readline.createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
        let message;try{message=JSON.parse(line);}catch{return;}
        if(message.event==='ready'){clearTimeout(startupTimer);resolve(message);return;}
        if(message.event==='fatal'){fail(Error(message.message));return;}
        const item=this.pending.get(message.id);if(!item)return;
        this.pending.delete(message.id);clearTimeout(item.timer);
        if(message.error)item.reject(Error(message.error.message));else item.resolve(message.result);
      });
    });
    return this.starting;
  }
  async call(action,input) {
    await this.start();const id=++this.sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('BRIDGE_REQUEST_TIMEOUT'));this.child?.kill();},(input?.timeoutMs||45000)+60000);
      this.pending.set(id,{resolve,reject,timer});
      this.child.stdin.write(JSON.stringify({id,action,input})+'\n',error=>{
        if(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
      });
    });
  }
  ask(input){return this.call('ask',input);}
  status(){return this.call('status');}
  open(){return this.call('open');}
  async close(){if(!this.child)return;try{await this.call('close');}finally{this.child?.stdin.end();}}
  destroy(){this.child?.kill();}
}
module.exports={DoubaoClient};
