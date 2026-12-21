'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Player=require('../app/voice-playback');
const behavior=import('../app/garage-cat/respond.mjs');

test('修车猫只判断动作，使用已有的估价分流，不把缓存模拟留言当成真人',async()=>{
  const {gesture}=await behavior;
  for(const [item,action] of [
    [{type:'join'},'wave'],[{type:'follow'},'love'],
    [{text:'你好，主播！'},'wave'],[{text:'谢谢，已关注'},'love'],
    [{text:'18年速腾1.4T',intent:{route:'quote'}},'quote'],
    [{text:'换过一个门',intent:{route:'merged'}},'quote'],
    [{text:'帮我估个价'},'quote'],[{text:'混动还是纯电？'},'think'],
    [{text:'广州，8万公里'},'nod'],[{origin:'idle-cache',text:'报价'},''],[{},'']
  ])assert.equal(gesture(item),action);
});

test('评论突发时动作平滑交接，不压住播报，也不积压长期过期动作',async()=>{
  const {createPerformer}=await behavior;
  const host=createPerformer();
  host.react({type:'join'},0);host.react({text:'怎么选？'},.1);
  host.react({type:'follow'},.2);
  for(let i=0;i<300;i++)host.react({text:'报个价'},.4);
  assert.equal(host.frame(.52,[]).action,'wave');
  assert.equal(host.frame(.92,[]).action,'wave');
  assert.ok(host.frame(.96,[]).weight<.5);
  assert.equal(host.frame(1.05,[]).action,'quote');
  assert.equal(host.frame(1.5,[]).mouth,0);
  assert.equal(host.frame(5,[]).action,'');
  assert.equal(host.frame(12,[]).action,'');
});

function source() {
  const data=new Float32Array(48000);
  data.fill(.19,4800,14400);data.fill(-.12,28800,45600);
  return {scene:'quote',startedAt:9,
    ctx:{state:'running',currentTime:9.65,getOutputTimestamp(){return {contextTime:this.clock}}},
    buffer:{length:data.length,sampleRate:48000,duration:1,numberOfChannels:2,
      getChannelData:c=>c?data:new Float32Array(data.length)}};
}
test('按实际硬件播放时钟取样：排队、前导静音、句中停顿、暂停和停止都闭嘴',async()=>{
  const {createPerformer}=await behavior;
  const host=createPerformer(),clip=source();
  function frame(clock){clip.ctx.clock=clock;return host.frame(clock,[clip])}
  assert.equal(frame(8.91).speaking,false);
  assert.equal(frame(9.01).mouth,0);
  assert.equal(frame(9.2).action,'quote');
  assert.ok(frame(9.26).mouth>.6);
  assert.equal(frame(9.5).mouth,0);
  assert.ok(frame(9.78).mouth>.4);
  clip.ctx.state='suspended';
  assert.equal(frame(9.8).mouth,0);
  clip.ctx.state='running';
  assert.equal(frame(10).mouth,0);
  assert.equal(host.frame(10.07,[]).speaking,false);
});

function wav() {
  const rate=24000,n=rate*2;
  const b=Buffer.alloc(44+n);
  b.write('RIFF');b.writeUInt32LE(n+36,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(2*rate,28);
  b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);
  b.fill(31,44,44+n/2);return b;
}
test('HTML WAV 备用播放保留双段同步，结束清理，不把试听加入直播',async t=>{
  const {sampleSpeech}=await behavior;
  const devices=[],old=globalThis.Audio;
  t.after(()=>{globalThis.Audio=old});
  globalThis.Audio=class{
    constructor(){devices.push(this);this.currentTime=.25;this.readyState=4;this.volume=1}
    async play(){this.onplaying?.()}
    removeAttribute(){} pause(){this.paused=true} load(){}
  };
  const read=()=>sampleSpeech(Player.broadcasts());
  const bytes=wav(),plain=Player.playWav(bytes,()=>{});
  assert.equal(read().track,null);
  devices[0].ended=true;plain();
  // Non-16-byte fmt forces separate fallback players for nickname and body.
  const body=Buffer.concat([bytes.subarray(0,36),Buffer.from('JUNK\0\0\0\0'),bytes.subarray(36)]);
  body.writeUInt32LE(body.length-8,4);
  const stop=Player.playWavPair(bytes,body,()=>{},null,'comment');
  assert.equal(read().track.scene,'comment');assert.ok(read().level>.3);
  devices[1].currentTime=.81;assert.equal(read().level,0);
  devices[1].onended();
  assert.equal(read().track.audio,devices[2]);assert.ok(read().level>.3);
  devices[2].onended();
  assert.equal(read().track,null);
  stop();
});

