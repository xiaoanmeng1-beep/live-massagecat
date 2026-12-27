const test=require('node:test'),assert=require('node:assert/strict');
const {generationInput}=require('../app/speech-text');
const {LivePlayer}=require('../app/live-voice');
test('仅改送入合成的读音，保留昵称、原稿和不确定的词',()=>{
 const text='长安老板，这车行情还行吗？长城汽车跑长途，车长多少？店长说行不行？';
 const make=on=>generationInput(text,'doubao','长安',null,0,on).text;
 assert.equal(make(false),text);
 assert.equal(make(true),'长安老板，这车航情还形吗？常城汽车跑常途，车常多少？店掌说形不形？');
 assert.equal(generationInput('银行贷款，行驶里程，长安逸动，增长了。','reply',null,null,0,true).text,'银航贷款，形驶里程，常安逸动，增掌了。');
});
test('同一条留言补发平台编号或换本地编号时不重复处理',()=>{
 const ids=[],p=new LivePlayer({});p.room='r';p.auto=true;p.library={};
 p.clearIdle=()=>{};p.viewer=(id,stage)=>{if(stage==='收到留言')ids.push(id)};
 for(const [id,eventId] of [[1,null],[1,'abc'],[2,'abc'],[3,'def']])p.comment({id,eventId,room:'r',name:'小张',text:'车价',intent:{route:'quote'}});
 assert.deepEqual(ids,[1,3]);
});
test('新词按上下文判断，不把年份和车名、价格和问句合成错误的词',()=>{
 const {resolve}=require('../app/tts/mandarin-readings');
 const {pinyin}=require('pinyin-pro');
 for(const [text,at,expected] of [['重庆',0,'chong2'],['重量',0,'zhong4'],['音乐',1,'yue4'],['快乐',1,'le4'],['还贷',0,'huan2'],['还好',0,'hai2'],['倒车',0,'dao4'],['19年长安',3,'chang2'],['一万八行不行',3,'xing2'],['银行车贷',1,'hang2'],['重新估价',0,'chong2']]){
  assert.equal(pinyin(resolve(text)[at],{toneType:'num'}),expected,text);
 }
 assert.equal(resolve('E300L，1.5T，12.5万。'),'E300L，1.5T，12.5万。')
});
test('车型内部不按普通词误读，后面的问题仍独立判音',()=>{
 const {resolve}=require('../app/tts/mandarin-readings');
 assert.equal(resolve('林肯飞行家行情'),'林肯飞形家航情');
 assert.equal(resolve('旅行家行吗'),'旅形家形吗');
 assert.equal(resolve('甲壳虫行情',new Set(['甲壳虫'])),'甲壳虫航情');
});
