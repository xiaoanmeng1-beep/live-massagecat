'use strict';
// Amounts here are integer yuan. Never compare a buyer's offer to the
// platform's purchase (dealer) price or to a range in an unplayed draft.
const {spokenSeries}=require('./quote-amount');
const digits='零一二三四五六七八九';
const digit='[0-9零〇一二两三四五六七八九]';
const number='[0-9零〇一二两三四五六七八九十百千万]+(?:[点.]'+digit+'+[万千百]?)?(?:元|块钱?)?';
const scales={万:10000,千:1000,百:100,十:10};
const buy=/入手|自己买|个人买|买入|买到|个人价|零售|买这|拿下|买的话|买价/;
const sell=/回收|收购|收车|收你|收这|正常收|收的话|能收|卖车|能卖/;
const cost=/理赔|保险赔|定损|维修费|出险|修车|改装费|过户费|首付|月供|贷款|保费|折价|扣掉|便宜|少收|少卖|少个|少给|往下减|差价/;
const adjacentUnit=/^(?:多|来|左右|余|上下)?(?:万?公里|千米|里程|年|款|月|天|[TtLl](?![a-zA-Z])|km|排量|座|手车|个油|次|度电|号油|匹|驱|轮驱动|缸|台|辆|个|挡|档|门|速|升|成|S店)/i;
// Match only words immediately qualifying this number. "跑九万" is
// mileage; "跑九万，卖家开七万" has a separate monetary amount.
const distanceBefore=/(?:里程(?:数)?|公里数?|跑|行驶|表显|实表|(?<!他|车商|卖家|车主|对方)开了)(?:了|是|才|约|大概|有|将近|不到|接近|刚过|已经|:)*$/u;
function normal(s){
  return String(s||'').normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?!\d))/g,'')
    .replace(/(?<=\d)\s+(?=\d)|(?<=[万千])\s+(?=\d+(?:\.\d+)?[万wW])/gu,',')
    .replace(/\s+/gu,'').replace(/(?<=[\d.])[wW]/g,'万');
}
function small(s){
  if(/^\d+(?:\.\d+)?$/.test(s))return Number(s);
  if(s.includes('.')){
    const [whole,fraction,extra]=s.split('.');
    return extra===undefined&&/^\d+$/.test(fraction)?small(whole)+Number('0.'+fraction):NaN;
  }
  let sum=0,prev=10000,at=0;
  for(const m of s.matchAll(/(\d*)([千百十])/g)){
    const unit=scales[m[2]];
    if(m.index!==at||unit>=prev||(!m[1]&&unit!==10))return NaN;
    sum+=Number(m[1]||1)*unit;
    prev=unit;at=m.index+m[0].length;
  }
  const rest=s.slice(at);
  if(rest&&!/^\d+$/.test(rest))return NaN;
  // 七千五 = 7500, but 七千零五 = 7005.
  return sum+Number(rest)*(prev<10000&&rest.length===1?prev/10:1);
}
function yuan(input,unit=1){
  // "三五千" and "一万二三" describe rough bands, not a single bid.
  if(/[一二两三四五六七八九]{2,}/u.test(input.split(/[.点]/)[0]))return NaN;
  const s=input.replace(/(?:元|块钱?)$/,'').replace(/[零〇一二两三四五六七八九点]/g,
    ch=>ch==='点'?'.':ch==='两'?'2':ch==='〇'?'0':String(digits.indexOf(ch)));
  let n;
  if(s.includes('万')){
    const [left,right,extra]=s.split('万');
    if(!left||extra!==undefined)return NaN;
    n=small(left)*10000+(right.length===1?Number(right)*1000:small(right));
  }else if(/^\d+\.\d+[千百]$/.test(s))n=Number(s.slice(0,-1))*scales[s.at(-1)];
  else{
    n=small(s);
    if(!/[千百]|元|块/.test(input)&&n<1000)n*=unit;
  }
  return Number.isSafeInteger(Math.round(n))&&n>0&&Math.abs(n-Math.round(n))<1e-6?Math.round(n):NaN;
}
function unitOf(s){return s.includes('万')?10000:/千/.test(s)?1000:1}
// Spoken ranges have an implied “到” in 四五千、十一二万、一万二三.
// Only expand adjacent digits in a price *answer*, never a viewer's bid,
// a decimal like 3.45万 or the mileage embedded in the same sentence.
function spokenBands(text){
  const next=(a,b)=>digits.indexOf(b==='两'?'二':b)===digits.indexOf(a==='两'?'二':a)+1;
  return text.replace(/(?<![.点\d零〇一二两三四五六七八九十百千万])([二三四五六七八九]?十)?([一二两三四五六七八])、?([二两三四五六七八九])([万千百])/gu,
    (s,tens='',a,b,unit)=>next(a,b)?tens+a+unit+'到'+tens+b+unit:s)
    .replace(/([\d一二两三四五六七八九十]+万)([一二两三四五六七八])、?([二两三四五六七八九])千?(?=块|元|左右|上下|[，,。!?]|$)/gu,
      (s,whole,a,b)=>next(a,b)?whole+a+'千到'+whole+b+'千':s);
}
function rangeOf(answer,kind,estimate=false){
  const text=spokenBands(normal(answer)),candidates=[];
  const pair=new RegExp('('+number+')(?:左右)?(?:到|至|~|～|—|–|-|之间到)('+number+')','gu');
  for(const m of text.matchAll(pair)){
    const before=text.slice(0,m.index),after=text.slice(m.index+m[0].length);
    let clause=before.split(/[，,。;；!?！？]/u).at(-1);
    if(estimate){
      if(!/[万千百元块]/u.test(m[0])||
         /(?:少|降|减|扣|优惠|砍|差额|折损|差个|让利|损失)(?:个|收|掉|价|了|约|大概|差不多|大约|在|得|:)*$/u.test(clause)||
         /^(?:的)?(?:差价|维修费|折价|折损|优惠|修车费)/u.test(after))continue;
      // “有出险的话大概收…” is a total; “维修要花…” is not.
      // Keep the price subject closest to the numbers, not an earlier
      // condition. Never let 少收 / 扣掉 become a total in this step.
      const subject=clause.match(/^.*?((?:收车价|车商收|回收价|能卖|能收|大概收|个人买价|入手价|买价|总价).*)$/u);
      if(subject&&!/少收|少卖|扣掉|差价/u.test(clause))clause=subject[1];
      if(/维修|修复费|整备费|修理|要花|花费|成本|损失|赔付|成交价|新车价|落地价|指导价|保养费/u.test(clause))continue;
    }
    if(adjacentUnit.test(after)||distanceBefore.test(clause)||cost.test(clause)||/公里数|续航|里程|预算|要价|挂牌|开价|报价单|修了|花了|再减|扣个|大概少|大概要少/.test(clause))continue;
    const opposite=kind==='buy'?sell:buy,own=kind==='buy'?buy:sell;
    if(opposite.test(clause)||(!own.test(clause)&&opposite.test(text)))continue;
    const low=yuan(m[1],unitOf(m[2])),high=yuan(m[2],unitOf(m[1]));
    if(!(low>0&&low<=high)||(!/[万千百元块]/.test(m[0])&&low<1000))continue;
    candidates.push({low,high});
  }
  return candidates.length===1?candidates[0]:null;
}
// Check the delivered utterance, not the recognition JSON. Never use its
// numbers as a platform quote. rangeOf already excludes mileage, repair
// bills, a deduction, a buyer's offer and values on the opposite side.
function estimateIssue(answer,side){
  const text=normal(answer);
  if(!text||/[{}]|^~~~|^`/u.test(text))return '返回的是字段而非口播';
  if(/(?:信息|资料)不[齐全够]|[没未]核[准实]|(?:无法|没法|不能|不好|不方便).{0,6}(?:估|报价|定价)|(?:估|报|给)不了/u.test(text)||
     /(?:补充|补一下|补个|说一下|说说|发一下|发下|再发|告诉我|发到评论|打在公屏|我需要|你没说).{0,12}(?:车名|车型|哪款|品牌|车系|配置|年款|年份|上牌|里程|公里数|车辆信息)|什么车|哪款车|哪一年[的上]/u.test(text))
    return '仍在推脱或追问资料';
  if(!/(?:大概|大约|粗算|估|参考|上下|左右|差不多|约在|大致)/u.test(text)||
     /(?:保证|肯定|一定|包收|保底|承诺|实收价|成交保证|一口价|已查到|查到的价格|平台报价)/u.test(text))
    return '没有明确是粗估参考';
  const band=rangeOf(text,side,true);
  if(!band||band.low>=band.high)return '没有有效的估价范围';
}
// A number by itself is not necessarily an offer. Keep the anchors on the
// same clause as the amount, so repair bills, a trim and a seller's ask
// can all occur in one message without reusing the wrong number.
function offerOf(input,side){
  const text=normal(input);
  let selected=null;
  for(const m of text.matchAll(new RegExp(number,'gu'))){
    const before=text.slice(0,m.index),left=before.split(/[，,。;；!?！？]/u).at(-1);
    const right=text.slice(m.index+m[0].length);
    if(adjacentUnit.test(right)||/^(?:多|几|到|至|~|—|-)/.test(right)||/[0-9零一二三四五六七八九十百千万元块](?:到|至|~|—|-)$/.test(left))continue;
    if(distanceBefore.test(left)||/(?:续航|排量|保险|理赔|维修|修车|换完|改装|出险|定损|首付|月供|电池|保养|花了|补贴|优惠|砍了|少了|便宜了|贷款)[^,，。?!！？]{0,8}$/.test(left))continue;
    const seller=/(?:收车(?:能|可以)?给|(?:你们?|这边)(?:收车)?(?:能|可以)?给|收车价|回收价|出价|给我出|给我的报价|收我|(?:车商|车贩子|他|对方|收车的)(?:只|就|最多|愿意)?(?:给|出)(?:我)?|车商出|卖给他|给我|他收|愿意收)(?:到|我|了|个|是|为|:)*$/.test(left)||/^(?:能卖|可以卖|能不能卖|卖不卖|卖吗|卖了亏|能收)/.test(right);
    const asking=/(?:要价?|喊价|开价|开到|叫价|卖我|卖家出|(?:他|车商|卖家|车主|对方)(?:开|说|报)|标价|挂的|挂牌|还到|谈到|砍到|降到|售价|车主卖|他卖|卖家卖|车商卖|报价)(?:我|个|是|了|大概|只|都|为|:)*$/.test(left);
    // "XT5 可以买吗" and "帕萨特 1.8 能入手不" aren't 5万 and 1.8万.
    if(!asking&&!seller&&!/[万千百元块]/.test(m[0])&&
        (/[a-z]$/i.test(left)||(/[\u4e00-\u9fff]$/.test(left)&&/^[012]\.\d+$/.test(m[0]))))continue;
    const buyer=asking||/^(?:包过户|包落地)?(?:入手|买|能买|能入|可以买|值得买|值得入手|以下他就不卖)/.test(right);
    const bare=/^(?:那|如果|这个价|这价|现在|再问下|价格|换成|改成|只要)*$/.test(before)
        &&/^(?:左右)?(?:包过户|包落地)?(?:呢|啊|呀|嘛|吗|吧|了|算|贵吗|贵不贵|贵不|行吗|合适吗|合不合适|值不值|值得买|能不能买|怎么样|划算吗|可以吗|[?!。，,])*$/.test(right);
    if(!seller&&!buyer&&!(side&&bare))continue;
    if(!/[万千百元块]/.test(m[0])&&!/^\d{4,}$/.test(m[0])&&!/^(?:[4-9]|\d{2,})\.\d+$/.test(m[0])&&
       !(side&&bare&&/^\d+\.\d+$/.test(m[0])&&/贵|合适|划算|值不值|这个价|这价/.test(text))&&
       (!(seller||buyer)||!/\d|十|点/.test(m[0])))continue;
    const n=yuan(m[0],10000);
    if(!n||(!/[万千百元块]/.test(m[0])&&/^(?:19|20)\d{2}$/.test(m[0])))continue;
    if(selected)return null; // multiple offers require the full question
    selected={kind:seller?'sell':buyer?'buy':side,yuan:n};
  }
  return selected;
}
function money(n){return n%100===0&&n>=10000?(n/10000)+'万':n+'元'}
const cash=n=>money(n).replace(/元$/,'块');
function band({low,high}){return money(low)+'～'+money(high)}
function compare({low,high,offer}){
  if(![low,high,offer].every(n=>Number.isSafeInteger(n)&&n>0)||high<low)return null;
  if(offer<low)return {position:'below',delta:low-offer};
  if(offer>high)return {position:'above',delta:offer-high};
  if(offer===low)return {position:'low',delta:0};
  if(offer===high)return {position:'high',delta:0};
  return {position:'inside',delta:Math.min(offer-low,high-offer)};
}
const trims=[
  [/后驱|后轮驱动/,/前驱|前轮驱动|四驱|全轮驱动/,'后驱'],
  [/前驱|前轮驱动/,/后驱|后轮驱动|四驱|全轮驱动/,'前驱'],
  [/四驱|全轮驱动/,/两驱|前驱|后驱|前轮驱动|后轮驱动/,'四驱'],
  [/两驱/,/四驱|全轮驱动/,'两驱'],
  [/手动(?!一体)|\bMT\b/i,/自动|CVT|双离合|手自一体/,'手动挡'],
  [/自动|CVT|双离合|手自一体/,/手动(?!一体)|\bMT\b/i,'自动挡'],
  [/标续|标准续航/,/长续航/,'标准续航'],[/长续航/,/标续|标准续航/,'长续航']
];
function trimInfo(raw,quote){
  const word=normal(raw).replaceAll('前轮驱动','前驱').replaceAll('后轮驱动','后驱')
    .replaceAll('全轮驱动','四驱').replaceAll('档','挡');
  if(!/^(?:对|是|没错|嗯|就|我说|我的|还是|标准|标续|手动|自动|挡|四驱|后驱|前驱|两驱|长续航|续航|高配|低配|中配|豪华|舒适|精英|旗舰|尊贵|双离合|版|[黑白蓝红银灰]色|单色|的|啊|呀|哈|[,、。!])+$/.test(word))return;
  const spec=word.replace(/我说|我的|还是|对|是|没错|嗯|就|挡|版|的|啊|呀|哈|[,、。!]/gu,'');
  if(!spec)return;
  const model=quote.car||quote.seriesName||'';
  const axes=trims.filter(([re])=>re.test(spec));
  const confirmed=axes.filter(([re])=>re.test(model)).map(([,,label])=>label).join('、')||
    (model.includes(spec)?spec:'');
  return {model,spec,conflict:axes.some(([,opposite])=>opposite.test(model)),confirmed};
}
const roleName=kind=>kind==='buy'?'个人入手价':'收车价';
// A car owner naming their target ("收车给一万六吗") is not reporting
// money someone has offered. Do not tell them to accept an imaginary offer.
function askingForBid(text){
  const s=normal(text);
  return !/他给|车商给|有人|给了|出价|卖吗|卖不卖|卖给他/.test(s)&&
    /(?:收车|你们?|这边)(?:收车)?(?:能|可以)?给(?:我|到)?[\d一二三四五六七八九十两]/.test(s)&&
    /[?吗么]|能给|能不能|行不行|可以给/.test(s);
}
function priceDetail({turn,prior,quote}){
  if(!turn||!quote||turn.id<=quote.id)return null;
  const history=prior.filter(t=>t.id>=quote.id);
  const trim=trimInfo(turn.text,quote);
  const answered=quote.spoken||history.some(t=>t.answer&&(t.id===quote.id||t.id===quote.answerId));
  if(answered){
    if(/^(?:对|是|的|嗯|哦|呢|啊|呀|哈|没错|好|[,、。!])+$/u.test(normal(turn.text)))return {skipSpeech:true};
    if(trim){
      // A configuration fragment is still part of the next turn's context.
      // Speak only when it resolves or contradicts the trim used to price.
      const repeated=history.some(t=>trimInfo(t.text,quote)?.spec===trim.spec);
      const stated=(re,s)=>s&&re.test(s)&&!/还是|或者|哪一?款|手动[和或]自动|自动[和或]手动/.test(s);
      const known=trim.confirmed&&trims.some(([re,,label])=>label===trim.confirmed&&
        history.some(t=>stated(re,t.text)||stated(re,t.answer)));
      if(repeated||!trim.conflict&&(!trim.confirmed||known))return {skipSpeech:true};
    }
  }
  const relevant=history.slice().reverse();
  const recheck=/^(?:那|这|这个价|这价|这价格|还|到底|是不是|算|买|卖|我|会不会)*(?:贵不贵|贵吗|贵么|贵不|合适吗|合不合适|值不值(?:得(?:买|卖|入手)?)?|值得买(?:吗)?|划算吗|划不划算|可以入手吗|能入手吗|能买吗|能卖吗|能不能买|能不能卖|低不低|低吗|贵了|行吗)[呀呢啊?。!]*$/.test(normal(turn.text));
  let lastBid;
  for(const t of relevant){
    if(t.resetBasis&&t.id!==quote.id)break;
    if(t.offer){lastBid=t;break;}
  }
  const bid=turn.offer?turn:recheck?lastBid:null;
  const offer=bid?.offer;
  const kind=offer?.kind||(turn.buyer?'buy':'sell');
  if(!offer&&!trim&&!turn.purchase&&!recheck)return null;
  let range;
  for(const t of relevant){
    if(t.resetBasis&&t.id!==quote.id)break;
    if(t.answer&&(t.purchase||t.id===quote.answerId||t.id===quote.id)&&t.buyer===(kind==='buy')){
      const x=rangeOf(t.answer,kind);
      if(x){range=x;break}
    }
  }
  const car=spokenSeries(quote.seriesName)||'这款车';
  const reference=range?'已播'+roleName(kind)+band(range)+'。':'';
  if(trim){
    const note=trim.conflict?'补充配置与原车型不符，原价不适用。':
      trim.confirmed?'已核实配置：'+trim.confirmed+'。':'';
    return {facts:'上次按'+(trim.model||car)+'估。'+reference+note,trim};
  }
  if(!range||turn.resetBasis)return null;
  if(!offer)return {facts:car+'，'+reference};
  const priceCheck={kind,...range,offer:offer.yuan};
  if(!compare(priceCheck))return null;
  if(kind==='sell'&&askingForBid(bid.text))priceCheck.askingForBid=true;
  const role=kind==='buy'?'卖家要价':priceCheck.askingForBid?'车主期望价':/车商/.test(bid.text)?'车商出价':'对方给车主出价';
  // Keep the two amounts and who offered what. Neither a proposed counteroffer
  // nor a buy/sell verdict is part of the valuation record.
  return {priceCheck,facts:car+'，'+reference+role+cash(offer.yuan)+'。'};
}

// Keep the existing no-news rule for bare configuration updates. A reply that
// does go on air is the model's own utterance, never a locally written verdict.
function isEmptyTrimReply(trim,raw){
  if(!trim||!raw?.trim())return false;
  return trim.conflict?!/不一样|有区别|不适用|不能|不是|重新|重估|得按|得看|没法|要换|对不上|有差别|不同/.test(raw):
    !/按.{1,30}(?:估|算|报|看)|估的|算的|算过|价|区间|预算|入手|[万千元块]|影响|另加|另减/.test(raw);
}
module.exports={offerOf,rangeOf,compare,priceDetail,trimInfo,isEmptyTrimReply,estimateIssue};
