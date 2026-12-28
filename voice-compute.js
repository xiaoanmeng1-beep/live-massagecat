'use strict';
const {execFile}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const isCudaMode=mode=>mode==='cuda'||mode==='cuda-compat'||mode==='cuda-legacy';
const validMode=mode=>mode==='cpu'||isCudaMode(mode);
// The Windows app always requests CUDA. The native worker decides whether
// CUDA0 supports FA. Old voice.computeMode preferences stay untouched.
class VoiceCompute{
  constructor(lib,{platform=process.platform,probe=execFile,exists=fs.existsSync}={}){
    Object.assign(this,{lib,platform,probe,exists});
    this.devices=[];this.reason='';this.actual=null;this.checked=false;
    this.engine=platform==='win32'&&lib.store?.windowsGpuEngine?.()==='legacy'?'legacy':'optimized';
    this.switching=false;
  }
  get mode(){return this.platform==='win32'?(this.engine==='legacy'?'cuda-legacy':'cuda'):'cpu'}
  args(mode=this.mode){
    if(!validMode(mode))throw Error('未知的语音计算模式');
    if(mode==='cuda-legacy')return ['--gpu','--gpu-legacy'];
    if(mode==='cuda-compat')return ['--gpu','--gpu-compat'];
    return mode==='cuda'?['--gpu']:[];
  }
  snapshot(){return {supported:this.platform==='win32',mode:this.mode,engine:this.engine,available:this.devices.length>0,devices:this.devices,reason:this.reason,actual:this.actual}}
  idle(){
    const lib=this.lib;
    if(lib.isLive?.())throw Error('直播中，断开后再切换引擎');
    if(lib.busy||lib.splitJobs?.size||lib.transient?.size||lib.pool.active||lib.pool.queue.length||lib.warming||
       lib.pool.closed||lib.replyEditor?.session?.active)throw Error('请等当前语音生成结束再切换');
  }
  async selectEngine(engine){
    if(this.platform!=='win32'||!['optimized','legacy'].includes(engine))throw Error('未知的显卡引擎');
    if(this.switching)throw Error('正在切换引擎');
    if(this.engine===engine)return this.snapshot();
    this.switching=true;
    try{
      if(this.pending)await this.pending;
      this.idle();
      // Probe just the target DLL. No model or second synthesis process.
      const result=await this.probeMode(engine==='legacy'?'cuda-legacy':'cuda');
      if(result.reason)throw Error(result.reason);
      this.idle(); // live start, queued work or cancellation during probe
      this.lib.pool.resetWindowsWorker();
      this.lib.store.saveWindowsGpuEngine(engine);
      Object.assign(this,result,{engine,actual:null,checked:true});
      this.onChange?.(this.snapshot());
      return this.snapshot();
    }finally{this.switching=false}
  }
  async inspect(){
    if(this.pending){await this.pending;return this.snapshot()}
    if(this.platform!=='win32')return this.snapshot();
    this.pending=this.probeMode(this.mode).then(data=>Object.assign(this,data))
      .finally(()=>{this.checked=true;this.pending=null;this.onChange?.(this.snapshot())});
    await this.pending;return this.snapshot();
  }
  async probeMode(mode){
      const dir=path.join(path.dirname(this.lib.windowsWorker()),'cuda');
      const files=mode==='cuda-legacy'?['voice-cuda-legacy.dll','cudart64_12.dll']:['voice-cuda.dll'];
      const failed=reason=>({devices:[],reason});
      if(!files.every(name=>this.exists(path.join(dir,name))))return failed('显卡语音引擎文件缺失，请重新安装完整更新包。');
      const r=await new Promise(resolve=>this.probe(this.lib.windowsWorker(),[...this.args(mode),'--gpu-info'],
        {windowsHide:true,timeout:20000,maxBuffer:32768},(error,stdout)=>resolve({error,stdout})));
      if(r.error)return failed('显卡引擎启动失败，请检查 NVIDIA 驱动和更新包依赖（代码 '+String(r.error.code??'unknown').slice(0,32)+'）。');
      try{
        const data=JSON.parse(r.stdout);
        if(!Array.isArray(data.devices))throw Error('shape');
        const devices=data.devices.filter(d=>d.name==='CUDA0'&&typeof d.description==='string'&&Number.isFinite(d.totalMB)&&d.totalMB>0)
          .map(d=>({name:d.name,description:d.description.slice(0,160),totalMB:Math.round(d.totalMB),freeMB:Number.isFinite(d.freeMB)?Math.round(d.freeMB):null,
            autoFlashAttention:typeof d.flashAttention==='boolean'?d.flashAttention:null}));
        return {devices,reason:devices.length?'':'未检测到可用的 NVIDIA CUDA 显卡，请检查显卡和驱动。'};
      }catch{return failed('显卡检测返回异常，请重新安装更新包。')}
  }
  async state(){return this.checked?this.snapshot():this.inspect()}
  observed(info){
    if(!info||!['CPU','CUDA0'].includes(info.device))return;
    this.actual={device:info.device,name:typeof info.name==='string'?info.name.slice(0,160):info.device};
    if(info.device==='CUDA0'&&typeof info.flashAttention==='boolean')this.actual.flashAttention=info.flashAttention;
    this.onChange?.(this.snapshot());
  }
}
module.exports={VoiceCompute,validMode,isCudaMode};
