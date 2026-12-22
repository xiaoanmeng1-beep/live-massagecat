'use strict';
// Authoritative editable copy is per installation, outside the bundle. An
// empty saved list is deliberate. Never silently re-seed edits or deletions.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const defaults=require('./reply-knowledge-defaults.json');
const {smallTalk}=require('./live-topics');
const stockEntry=row=>defaults.find(d=>d.name===row.name&&d.content===row.content&&
  d.keywords.length===row.keywords.length&&d.keywords.every((k,i)=>k===row.keywords[i]));
// Send only the reference facts of unchanged stock records, even for a single hit.
// Imported defaults can have generated ids. Never replace an edited entry.
function combinedFacts(rows){
  const stock=rows.map(stockEntry);
  // Store location and the visit share one contact step, in either match order.
  if(stock.some(s=>s?.id==='K2')&&stock.some(s=>s?.id==='K7'))
    return '广东省内可约上门，省外需核实车辆所在市区。门店具体位置和上门时间一起私信确认。';
  return rows.map((row,i)=>stock[i]?.fact||row.content).join(' ');
}
const previousContent=new Map([
  ['K5','根据本车正常价和已知损伤粗估合计少收的范围，维修费不是折价，不重复扣；缺有效折价只报正常价。'],
  ['P1','想卖还没给资料：引导私信发车型配置、上牌年份、公里数、车辆所在城市。只问还缺的。'],
  ['P3','需看维修细节时，私信要受损处照片或维修项目页，不要整套材料。']
]);
const oldSellerText='担心到手刀就先聊看车前后价格为什么会变，不催发资料。只问怎么卖再引导私信补车型配置、上牌年份、公里数和城市，只问缺的。';
const normalize=text=>text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'');
const text=(s,max)=>{if(typeof s!=='string'||!s.trim()||s.length>max)throw Error('请填写完整，名称最多60字、内容最多600字');return s.trim()};
function entry(id,data){
  const keys=Array.isArray(data.keywords)?data.keywords:String(data.keywords??'').split(/[，,；;、\n]/u);
  const keywords=[...new Set(keys.map(k=>typeof k==='string'?k.trim():'').filter(Boolean))];
  if(!keywords.length||keywords.length>50||keywords.some(w=>!normalize(w)||w.length>40))throw Error('请填写关键词，每条知识最多50个，每个40字以内');
  return {id,name:text(data.name,60),keywords,content:text(data.content,600)};
}
class ReplyKnowledge{
  constructor(directory){
    this.file=path.join(directory,'reply-knowledge.json');
    this.load();
  }
  load(){
    if(!fs.existsSync(this.file)){
      const rows=defaults.map(row=>entry(row.id,row));
      this.write({revision:1,rows});return;
    }
    const data=JSON.parse(fs.readFileSync(this.file,'utf8'));
    if(!Number.isSafeInteger(data.revision)||!Array.isArray(data.rows)||new Set(data.rows.map(r=>r.id)).size!==data.rows.length)
      throw Error('知识库格式异常，已保留原文件');
    const rows=data.rows.map(row=>entry(row.id,row));
    // Upgrade only untouched stock text. Preserve the order, keywords, titles,
    // custom answers and deleted entries of each installation.
    let changed=false;
    for(const row of rows){
      const seller=row.id==='P1'&&(row.content===oldSellerText||row.content===previousContent.get('P1'));
      if(!seller&&(data.damageRulesUpdated||previousContent.get(row.id)!==row.content))continue;
      row.content=defaults.find(d=>d.id===row.id).content;
      changed=true;
    }
    // Migrate a stock library once. Respect custom-only, cleared or already edited copies.
    const deal=defaults.find(row=>row.id==='P6');
    if(!data.dealRuleInstalled&&rows.some(r=>defaults.some(d=>d.id===r.id&&d.name===r.name))&&
       !rows.some(r=>r.id===deal.id||r.name===deal.name)){
      rows.push(entry(deal.id,deal));
      changed=true;
    }
    if(changed)this.write({revision:data.revision+1,rows});
    else this.state={revision:data.revision,rows};
  }
  write(state){
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify({...state,damageRulesUpdated:true,dealRuleInstalled:true},null,2),{mode:0o600,flag:'wx'});fs.renameSync(tmp,this.file)}
    catch(e){try{fs.unlinkSync(tmp)}catch{}throw e}
    this.state=state;
  }
  snapshot(){return structuredClone(this.state)}
  edit({op,revision,id,...data}={}){
    this.load();
    if(revision!==this.state.revision)throw Error('知识库已变化，请重新打开');
    const rows=this.state.rows.slice(),i=rows.findIndex(r=>r.id===id);
    if(op==='add')rows.unshift(entry(randomUUID(),data));
    else if(i>=0&&op==='update')rows[i]=entry(id,data);
    else if(i>=0&&op==='remove')rows.splice(i,1);
    else throw Error('知识条目不存在');
    this.write({revision:revision+1,rows});return this.snapshot();
  }
  match(prompt){
    const s=normalize(prompt);
    const visit=/.{2,}(?:能不能收车|可以收(?:车)?吗|能收(?:车)?吗|收不收车|来收车|收车吗)/u.test(
      s.replace(/^(?:请问|主播|老板|你们?|咱们|这里|这边)+/u,''));
    return this.state.rows.map((row,i)=>{
      const tokens=row.keywords.map(normalize).filter(k=>s.includes(k));
      // “佛山能收吗，周末去行不行” omits 上门 but still needs coverage.
      // Don't resurrect a deleted or edited business rule.
      if(visit&&!tokens.length&&stockEntry(row)?.id==='K2')tokens.push('上门');
      // A specific phrase wins over a general synonym; newest wins ties.
      return {row,i,score:Math.max(0,...tokens.map(k=>k.length+(s===k?100:0)))};
    }).filter(m=>m.score).sort((a,b)=>b.score-a.score||a.i-b.i).slice(0,2).map(m=>m.row);
  }
  enrich(input){
    const priced=typeof input.facts==='string'&&input.facts.includes('已估价，正常车况收车参考价');
    const purchase=input.purchase===true&&!!input.facts;
    const chat=input.liveReply&&!input.facts&&!input.discount&&!input.purchase&&smallTalk(input.prompt);
    const rows=this.match(input.prompt).filter(row=>{
      // “他说开迈巴赫省油” is a story, not a request for consumption figures.
      // Never suppress an operator's custom rule or a service / identity fact.
      if(chat&&stockEntry(row)?.id==='V3')return false;
      return !defaults.some(d=>((priced&&d.id==='P1')||(purchase&&d.id==='K3'))&&row.name===d.name&&row.content===d.content);
    });
    if(!rows.length)return input;
    const base=typeof input.facts==='string'?input.facts.trim():input.facts==null?'':JSON.stringify(input.facts);
    const details=combinedFacts(rows);
    const facts=[base,details].filter(Boolean).join('\n');
    return {...input,facts};
  }
}
module.exports={ReplyKnowledge};
