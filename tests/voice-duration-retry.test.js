const test=require('node:test'),assert=require('node:assert/strict');
const {VoiceLibrary}=require('../voice-library');
const cap='语音异常拖长，已丢弃';
for(const [title,sharedWin,verbatim,error,normalize] of [
 ['Windows 豆包拖长',true,true,cap,true],['普通报价',true,false,cap,false],
 ['Mac 保留参考',false,true,cap,true],['静音不改提示',true,true,'生成了静音',false]
])test(title,async()=>{
 const calls=[],checks=[];
 const lib=Object.create(VoiceLibrary.prototype);
 lib.pool={sharedWin,run:async req=>{calls.push(req);if(calls.length<3)throw Error(error);return Buffer.from('take')}};
 lib.inspectTake=async(job,wav,id)=>{checks.push(id);return {ok:true}};
 const req={id:'job',refId:'original',text:'远景的油耗',refText:'原声参考',seed:42};
 await lib.checkedTake({verbatim,active:req.id},req,0);
 assert.deepEqual(calls.map(c=>c.refText),['原声参考','原声参考','原声参考']);
 assert.deepEqual(calls.map(c=>c.seed),[42,43,44]);
 assert(calls.every(c=>c.refId===req.refId));assert.deepEqual(calls.map(c=>c.text),[req.text,...Array(2).fill(req.text+(normalize?'。':''))]);
 assert.deepEqual(checks,['original']);assert.equal(req.refText,'原声参考');
});
test('仍拖长时不放行',async()=>{
 const lib=Object.create(VoiceLibrary.prototype);let n=0;
 lib.pool={sharedWin:true,run:async()=>{n++;throw Error(cap)}};
 await assert.rejects(lib.checkedTake({verbatim:true},{refId:'F',refText:'参考',text:'测试'},0),/语音异常拖长，换种子重试两次仍异常/);
 assert.equal(n,3);
});
