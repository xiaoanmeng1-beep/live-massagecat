'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {DataStore}=require('../data-store'),{QuoteBoard}=require('../live-board');
const history=require('../live-board-history');
const {readHistoryCardCount,registerQuoteSettingsIpc}=require('../quote-settings');
const settings=require('../app/board-card-settings');
const turn=()=>new Promise(setImmediate);
const job=id=>({id,eventId:'event-'+id,room:'room',userId:'viewer',name:'观众',seriesName:'车型',car:'车型 自动挡',
  input:{modelId:String(id),registration:'2020-01',mileage:10,provinceId:'20',cityId:'20'}});

test('默认四张；数量IPC即时生效并持久化，0隐藏，不接受无效整数',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'board-count-')),file=path.join(dir,'db.sqlite');
  let store=new DataStore(file);
  try{
    assert.equal(readHistoryCardCount(store),4);
    const board=new QuoteBoard({quote:async()=>{throw Error('must not quote');}}),handlers=new Map();
    registerQuoteSettingsIpc({handle:(k,f)=>handlers.set(k,f)},store,board);
    const set=value=>handlers.get('live:set-history-card-count')(null,value);
    for(const count of [2,8,0,12]){
      assert.equal(set(count).ok,true);assert.equal(board.snapshot().historyCardCount,count);
      assert.equal(handlers.get('live:quote-settings')().historyCardCount,count);
    }
    const rev=board.rev;
    for(const value of ['',null,undefined,{},[],true,-1,1.2,'1e2',' 5 ',NaN,Infinity,Number.MAX_SAFE_INTEGER]){
      assert.equal(set(value).ok,false,String(value));assert.equal(board.historyCardCount,12);
    }
    assert.equal(board.rev,rev);assert.equal(board.holdMs,7000);
    store.db.close();store=new DataStore(file);assert.equal(readHistoryCardCount(store),12);
    store.setSetting('live.historyCardCount','broken');assert.equal(readHistoryCardCount(store),4);
  }finally{store.db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('保存失败保留原展示数量，返回错误而不假报成功',()=>{
  const handlers=new Map(),board=new QuoteBoard({quote:async()=>{}});
  registerQuoteSettingsIpc({handle:(k,f)=>handlers.set(k,f)},{setSetting(){throw Error('disk full');}},board);
  const result=handlers.get('live:set-history-card-count')(null,8);
  assert.equal(result.ok,false);assert.match(result.message,/disk full/);assert.equal(board.historyCardCount,4);
});

test('设置 6 指主卡以外的六张：4→5→6 立即找回本场已经上过卡的报价，保存后重开也有第六张',async()=>{
  const store=new DataStore(':memory:'),handlers=new Map(),spoken=[],quoted=[];
  try{
    const board=new QuoteBoard({holdMs:0,quote:async input=>{
      const n=Number(input.modelId);quoted.push(n);
      return {ok:true,prices:{good:{low:n,high:n+.25}}};
    },completed:(card,cards)=>{spoken.push(card.id);history.save(store,cards)}});
    registerQuoteSettingsIpc({handle:(k,f)=>handlers.set(k,f)},store,board);
    const set=n=>assert.equal(handlers.get('live:set-history-card-count')(null,n).ok,true);
    for(let id=1;id<=8;id++){board.add(job(id));await turn()}
    assert.equal(board.snapshot().history.length,5);
    set(5);assert.deepEqual(board.snapshot().history.map(c=>c.id),[8,7,6,5,4,3]);
    set(6);set(0);set(6);
    const saved=history.load(store),after=new QuoteBoard({historyCardCount:readHistoryCardCount(store),restored:saved});
    for(const b of [board,after]){
      assert.equal(b.snapshot().historyCardCount,6);
      assert.deepEqual(b.snapshot().history.map(c=>c.id),[8,7,6,5,4,3,2]);
      assert.equal(b.snapshot().history[6].high,2.25);
      assert.equal(b.snapshot().pending.length,0);
    }
    assert.deepEqual(quoted,[1,2,3,4,5,6,7,8]);assert.deepEqual(spoken,quoted);
  }finally{store.db.close()}
});

test('空场缓存报价穿插后重开，第六张保留最后一次真人价格；没到七次真报价时不凑数',()=>{
  const store=new DataStore(':memory:');
  try{
    const board=new QuoteBoard({historyCardCount:6,holdMs:0,completed:(card,rows)=>{
      if(card.origin!=='idle-cache')history.save(store,rows);
    }});
    const show=id=>board.stage({...job(id),low:id,high:id+.5});
    for(let n=1;n<=6;n++)show(n);
    assert.equal(history.load(store).length,6);
    const idle=i=>board.stage({...job(-i),low:4,high:5,origin:'idle-cache'});
    idle(1);show(7);
    assert.deepEqual(board.snapshot().history.map(c=>c.id),[7,-1,6,5,4,3,2]);
    assert.deepEqual(history.load(store).map(c=>c.id),[7,6,5,4,3,2,1]);
    for(let i=2;i<=9;i++)idle(i);
    show(8);
    const reopened=new QuoteBoard({historyCardCount:6,restored:history.load(store)});
    assert.deepEqual(reopened.snapshot().history.map(c=>c.id),[8,7,6,5,4,3,2]);
    assert.equal(reopened.snapshot().history[6].high,2.5);
    assert.deepEqual(reopened.snapshot().pending,[]);
  }finally{store.db.close()}
});

test('多于四张保存真实报价，缩小再扩大及重启不清空旧卡，不触发额外查价或播报',async()=>{
  const store=new DataStore(':memory:');let calls=0,voices=0;
  try{
    let board=new QuoteBoard({historyCardCount:8,holdMs:0,
      quote:async()=>{calls++;return {ok:true,prices:{good:{low:1,high:2}}};},
      completed:(_j,rows)=>{voices++;history.save(store,rows);}});
    for(let id=1;id<=12;id++){board.add(job(id));await turn();}
    const ids=[12,11,10,9,8,7,6,5,4];
    assert.deepEqual(board.snapshot().history.map(j=>j.id),ids);
    board.setHistoryCardCount(2);board.setHistoryCardCount(0);board.setHistoryCardCount(8);
    assert.deepEqual(board.snapshot().history.map(j=>j.id),ids);assert.equal(calls,12);assert.equal(voices,12);
    const restored=history.load(store);assert.equal(restored.length,9);
    board=new QuoteBoard({historyCardCount:2,restored,quote:async()=>{calls++;}});
    board.setHistoryCardCount(8);assert.deepEqual(board.snapshot().history.map(j=>j.id),ids);
    assert.equal(calls,12);assert.equal(voices,12);assert.equal(board.snapshot().pending.length,0);
  }finally{store.db.close();}
});

test('修改展示数量不扩大同观众重复报价拦截范围，也不丢当前语音锁',()=>{
  const board=new QuoteBoard({historyCardCount:10,holdMs:0,quote:async()=>{}});
  // Build actual successful cards so the real-viewer repeat window is populated too.
  for(let id=1;id<=11;id++)board.stage(job(id));board.busy=true;
  board.voiceHolds.set(11,'room');
  board.setHistoryCardCount(0);
  assert.equal(board.admit({...job(11),id:20,eventId:'again-recent'}).code,'REPEAT_VIEWER_QUOTE');
  assert.equal(board.admit({...job(1),id:21,eventId:'again-old'}).ok,true);
  assert.equal(board.voiceHolds.get(11),'room');assert.equal(board.history[0].id,11);
});

test('右侧输入自动保存，显示处理中和失败，过期回复不覆盖新输入，支持隐藏',async()=>{
  const input={value:'4',disabled:true,events:{},addEventListener(k,f){this.events[k]=f;}},message={textContent:''};
  let resolveSave;const sent=[];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/board-settings-view.js'),'utf8'),{
    document:{getElementById:id=>id==='historyCardCountInput'?input:message},setTimeout,clearTimeout,
    window:{BoardCardSettings:settings,desktop:{getQuoteSettings:async()=>({historyCardCount:6}),
      setHistoryCardCount:n=>{sent.push(n);return new Promise(r=>{resolveSave=r;});}}}
  });
  await turn();assert.equal(input.value,'6');assert.equal(input.disabled,false);
  input.value='8';const first=input.events.change();assert.equal(message.textContent,'保存中…');
  input.value='';input.events.input();resolveSave({ok:true,historyCardCount:8});await first;
  assert.equal(input.value,'');assert.match(message.textContent,/请输入/);
  input.value='0';const hide=input.events.change();resolveSave({ok:true,historyCardCount:0});await hide;
  assert.match(message.textContent,/已隐藏/);
  input.value='3';const failed=input.events.change();resolveSave({ok:false,message:'disk full'});await failed;
  assert.equal(message.textContent,'disk full');assert.deepEqual(sent,[8,0,3]);
});

