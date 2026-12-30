'use strict';

// A correction edits the vehicle the viewer described, not the full title
// the catalogue happened to pick. E.g. "自动运动版" may have been a default.
// Keep the old registration, odometer and location; only the model ID changes.
const gear=/手自一体|手动(?:挡|档)?|自动(?:挡|档)?|双离合|(?<![a-z])(?:[4-9]?at|amt|mt|e-?cvt|dsg|dct)(?![a-z])/ig;
const drive=/前轮驱动|后轮驱动|全轮驱动|前驱|后驱|两驱|四驱|全驱|(?<![a-z])(?:awd|rwd|fwd|4wd|2wd)(?![a-z])/ig;
const range=/标准续航|长续航|超长续航|标续/g;
const engine=/(?<![\d.])[0-6]\.\d(?:[tl](?:si)?)?(?![\d.]|\s*[万w元块千百折])/ig;
const grade=/(?<!\d)\d{3}(?:tsi|turbo|tfsi|thp)(?![a-z])/ig;
const gradeWords=/顶配|高配|低配|中配|丐版/g;
const normal=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const alias={mt:'手动',rwd:'后驱',fwd:'前驱',awd:'四驱','4wd':'四驱','2wd':'两驱',
  '后轮驱动':'后驱','前轮驱动':'前驱','全轮驱动':'四驱','全驱':'四驱','标续':'标准续航'};
