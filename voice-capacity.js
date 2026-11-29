'use strict';
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const run=promisify(execFile),GiB=2**30,MiB=2**20;
// Applied only after the operator allows a second worker. Use current headroom
// and swap activity instead of permanently disabling the selector on 16 GiB Macs.
function classify({available,level,swapRate}){
  if(![1,2,4].includes(level)||!Number.isFinite(available)||!Number.isFinite(swapRate))return {open:false,keep:false,reason:'等待有效内存采样'};
  if(level!==1||swapRate>=32*MiB||available<1*GiB)return {open:false,keep:false,reason:'系统内存压力或换页过高'};
  return {keep:true,open:available>=7*GiB,reason:available>=7*GiB?'资源就绪':'可用内存余量不足 7 GiB'};
}
function vmCounters(out){
  const page=Number(/page size of (\d+) bytes/.exec(out)?.[1]);
  const n=name=>Number(new RegExp('^'+name+':\\s*(\\d+)','m').exec(out)?.[1]);
  return {swap:page*(n('Swapins')+n('Swapouts')),available:page*(n('Pages free')+n('Pages inactive'))};
}
const unknown={open:false,keep:false,reason:'暂无有效系统采样'};
class VoiceCapacity{
  constructor(){this.state=unknown;this.at=0}
  read(){return this.unsupported||Date.now()-this.at<=15000?this.state:unknown}
  start(change){
    this.close();
    if(process.platform!=='darwin'){this.unsupported=true;this.state={open:false,keep:false,reason:'当前系统未适配本地双路引擎'};return}
    const session=this.session={};let pending=false,prev=null;
    const sample=async()=>{
      if(pending||this.session!==session)return;pending=true;
      try{
        const [p,vm]=await Promise.all([run('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],{timeout:1800}),run('/usr/bin/vm_stat',[],{timeout:1800})]);
        if(this.session!==session)return;
        const {swap,available}=vmCounters(vm.stdout),now=Date.now(),delta=prev&&now-prev.at;
        const rate=delta>0&&swap>=prev.swap?(swap-prev.swap)*1000/delta:NaN;
        prev={at:now,swap};this.state=classify({available,level:Number(p.stdout.trim()),swapRate:rate});this.at=now;
      }catch{if(this.session===session){this.state=unknown;this.at=0;prev=null}}
      finally{pending=false;if(this.session===session)change()}
    };
    sample();this.timer=setInterval(sample,4000);this.timer.unref();
  }
  close(){clearInterval(this.timer);this.session=null;this.at=0;this.state=unknown;this.unsupported=false}
}
module.exports={VoiceCapacity,vmCounters,classify};
