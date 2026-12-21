'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const readline=require('node:readline');

// This is the same small pitch/timing model used on the Mac. Keep one
// process for both GPU lanes. No audio files, second TTS pass or per-viewer
// process. A cancelled attempt must never finish a different request.
class WindowsProsody{
  constructor(directory,spawnChild=spawn){
    this.directory=directory;this.spawnChild=spawnChild;
    this.pending=new Map();this.child=null;this.closed=false;
  }
  start(){
    if(this.closed)throw Object.assign(Error('已取消'),{cancelled:true});
    if(this.child)return this.child;
    const c=this.spawnChild(path.join(this.directory,'python.exe'),
      ['-I','-B','-u',path.join(this.directory,'prosody-worker.py')],
      {cwd:this.directory,windowsHide:true,stdio:['pipe','pipe','ignore']});
    this.child=c;
    const failed=()=>{
      if(this.child!==c)return;
      this.child=null;
      for(const job of this.pending.values())job.reject(Error('男声语调组件未正常运行，请检查安装文件'));
      this.pending.clear();
      if(c.exitCode==null&&!c.killed)c.kill();
    };
    c.on('error',failed);c.on('close',failed);c.stdin.on('error',failed);c.stdout.on('error',failed);
    readline.createInterface({input:c.stdout}).on('line',line=>{
      if(this.child!==c)return;
      let m;
      try{m=JSON.parse(line)}catch{return failed()}
      if(typeof m?.id!=='string')return failed();
      const job=this.pending.get(m.id);
      if(!job)return;
      this.pending.delete(m.id);
      if(m.error)return job.reject(Error(m.error));
      const wav=typeof m.wav==='string'?Buffer.from(m.wav,'base64'):null;
      if(!wav||wav.length<=44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')
        return job.reject(Error('音频异常：男声语调处理结果无效'));
      job.resolve(wav);
    });
    return c;
  }
  shape(id,text,bytes){
    if(this.pending.has(id))throw Error('重复的男声语调任务');
    const c=this.start(),line=JSON.stringify({id,text,wav:Buffer.from(bytes).toString('base64')})+'\n';
    return new Promise((resolve,reject)=>{
      this.pending.set(id,{resolve,reject});
      try{c.stdin.write(line)}catch(e){this.pending.delete(id);reject(e)}
    });
  }
  cancel(id){
    const job=this.pending.get(id);if(!job)return;
    this.pending.delete(id);
    job.reject(Object.assign(Error('已取消'),{cancelled:true}));
  }
  close(){
    this.closed=true;
    for(const id of this.pending.keys())this.cancel(id);
    const c=this.child;this.child=null;
    if(c){c.stdin.end();c.kill()}
  }
}
module.exports={WindowsProsody};