const spoken={自动:'自动挡',手动:'手动挡'};
const trimCues=/挡|档|驱|手动|自动|双离合|标续|续航|排量|配|版|型|[a-z]|[1-6]\.\d/i;
function statement(raw){
  let msg=normal(raw);
  if(!msg||msg.length>66||/如果|要是|假如|假设|换成|改成|或者|还是|相比|比较|哪种|哪个|哪款|怎么选|是不是|怎么样|如何|有区别|多钱差价|比.{0,8}贵|油耗|改装/.test(msg))return '';
  // "不是自动，是手动" and "是手动的，不是自动" assert the same fact.
  if(/^不是|^我(?:的|这台)?不是/.test(msg)){
    const m=msg.match(/不是.+?(?:[,。;、]?(?:而是|是)|[,。;、])(.+)/);
    if(!m)return '';
    msg=m[1];
  }else msg=msg.replace(/[,。;、]?不是.+$/,'');
  // The rest of a compound message is still passed, unedited, to the
  // appropriate buy/damage handler after the new quote has been fetched.
  msg=msg.replace(/[,。;](?=(?:那|不过|还有|但是)?(?:车商|卖家|他开|他要|他给|气囊|换了|换过|出险|有事故|右前|左前|维修|事故|泡水|理赔|跑了|报价|按这个|能卖|能买|能收|能值|还值|要价|买入|多少钱|给我再报|\d+(?:\.\d+)?万(?!公里))).*$/u,'')
    .replace(/(?<=版|挡|档|[tTlL]|型|手动|自动|的)(?:气囊|有事故|换过|出险|开价?|要价|卖家|车商|多少能卖|多少能买).*$/u,'');
  return msg.replace(/^(?:(?:说错了|搞错了|打错了|看错了|更正一下|刚才|你报错了|你看错了|我说|我是|我这[台个辆款]|我买的|我要买的|我要的|卖家说|车主说|我的是|我的|这个|这[台辆个款]|车子|车|是|的|其实|对|嗯|哦|啊|[,。!、]))+/u,'')
    .replace(/(?:[,。!、]?(?:那|这车|这样|大概|重新|还|再|能|可以|得|应该|要|卖|收|买|值)*(?:多少钱|什么价|多少|估一下|估个价|报个价|报一下|算一下|怎么卖|能值多少)[啊呢呀吗?。!]*)$/u,'')
    .replace(/[，,。!、]/g,'').replace(/(?:这款|那个|的|啊|呀|哈|呢|吧|哦|啦)+$/u,'');
}
// Restating the same series in “我这台宝来是手动的” must not cause
// the missing year to turn into this year's newest model.
function repeatsSeries(text,series){
  const key=normal(series).split('[')[0];
  const s=normal(text);
  return !!key&&s.includes(key)&&/^(?:我这|我说|我的|这台|这辆|这个|不是|你报错|你看错|说错|搞错)/.test(s)&&
    trimCues.test(s.replace(key,''))&&!/(?:\d|[零一二三四五六七八九])(?:年|款)|公里|里程|上牌/.test(s);
}
// No catalogue selection exists yet. Only edit one explicit specification
// on the viewer's own unsuccessful request. Never turn a price, question,
// or another car with a similar badge into a correction.
function correctedDetail(need,text){
  if(need?.code!=='NO_TRIM'||!need.text||need.seriesOptions)return;
  const typed=text.normalize('NFKC'),next=normal(typed),original=need.text.normalize('NFKC');
  const same=s=>normal(s).replace(/(?<=[a-z])-(?=\d)/g,'');
  const fragment=next.replace(/^(?:说错了|打错了|更正一下)?[，,]?(?:我说的是|我的是|排量是|是)?/u,'')
    .replace(/(?:的|啊|呀|呢|。|!)+$/u,'');
  for(const axis of [engine,gear,drive,range,grade]){
    const old=[...original.matchAll(axis)],now=[...typed.matchAll(axis)];
    if(old.length!==1||now.length!==1)continue;
    const updated=now[0][0],token=normal(updated);
    if(token===normal(old[0][0]))continue;
    if(axis===engine&&!/[tl]/i.test(token))continue;
    const description=original.replace(axis,updated);
    if(fragment===token)return description;
    if(same(description)===same(typed))return text;
  }
}
function makeReselect(db,parse,{trimLabels,matchTrimVariant,gearboxType,matchesEngine,extractMileage}){
  let byId,editions;
  return function reselect(event,topic){
    if(!topic?.input?.modelId||!topic.vehicleHint||!topic.text)return;
    const same=repeatsSeries(event.text,topic.vehicleHint);
    const raw=same?normal(event.text).replace(normal(topic.vehicleHint).split('[')[0],''):normal(event.text);
    const distance=/(?:公里|千米|里程|跑了|km)/.test(raw)&&!/续航/.test(raw)?extractMileage(raw):null;
    const mileage=distance&&!distance.defaulted?distance.value:topic.input.mileage;
    let msg=statement(distance&&!distance.defaulted?distance.rest:raw);
    if(!msg||msg.length>32||!trimCues.test(msg)&&msg.length<2)return;
    // Avoid queries for ordinary chat, especially while the user is giving a price.
    if(/[?]|多少钱|合适|能买吗|公里|年份|年款|要价|开价|万块|理赔/.test(msg))return;
    byId??=db.prepare('SELECT m.category,m.brand_id,m.series_id,m.name,m.year,b.name brandName,s.name series FROM models m '+
      'JOIN series s ON m.category=s.category AND m.brand_id=s.brand_id AND m.series_id=s.id '+
      'JOIN brands b ON m.category=b.category AND m.brand_id=b.id WHERE m.id=?');
    const old=byId.get(topic.input.modelId);if(!old)return;
    if(same&&old.brandName)msg=msg.replace(normal(old.brandName),'').replace(/^是/,'');
    // Only resolve a short badge when the previous trim carries this
    // exact suffix. The selected catalogue row must still prove it below.
    const badge=old.name.match(/\d{3}(tsi|turbo|tfsi|thp)(?![a-z])/i);
    if(badge)msg=msg.replace(/^([1-9]\d{2})(?=$|\p{Script=Han})/u,(_,n)=>n+badge[1].toLowerCase());
    const axes=[];
    let description=topic.description||topic.text;
    const consume=(pattern,convert,match)=>{
      const tokens=msg.match(pattern);
      if(!tokens)return;
      const values=[...new Set(tokens.map(convert))];if(values.length!==1)return;
      const value=values[0];
      msg=msg.replace(pattern,'');
      axes.push({value,match:row=>match(row,value)});
      description=description.replace(pattern,' ');
    };
    const canonical=token=>alias[token]||token.replace(/[挡档]/g,'');
    consume(gear,canonical,(row,value)=>value==='手动'?gearboxType(row.name)==='mt':matchTrimVariant(row,value));
    consume(drive,canonical,(row,value)=>value==='前驱'?/前驱|前轮驱动|fwd/i.test(row.name):matchTrimVariant(row,value));
    // Short “标续后驱” is not evidence to discard a confirmed rear-drive
    // trim whose title makes no explicit range claim.
    if(axes.length&&axes.every(a=>a.match(old))&&!/长续航/.test(old.name))msg=msg.replace(/标准续航|标续/g,'');
    consume(range,canonical,(row,value)=>value==='长续航'?/(?<!超)长续航/.test(row.name):row.name.includes(value));
    consume(grade,t=>t,(row,value)=>normal(row.name).includes(value));
    // A price like "那1.5呢" is not an engine correction.
    if(/排量|\d\.\d[tl]/i.test(msg)||axes.length||/(?:是|车|说的)\s*[1-6]\.\d(?:的|排量|$)/.test(event.text)){
      msg=msg.replace(/排量(?:是)?/g,'');
      consume(engine,t=>t,(row,value)=>matchesEngine(row,{name:old.series,brandName:old.brandName},value));
    }
    const gradeLabel=msg.match(gradeWords)?.[0];
    if(gradeLabel){
      msg=msg.replace(gradeWords,'');description=description.replace(gradeWords,' ');
    }
    msg=msg.replace(/[的]/g,'').replace(/(?:版本|版|型)$/,'');

    if(msg){
      if(msg==='标准'&&axes.length)msg='';
      else{
        if(!/^[\p{Script=Han}a-z0-9]{2,10}$/u.test(msg))return;
        editions??=db.prepare('SELECT name FROM models WHERE category=? AND brand_id=? AND series_id=?');
        const family=editions.all(old.category,old.brand_id,old.series_id);
        const labels=[...new Set(family.flatMap(m=>trimLabels(m.name.replace(drive,' '),normal(topic.vehicleHint))))].sort((a,b)=>b.length-a.length);
        if(!labels.includes(msg)||/^(?:标准|基础|升级|经典|普通|原版|新款)$/.test(msg)&&!/[型版]/.test(event.text))return;
        for(const word of labels)if(description.includes(word)&&!normal(topic.vehicleHint).includes(word))
          description=description.replaceAll(word+'版',' ').replaceAll(word+'型',' ').replaceAll(word,' ');
        axes.push({value:msg,match:row=>normal(row.name).includes(msg)});
      }
    }
    if(!axes.length&&!gradeLabel)return;
    if(!gradeLabel&&axes.every(a=>a.match(old)))return;
    if(axes.length===1&&axes[0].value==='标准续航'&&!/长续航/.test(old.name))return;
    const values=axes.map(a=>a.value);
    if(gradeLabel)values.push(gradeLabel);

    const text=(description.trim()+'，'+values.join(' ')).replace(/\s+/gu,' ');
    const parsed=parse({...event,text});
    // Validate against the actual catalogue row; the ordinary first-pass
    // parser is allowed to use a default, but that is not a verified correction.
    const next=parsed?.ok?byId.get(parsed.job.input.modelId):null;
    if(!next||next.category!==old.category||next.brand_id!==old.brand_id||next.series_id!==old.series_id||
       !axes.every(a=>a.match(next))){
      // No supported alternate: ask only for the trim, never reuse the old price.
      return {ok:false,code:'NO_TRIM',reason:'更正的配置与这款车的目录不符',detailText:text,trimMismatch:true};
    }
    if(parsed.job.input.modelId===topic.input.modelId)return;
    const label=values.map(v=>{
      if(spoken[v])return spoken[v];
      const suffix=next.name.split(v)[1]?.match(/^[型版]/u)?.[0];
      return v.toUpperCase()+(suffix||'');
    }).join('');
    const job=parsed.job;
    job.input={...topic.input,modelId:job.input.modelId,mileage};
    job.city=topic.city||job.city;job.province=topic.province||job.province;
    job.reason='观众更正为'+label+'，按原上牌时间和城市、'+mileage+'万公里重新估价；'+job.reason;
    return {...parsed,corrected:{label,description:text}};
  };
}
module.exports={makeReselect,repeatsSeries,correctedDetail};
