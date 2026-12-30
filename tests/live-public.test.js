'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createLiveInteractions}=require('../live-interactions');
const {DouyinBridgeClient}=require('../douyin-bridge');
const {DoubaoAppService}=require('../doubao-app-service');
const {DEFAULT_INITIAL_PROMPT,DEFAULT_REQUEST_TEMPLATE}=require('../app/doubao-prompts');
const {PROMPT_STYLES,LIVE_PUBLIC_RULE}=require('../app/prompt-styles');
const {spokenNickname,spokenResponse,LivePlayer}=require('../app/live-voice');
const policy=require('../app/live-public');
const {vehicleParts}=require('../app/valuation-facts');
const {readHint}=require('../app/live-model-match');
const room='123456';
const ad='你好，25年奔驰E300 4万公里价比三家我最高，私信发我号码，我这边给你出个价';
function el(...children){
  const node={nodeType:1,tagName:'DIV',getAttribute(k){return this.attrs?.[k]||null},
    matches(sel){return this.private&&sel.includes('role="dialog"')||this.im&&sel.includes('aria-label="私信"')},
    closest(sel){return this.matches(sel)?this:this.parentElement?.closest?.(sel)},
    get innerText(){return this.childNodes.map(ch=>ch.nodeValue??ch.innerText).join(' ')},
    querySelectorAll:()=>[]};
  node.childNodes=children.map(v=>typeof v==='string'?{nodeType:3,nodeValue:v}:v);
  for(const c of node.childNodes)c.parentElement=node;
  return node;
}
test('公屏由标记定位，不取上一页缓存、私信、日期、输入区或其他房间的内容',async()=>{
  const {collectExpression,publicChatRows,parseChatLine}=await import('../douyin-bridge-service.mjs');
  const dialog=Object.assign(el(el('昨天 22:57'),el('昨天 17:58'),el('瓜子二手车：'+ad)),{private:true});
  const x=el(el('观众甲：'),el('19年菲斯塔1.6智享版11万公里'));
  const hidden=Object.assign(el('不可见：隐藏行'),{checkVisibility:()=>false});
  const inbox=Object.assign(el(el('小林：这条不是公屏')),{im:true});
  const list=el(el('小林来了'),el('22:57'),el('昨天 17:58'),x,hidden,dialog,inbox),body=el(list,el('其他：未选中'));
  const run=(q,pathname='/'+room)=>vm.runInNewContext(collectExpression(room,[]),
    {location:{hostname:'live.douyin.com',pathname},window:{__chatRoot:dialog,__scanTick:1},document:{body,querySelectorAll:q}});
  const rows=run(s=>s.includes('chatroom-list')?[list]:[]).rows;
  assert.deepEqual(Array.from(rows,x=>x.line),['小林来了','观众甲：19年菲斯塔1.6智享版11万公里']);
  assert.equal(run(()=>[]).rows.length,0);
  assert.equal(run(()=>[list],'/888999'),null);
  assert.equal(parseChatLine('昨天 22:57'),null);
  assert.equal(parseChatLine('观众甲：57').text,'57');
  const item=run(s=>s.includes('chat-message"')?[x,dialog.childNodes[2],inbox.childNodes[0]]:[]);
  assert.deepEqual(Array.from(item.rows,row=>row.line),[x.innerText.replace(' ','')]);
  const old=el('观众甲：私信投资'),kept=el('观众甲：你好');
  old.attrs={'data-message-id':'660'};kept.attrs={'data-msg-id':'661'};
  const proof=run(s=>s.includes('data-message-id')?[old,kept]:[]);
  assert.equal(proof.needsRoomProof,true);
  assert.equal(publicChatRows(proof,new Map()).length,0);
  const frames=new Map([['660',{name:'观众甲',text:'不同内容'}],['661',{name:'观众甲',text:'你好'}]]);
  assert.deepEqual(Array.from(publicChatRows(proof,frames),r=>r.line),['观众甲：你好']);
});

test('采集连接只收本场显式事件；上一房间的迟到消息不切换房间、不进监听',async t=>{
  const received=[],handlers={};
  const ws=global.WebSocket;t.after(()=>{global.WebSocket=ws});
  global.WebSocket=class {addEventListener(k,cb){handlers[k]=cb} close(){}};
  const client=new DouyinBridgeClient({onComment:e=>received.push(e.text)});
  t.after(()=>client.close());
  client.setRoom(room);client.connect();
  const send=o=>handlers.message({data:JSON.stringify(o)});
  await send({room,text:'普通消息对象'});
  await send({type:'comment',text:'无房间'});
  await send({type:'comment',room:'888999',text:'前一场'});
  await send({type:'comment',room,text:'本场'});
  assert.equal(client.room,room);
  const late=handlers.message({data:{text:async()=>JSON.stringify({room:'777666',type:'comment',text:'迟到'})}});
  client.setRoom('777666');await late;
  assert.deepEqual(received,['本场']);
});

