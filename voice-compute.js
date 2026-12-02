'use strict';
const {execFile}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const validMode=mode=>mode==='cpu'||mode==='cuda';
// Only the main process chooses the backend. Renderer input never becomes a path.
class VoiceCompute{
  constructor(lib,{platform=process.platform,probe=execFile,exists=fs.existsSync}={}){
    Object.assign(this,{lib,platform,probe,exists});this.mode=platform==='win32'?lib.store.computeMode():'cpu';
    this.devices=[];this.reason='';this.actual=null;this.checked=false;
  }
  args(mode=this.mode){if(!validMode(mode))throw Error('未知的语音计算模式');return mode==='cuda'?['--gpu']:[]}
  snapshot(){return {supported:this.platform==='win32',mode:this.mode,available:this.devices.length>0,devices:this.devices,reason:this.reason,actual:this.actual}}
  async inspect(){
    if(this.pending){await this.pending;return this.snapshot()}
    if(this.platform!=='win32')return this.snapshot();
    this.pending=(async()=>{
      this.devices=[];this.reason='';
      const dll=path.join(path.dirname(this.lib.windowsWorker()),'cuda','voice-cuda.dll');
      if(!this.exists(dll)){this.reason='显卡语音引擎文件缺失，请重新安装完整更新包。';return}
      const r=await new Promise(resolve=>this.probe(this.lib.windowsWorker(),['--gpu','--gpu-info'],
        {windowsHide:true,timeout:20000,maxBuffer:32768},(error,stdout)=>resolve({error,stdout})));
      if(r.error){this.reason='显卡引擎启动失败，请检查 NVIDIA 驱动和更新包依赖（代码 '+String(r.error.code??'unknown').slice(0,32)+'）。';return}
      try{
        const data=JSON.parse(r.stdout);
        if(!Array.isArray(data.devices))throw Error('shape');
        this.devices=data.devices.filter(d=>d.name==='CUDA0'&&typeof d.description==='string'&&Number.isFinite(d.totalMB)&&d.totalMB>0)
          .map(d=>({name:d.name,description:d.description.slice(0,160),totalMB:Math.round(d.totalMB),freeMB:Number.isFinite(d.freeMB)?Math.round(d.freeMB):null}));
        if(!this.devices.length)this.reason='未检测到可用的 NVIDIA CUDA 显卡，请检查显卡和驱动。';
      }catch{this.reason='显卡检测返回异常，请重新安装更新包。'}
    })().finally(()=>{this.checked=true;this.pending=null;this.onChange?.(this.snapshot())});
    await this.pending;return this.snapshot();
  }
  async state(){return this.checked?this.snapshot():this.inspect()}
  async set(mode){
    if(this.platform!=='win32')throw Error('此设置用于 Windows 语音引擎');
    if(!validMode(mode))throw Error('请选择 CPU 或 NVIDIA 显卡');
    if(mode==='cuda'){await this.inspect();if(!this.devices.length)throw Error(this.reason)}
    this.lib.store.saveComputeMode(mode);this.mode=mode;
    // Existing jobs keep their captured mode; new jobs use the new mode.
    this.onChange?.(this.snapshot());return this.snapshot();
  }
  observed(info){
    if(!info||!['CPU','CUDA0'].includes(info.device))return;
    this.actual={device:info.device,name:typeof info.name==='string'?info.name.slice(0,160):info.device};
    this.onChange?.(this.snapshot());
  }
}
module.exports={VoiceCompute,validMode};