// Minimal DOM fixture exercises the actual renderer without a browser profile or live quotes.
class Element{
  constructor(tag='div'){this.tag=tag;this.children=[];this.attrs={};this.style={};this.className='';this.hidden=false;this.parentElement=null;}
  get firstChild(){return this.children[0]||null;}get firstElementChild(){return this.children.find(n=>n instanceof Element)||null;}
  get isConnected(){return false;}
  append(...nodes){for(const n of nodes){if(n instanceof Element){n.remove();n.parentElement=this;}this.children.push(n);}}
  replaceChildren(...nodes){for(const n of this.children)if(n instanceof Element)n.parentElement=null;this.children=[];this.append(...nodes);}
  insertBefore(n,target){n.remove();n.parentElement=this;const i=this.children.indexOf(target);this.children.splice(i<0?this.children.length:i,0,n);}
  remove(){if(this.parentElement){const list=this.parentElement.children,index=list.indexOf(this);if(index>=0)list.splice(index,1);this.parentElement=null;}}
  replaceWith(n){const p=this.parentElement;if(p){p.insertBefore(n,this);this.remove();}}
  setAttribute(k,v){this.attrs[k]=v;}hasAttribute(k){return k in this.attrs;}
  addEventListener(){}
  querySelector(selector){for(const c of this.children){if(!(c instanceof Element))continue;
    if(c.className.split(' ').includes(selector.slice(1)))return c;const found=c.querySelector(selector);if(found)return found;}return null;}
  closest(selector){return this.className.split(' ').includes(selector.slice(1))?this:this.parentElement?.closest(selector);}
  animate(){throw Error('count changes must not replay the hero handoff');}
}