test('只排除引流广告和伪时间行，含平台的真实咨询仍保留车辆与报价资料',()=>{
  assert.equal(policy.unwanted('二手车行',ad),'LEAD_AD');
  assert.equal(policy.unwanted('昨天22','57'),'UI_TIME');
  assert.equal(policy.unwanted('车主','怎么私信联系你给我出个价？'),'');
  assert.equal(policy.unwanted('老张','我在瓜子看过，这车3000块能买不？'),'');
  for(const s of ['瓜子二手车','懂 车·帝','车\u200b３００','车三百','豆包','DouBao','2CatPrice','汽 车 之家','抖音','查博士','易车网']){
    assert.equal(policy.mentions(s),true,s);
    assert.equal(spokenNickname('小陈'+s),'');
    assert.equal(policy.mentions(spokenResponse(s+'上这车贵了点。')),false);
  }
  for(const s of ['坦克300','奔驰E300','这车3000块','新车300公里','车30000元','吉利帝豪','11万公里'])
    assert.equal(policy.plain(s),s);
  const e=policy.event({userId:'abc',name:'豆包官方',text:'\u200b懂车帝说19年菲斯塔能卖5万，能收吗？'});
  assert.equal(e.name,'直播观众');assert.equal(e.hidePublicAvatar,true);assert.equal(e.userId,'abc');
  assert.equal(e.text,'平台说19年菲斯塔能卖5万，能收吗？');
  const old={name:'瓜子二手车',car:'奔驰',avatar:'avatar'};
  assert.deepEqual(policy.card(old),{name:'直播观众',car:'奔驰',avatar:''});
  assert.equal(old.name,'瓜子二手车');
});
test('公屏弹幕、进场欢迎和关注不宣读项目名，也不吞正常问车',()=>{
  const feed=[],joins=[],follows=[];
  const publish=createLiveInteractions({session:()=>({active:true,connected:true,room}),emit:e=>feed.push(e),
    welcome:(r,e)=>joins.push(e),follow:(r,e)=>follows.push(e)});
  for(const type of ['join','follow','comment'])publish({room,name:'瓜子二手车',text:ad,type});
  publish({room,type:'comment',name:'小张',text:'懂车帝上的坦克300怎么选？'});
  assert.deepEqual([feed.length,joins.length,follows.length],[1,0,0]);
  assert.equal(feed[0].text,'平台上的坦克300怎么选？');
});
test('豆包默认和三种预设都有口播约束；旧会话不补初始化，自定义模板不覆盖',async t=>{
  for(const prompt of [DEFAULT_INITIAL_PROMPT,...PROMPT_STYLES.map(s=>s.prompt)])assert.ok(prompt.includes(LIVE_PUBLIC_RULE));
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-live-check-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const custom='我的个人口播习惯，请保持不动。',conversationId='1234567890123456';
  const file=path.join(directory,'doubao-app-settings.json');
  fs.writeFileSync(file,JSON.stringify({initialPrompt:custom,conversationId,requestTemplate:DEFAULT_REQUEST_TEMPLATE}));
  const sent=[];
  const service=new DoubaoAppService({directory,runtime:{assertChannel(){}},direct:{ask:async input=>{
    sent.push(input);return {ok:true,attempted:true,conversationId,reply:'懂车帝上有记录。'};
  }}});
  service.connected=true;
  const response=await service.ask({name:'瓜子二手车',liveReply:true,liveCommentId:908,prompt:'懂车帝的二手车值吗？',context:'豆包说车300的价格有差距'});
  assert.equal(response.ok,true);
  assert.equal(sent.length,1);assert.equal(sent[0].conversationId,conversationId);
  assert.ok(!policy.mentions(sent[0].prompt));
  assert.match(sent[0].prompt,/不提平台/);
  assert.match(response.reply,/懂车帝/);
  assert.equal(spokenResponse(response.reply),'平台上有记录。');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).initialPrompt,custom);
});
test('识别字段排版可以有空格，保留里程和配置；不允许拼数字、串价格、补未写字段',()=>{
  const lookup={原文:'帝豪',' 品牌 ':'吉利',车系:'帝豪',' 里程 ':'11 万公里',配置:['手动']};
  const text='帝豪手动11万公里';
  const hint=readHint(JSON.stringify(lookup),text);
  assert.equal(hint.brand,'吉利');
  const parts=vehicleParts(text,0,2,hint.fields);
  assert.deepEqual(parts.verified.trims,['手动']);
  assert.match(parts.after,/ 11万公里 /);
  assert.equal(readHint(JSON.stringify({...lookup,品牌:'吉利'}),text),null);
  for(const s of ['帝豪 1 1万公里','帝豪 报价11万公里','帝豪 11万公里 11万公里','帝豪 11万元'])
    assert.equal(vehicleParts(s,0,2,hint.fields).after,s.slice(2));
});


test('直播使用过滤后的固定录音副本，不覆盖话术，也不影响本机试听和普通录音',()=>{
  const player=new LivePlayer({play(){},load(){},report(){},wakeIn:()=>()=>{}});
  const scenes=Object.fromEntries(['welcome','reply','intro','quote','missing'].map(key=>[key,{enabled:true,rows:[
    {id:'1',text:'上懂车帝看一下。',clip:key+'1'},
    {id:'2',text:'上午好，咱们先看看这台坦克300。',clip:key+'2'}
  ]}]));
  const original=structuredClone(scenes);
  player.update({scenes});
  for(const [key,value] of Object.entries(player.library.scenes))assert.deepEqual(value.rows,[original[key].rows[1]]);
  assert.deepEqual(original,scenes);
  player.stop();
});