test('01 半身镜头：不建腿、尾巴，耳朵、爪子和举起的主卡车图都不越界',async()=>{
  const {makeMechanic,holdVehicle,portraitView}=await import('../app/garage-cat/mechanic.mjs');
  const {pose}=await import('../app/garage-cat/motion.mjs');
  const {Vector3,OrthographicCamera}=await import('../app/garage-cat/three.mjs');
  const rig=makeMechanic(null);
  assert.equal(rig.root.getObjectByName('BootR'),undefined);
  assert.equal(rig.root.getObjectByName('BootL'),undefined);
  assert.equal(rig.root.getObjectByName('Tail'),undefined);
  // The largest possible hand prop. Test all four corners as well as the toy.
  holdVehicle(rig,{width:142,height:78,close(){}});
  let faces=0;
  const points=[];
  rig.root.traverse(node=>{
    if(!node.isMesh)return;
    faces+=node.geometry.index.count/3;
    const p=node.geometry.attributes.position;
    const stride=node===rig.photo?1:31;
    for(let i=0;i<p.count;i+=stride)points.push([node,new Vector3().fromBufferAttribute(p,i)]);
  });
  assert.ok(faces>5000);
  const {x,y,az,el,size}=portraitView,h=size/2,w=h*1.08;
  const camera=new OrthographicCamera(-w,w,h,-h,.1,60);
  camera.position.set(x+12*Math.sin(az)*Math.cos(el),y+12*Math.sin(el),12*Math.cos(az)*Math.cos(el));
  camera.lookAt(x,y,0);camera.updateMatrixWorld();
  const v=new Vector3();
  for(const action of ['','wave','love','quote','think','nod']){
    for(let i=0;i<45;i++){
      pose(rig,i*.297,action,i*.065,i%2);
      rig.root.updateMatrixWorld();
      for (const [m,p] of points) {
        v.copy(p).applyMatrix4(m.matrixWorld).project(camera);
        if (!(Math.abs(v.x)<1&&Math.abs(v.y)<1&&Math.abs(v.z)<1)) assert.fail(action+': '+m.name+' '+v.toArray());
      }
    }
  }
  pose(rig,0,'',0,0);const closed=rig.jaw.scale.y;
  pose(rig,0,'',0,.8);assert.ok(rig.jaw.scale.y>closed);
});

test('车图跟随手掌移动，换车释放旧贴图和像素，无图不留上一辆',async()=>{
  const {makeMechanic,holdVehicle}=await import('../app/garage-cat/mechanic.mjs');
  const {pose}=await import('../app/garage-cat/motion.mjs');
  const {Vector3}=await import('../app/garage-cat/three.mjs');
  const rig=makeMechanic(null),closed=[];
  const bitmap=(name,width,height)=>({width,height,close(){closed.push(name);}});
  holdVehicle(rig,null);
  assert.equal(rig.car.visible,true);
  holdVehicle(rig,bitmap('朗逸',300,120));
  const photo=rig.photo;
  assert.equal(photo.parent,rig.car.parent);
  assert.equal(rig.car.visible,false);
  assert.equal(photo.visible,true);
  assert.ok(Math.abs(photo.scale.x/photo.scale.y-2.5)<1e-6);
  pose(rig,0,'',0,0);
  const rest=photo.getWorldPosition(new Vector3());
  pose(rig,0,'quote',1,0);
  assert.ok(photo.getWorldPosition(new Vector3()).y>rest.y+.1);
  let freed=0;
  photo.material.map.addEventListener('dispose',()=>freed++);
  holdVehicle(rig,bitmap('奔驰',96,88));
  assert.equal(freed,1);
  assert.deepEqual(closed,['朗逸']);
  assert.equal(photo,rig.photo);
  assert.ok(Math.abs(photo.scale.x/photo.scale.y-96/88)<1e-6);
  holdVehicle(rig,null);holdVehicle(rig,null);
  assert.equal(photo.material.map,null);
  assert.equal(photo.visible,false);
  assert.equal(rig.car.visible,true);
  assert.deepEqual(closed,['朗逸','奔驰']);
});
