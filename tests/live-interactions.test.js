'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createLiveInteractions,cachedQuoteComment}=require('../live-interactions');
test('评论、进房和关注只发显示事件；仅真实进房触发点名',()=>{
  let state={active:true,connected:true,room:'r'};const events=[],names=[];
  const publish=createLiveInteractions({session:()=>state,emit:e=>events.push(e),welcome:(room,e)=>names.push({room,...e})});
  for(const type of ['comment','join','follow'])assert.equal(publish({type,room:'r',name:'小7',text:'车型',eventId:type}),true);
  assert.deepEqual(events.map(e=>e.type),['comment','join','follow']);assert.equal(names.length,1);
  assert.equal(publish({type:'join',room:'r',name:'小7',eventId:'join'}),false);
  for(const event of [{type:'gift',room:'r'},{type:'comment',room:'r',text:''},{type:'join',room:'other'}])assert.equal(publish(event),false);
  state.active=false;assert.equal(publish({type:'join',room:'r'}),false);
  state={active:true,connected:false,room:'r'};assert.equal(publish({type:'join',room:'r'}),false);
  state={active:true,connected:true,room:'next'};assert.equal(publish({type:'join',room:'next',eventId:'join'}),true);
  state.process={capture:{room:'other',phase:'listening'}};assert.equal(publish({type:'join',room:'next',eventId:'late'}),false);
});
test('缓存飘屏取当前展示卡的同一份数据，不创建进房关注或在线估价',()=>{
  const c={origin:'idle-cache',id:-1,eventId:'idle:1',room:'r',name:'林8',car:'卡罗拉 1.2T',input:{registration:'2019-1',mileage:10}};
  const e=cachedQuoteComment(c);assert.equal(e.type,'comment');assert.equal(e.name,c.name);
  assert.equal(e.text,'2019年，卡罗拉 1.2T，10万公里，帮忙看看价格');assert.equal(e.origin,'idle-cache');
  assert.equal(cachedQuoteComment({...c,origin:'live'}),null);
});
