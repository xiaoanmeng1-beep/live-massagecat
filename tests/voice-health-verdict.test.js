'use strict';
const test=require('node:test'),a=require('node:assert/strict'),{verdict}=require('../voice-health-verdict');
const hw={logicalCores:4,totalMB:16384};
function job({cores=1.8,free=4000,commit=8000,limit=20000,system=.5,phase='decode-compute',count=41}={}){
 const samples=Array.from({length:count},(_,i)=>({at:10000+i*2000,pid:7,segment:1,phase,threads:2,cpuMs:i*2000*cores,
 systemTotalMs:i*8000,systemBusyMs:i*8000*system,freeMB:free,commitUsedMB:commit,commitLimitMB:limit}));
 return {kind:'selftest',created:10000,ended:10000+(count-1)*2000,phase,status:'complete',samples};
}
test('CPU慢、内存容量充足：分开结论和处理措施，不判硬件损坏',()=>{
 const d=verdict(job(),hw);a.equal(d.cpu.state,'problem');a.equal(d.memory.state,'not-observed');a.match(d.summary,/CPU 侧问题/);
 a.match(d.cpu.actions.join(' '),/同一句/);a.match(d.cpu.evidence.join(' '),/不等于 CPU 损坏/);
});
test('仅内存容量紧张；CPU低占用不误判算力不足',()=>{
 const d=verdict(job({cores:.15,free:300,commit:19600}),hw);
 a.equal(d.memory.state,'problem');a.equal(d.cpu.state,'not-observed');a.match(d.memory.title,/余量不足/);
});
test('CPU和内存同时有证据，两项都标出且给分别的建议',()=>{
 const d=verdict(job({free:300,commit:19600}),hw);
 a.equal(d.cpu.state,'problem');a.equal(d.memory.state,'problem');a.match(d.summary,/均出现问题/);
 a.ok(d.cpu.actions.length);a.ok(d.memory.actions.length);
});
test('物理内存可用仍可达到提交上限；不把分页文件提交量当物理用量',()=>{
 const d=verdict(job({cores:.1,free:7000,commit:15800,limit:16000}),hw);
 a.equal(d.memory.state,'problem');a.match(d.memory.evidence.join(' '),/提交量/);a.doesNotMatch(d.memory.evidence.join(' '),/物理内存连续/);
});
test('实测内存分配错误或提交上限退出码不需要等满采样窗口',()=>{
 for(const j of [{status:'memory-error'},{exitCode:0xc0000017},{exitCode:-1073741523}])
  a.equal(verdict({...j,samples:[]},hw).memory.state,'problem');
});
test('采样缺失、排队、短时高CPU不强行二选一；缺少提交指标不报内存健康',()=>{
 a.equal(verdict(null,hw).cpu.state,'unknown');
 a.equal(verdict(job({phase:'queued'}),hw).cpu.state,'unknown');
 a.notEqual(verdict(job({count:6}),hw).cpu.state,'problem');
 const j=job();j.samples.forEach(s=>delete s.commitUsedMB);a.equal(verdict(j,hw).memory.state,'unknown');
});
test('多进程/重启后的累计CPU计数不混用；断开采样不推导连续压力',()=>{
 const j=job();j.samples.slice(1).forEach((s,i)=>{s.pid=8;s.segment=2;s.cpuMs=i*20});
 a.notEqual(verdict(j,hw).cpu.state,'problem');
 const gap=job({free:300});gap.samples.forEach((s,i)=>s.at=10000+i*30000);
 a.notEqual(verdict(gap,hw).memory.state,'problem');
});
test('整机繁忙但引擎未饱和，仅标疑似竞争；一次低内存不报持续不足',()=>{
 const d=verdict(job({cores:.3,system:.98}),hw);a.equal(d.cpu.state,'suspected');
 const j=job();j.samples[5].freeMB=5;
 a.notEqual(verdict(j,hw).memory.state,'problem');
});
test('大量缺页、I/O本身不等于内存不足或硬分页',()=>{
 const j=job({cores:.1});j.samples.forEach((s,i)=>{s.pageFaults=i*100000;s.ioReadBytes=i*1000000000});
 a.equal(verdict(j,hw).memory.state,'not-observed');
});
test('CPU指令异常明确指出兼容问题，而非推荐盲目升级CPU',()=>{
 const d=verdict({exitCode:0xc000001d,samples:[]},hw);a.match(d.cpu.title,/兼容/);a.match(d.cpu.actions.join(' '),/兼容引擎/);
});
test('长文本高CPU但生成速度快于音频时长，不误判性能问题',()=>{
 const j=job();j.kind='preview';j.textChars=250;j.outputSeconds=140;
 a.notEqual(verdict(j,hw).cpu.state,'problem');
 j.outputSeconds=2;a.equal(verdict(j,hw).cpu.state,'problem');
 delete j.outputSeconds;a.notEqual(verdict(j,hw).cpu.state,'problem');
});
