'use strict';
const test=require('node:test'),a=require('node:assert/strict'),{inspectWav}=require('../voice-health-audio');
function wav({float=false,silent=false}={}){
 const bps=float?4:2,size=24000*bps,b=Buffer.alloc(44+size);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(float?3:1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(24000*bps,28);b.writeUInt16LE(bps,32);b.writeUInt16LE(bps*8,34);b.write('data',36);b.writeUInt32LE(size,40);
 if(!silent)for(let i=44;i<b.length;i+=bps){const x=Math.sin(i/40)*.25;if(float)b.writeFloatLE(x,i);else b.writeInt16LE(Math.round(x*32767),i)}return b;
}
test('诊断要求完整且非静音的PCM16或float32，不只检查RIFF文件头',()=>{
 for(const float of [false,true]){const d=inspectWav(wav({float}));a.equal(d.valid,true);a.equal(d.seconds,1);a.ok(d.peak>.2);a.ok(d.rms>0)}
 const b=Buffer.alloc(46);b.write('RIFF');b.write('WAVE',8);a.equal(inspectWav(b).valid,false);a.equal(inspectWav(null).valid,false);
});
test('静音、被截断、长度谎报、空音频和非有限值都不通过',()=>{
 a.equal(inspectWav(wav({silent:true})).reason,'silent');
 const valid=wav();a.equal(inspectWav(valid.subarray(0,100)).valid,false);
 const truncated=Buffer.from(valid);truncated.writeUInt32LE(2**31,40);a.equal(inspectWav(truncated).valid,false);
 const bad=wav({float:true});bad.writeFloatLE(NaN,44);a.equal(inspectWav(bad).reason,'invalid-samples');
 const empty=valid.subarray(0,44);empty.writeUInt32LE(36,4);empty.writeUInt32LE(0,40);a.equal(inspectWav(empty).valid,false);
});
test('格式、采样率、帧对齐和字节速率不匹配不冒充有效声音',()=>{
 for(const [offset,value,bytes] of [[20,9,2],[24,0,4],[28,2,4],[32,5,2],[34,12,2]]){
  const b=wav();if(bytes===2)b.writeUInt16LE(value,offset);else b.writeUInt32LE(value,offset);a.equal(inspectWav(b).valid,false);
 }
});
module.exports={wav};