test('真实渲染器 4→8→0→3 即时切换，主卡节点保持，0张时新报价也不找不存在的落点',async()=>{
  const ids=['boardQueue','boardCurrent','boardHistory','quoteEdge','queueCount','queueEmpty','resumeLiveQuotes',
    'commentTestInput','commentTestMatch','commentTestQuote','commentTestResult','commentTestPrice'];
  const nodes=Object.fromEntries(ids.map(id=>[id,new Element()])),box=new Element();box.className='history-box';box.append(nodes.boardHistory);
  let draw;const cards=Array.from({length:10},(_,i)=>({...job(10-i),low:1,high:2}));
  const snapshot=(rev,count,history=cards)=>({rev,pending:[],history,historyCardCount:count});
  const window={BoardCardSettings:settings,QuoteAmount:require('../app/quote-amount'),ButtonLoading:{wrap:f=>f},addEventListener(){},
    desktop:{onQuoteBoard:fn=>{draw=fn;},getQuoteBoard:async()=>snapshot(0,4)}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/board-view.js'),'utf8'),{
    window,document:{getElementById:id=>nodes[id],createElement:tag=>new Element(tag),querySelector:()=>new Element()},
    matchMedia:()=>({matches:false,addEventListener(){}}),ResizeObserver:class{observe(){}},console,
  });
  await turn();assert.equal(nodes.boardHistory.children.length,4);
  const hero=nodes.boardCurrent.firstElementChild;
  draw(snapshot(1,8));assert.equal(nodes.boardHistory.children.length,8);assert.equal(nodes.boardCurrent.firstElementChild,hero);
  draw(snapshot(2,0));assert.equal(nodes.boardHistory.children.length,0);assert.equal(box.hidden,true);
  const next=[{...job(11),low:1,high:2,assumedModel:'2022款途观L 330'},...cards];draw(snapshot(3,0,next));
  assert.equal(nodes.boardHistory.children.length,0);const newHero=nodes.boardCurrent.firstElementChild;
  assert.equal(newHero.querySelector('.quote-context').children.at(-1),' · 按此款估');
  assert.ok(!hero.querySelector('.quote-context').children.includes(' · 按此款估'));
  draw(snapshot(4,3,next));assert.equal(box.hidden,false);assert.equal(nodes.boardHistory.children.length,3);
  assert.equal(nodes.boardCurrent.firstElementChild,newHero);
  draw(snapshot(5,8,next.slice(0,2)));assert.equal(nodes.boardHistory.children.length,8);
  assert.equal(nodes.boardHistory.children[7].attrs['aria-label'],'暂无报价');
  // 6 means six rows below the featured card. Do not invent a seventh
  // quote when there are only six. A later real result must replace the
  // empty slot, even if the restarted collector reuses an event ID.
  const rows=cards.slice(0,7).map((j,i)=>({...j,low:i+1,high:i+1.5,car:'车'+i}));
  rows[6].eventId=rows[1].eventId;
  draw(snapshot(6,6,rows.slice(0,6)));
  assert.equal(nodes.boardHistory.children.length,6);
  assert.equal(nodes.boardHistory.children[5].attrs['aria-label'],'暂无报价');
  draw(snapshot(7,6,rows));
  draw(snapshot(8,6,[{...rows[0],car:'修正后的主卡'},...rows.slice(1)]));
  assert.equal(nodes.boardHistory.children.length,6);
  for(let i=0;i<6;i++){
    const row=nodes.boardHistory.children[i];
    assert.equal(row.querySelector('.car-name').textContent,'车'+(i+1));
    assert.equal(row.querySelector('.card-price').children[0].textContent,(i+2)+'.00～'+(i+2)+'.50');
  }
});

test('数量设置在右侧，配置模块先于公屏渲染加载',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../app/index.html'),'utf8');
  assert.ok(html.indexOf('id="historyCardCountInput"')>html.indexOf('<aside'));
  assert.ok(html.indexOf('id="historyCardCountInput"')<html.indexOf('</aside>'));
  assert.ok(html.indexOf('src="./board-card-settings.js"')<html.indexOf('src="./board-view.js"'));
});
