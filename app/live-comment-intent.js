'use strict';
const {maskInspectionGrades}=require('./valuation-facts');
// Shared local classifier extracted from the reviewed offline-rules-v4.
// No database writes, network calls, model calls or reply generation.
function createCommentClassifier({catalog=[],places=[],seriesAliases=require('./vehicle-aliases.json').seriesAliases}={}) {
const norm=s=>String(s).normalize('NFKC').toLowerCase().replace(/[\s·]/gu,'');
const aliases=new Set();
for(const row of catalog){
 for(let name of row.name.split(/[\[\]，,、]/u)){
  name=norm(name.replace(/\([^)]*\)/g,'').replace(/新能源$/u,''));
  if(name.length>=2)aliases.add(name);
  const brand=norm(row.brand);if(name.startsWith(brand)&&name.length-brand.length>=2)aliases.add(name.slice(brand.length));
 }
}
for(const a of seriesAliases)for(const n of a.names)aliases.add(norm(n));
const brandNames=[...new Set(catalog.map(r=>norm(r.brand)))];
const words=[...aliases].filter(x=>!/^\d+$/u.test(x)).sort((a,b)=>b.length-a.length);
function vehicle(t){
 return words.find(k=>{
  let at=t.indexOf(k);while(at>=0){const pre=t.slice(Math.max(0,at-1),at),next=t.slice(at+k.length,at+k.length+1);
   if(!/^[a-z0-9]/.test(k)||(!/[a-z]/.test(pre)&&!/[a-z]/.test(next)))return true;
   at=t.indexOf(k,at+1);
  }return false;
 })||'';
}
const place=new Set();
for(const name of places){place.add(norm(name));place.add(norm(name).replace(/(?:省|市|自治区|特别行政区)$/u,''));}
const RE={
 year:/(?:19|20)\d{2}|\d{2}(?:年|款)|[一二两零〇三四五六七八九十]{2,4}年|(?:^|[\u3400-\u9fff])(?:0\d|1\d|2[0-6])(?=[a-z\u3400-\u9fff])/u,
 mileage:/公里|千米|\d+(?:\.\d+)?[w万](?:公里)?|跑了|行驶|实表|里程/u,
 valueAsk:/多少(?:钱|米|收|出|能|入|合适)?|多钱|多钱收|什么价|啥价|几多|值几|卖几|估价|报价|评估|估一下|报一下|什么行情|啥行情|能值|还能值|能卖到|卖得|能到多少|值废铁价/u,
 consult:/选哪个|哪个好|怎么选|选哪|选啥|推荐|值得(?:买|入手)|值不值|(?:可以|能|建议|值得)买(?:吗|不|么)|(?:建议)?入手(?:吗|不|合适)|贵(?:不贵|不|吗|么)|便宜(?:吗|不)|(?:合适|划算|合理)(?:吗|不)|怎么样|咋样|好不好|好开|好用|烧机油|油耗|费油|省油|保养|后期|毛病|耐用|维修费|修车费|质保|保值率|调表|怎么.*(?:检测|过户|付款|联系|卖车|买车)|需要过户|(?:收|要)(?:上门费|中介费|服务费)|收费|上门|联系|私信|微信|电话|你们.*(?:哪里|哪儿|在哪|怎么收)|店在哪|哪里收车|外地收|全国收|补贴|置换补贴|合同|报废.*(?:合适|卖|多少钱|多少)|多少.*报废|[\d一二三四五六七八九十]+万.*能拿下/u,
 correction:/刚才|上(?:一)?条|我说的是|不是.{0,12}(?:是|而是)|说错|打错|听错|看错|没听清|没听到|再说(?:一|说|下)|重新说|为什么.*(?:低|高)|怎么.*(?:低|高)|这么低|那么低|比.{0,10}(?:贵|便宜)|没换这个|要是不|就是这台|还是那台|这(?:个|台|辆)?(?:价格|价钱)|你说的|你说.*吗|我的怎么|刚刚|多少能拿下/u,
 service:/怎么联系|在哪里|哪儿|哪的|哪里的|店在哪|收(?:不收|车吗)|回收不|(?:能|可以|还|要)收(?:吗|么)|卖给你|有车卖|有台车出售|评估还是|评估车还是|老车不评估|请.*评估/u,
 fragment:/追尾|大修|更换|维修记录|钣金|有事故|泡水|原版|原漆|补过?漆|喷过?漆|换过|换了|修过|修了|没爆|气囊|出险|一大套|梁柱|前面|车况|精品|手动|自动|双离合|四驱|两驱|二驱|豪华|舒适|精英|尊贵|尊享|旗舰|领先|高配|低配|中配|标续|长轴|短轴|进口|天窗|后桥|座椅|一手|保养|改装|车衣|[白黑银灰棕橙蓝红金]色|[白黑银灰棕橙蓝红金](?:外|内|立)|我在|车在|我自己|这台|这辆|这车/u,
 event:/^(?:为主播点赞了|.*来了|.*关注了主播)$/u,
 reaction:/^(?:好的?|好吧|行|行吧|是的|对|嗯|是|在|ok+|谢谢.*|感谢.*|多谢.*|你好.*|辛苦.*|已关注|点了|点过了|我关注你了|哈哈.*|[\p{P}\p{S}]+)$/iu,
};
// A price offered for a particular car is a valuation request, not a
// general purchase recommendation. Don't treat a mileage or trim as a bid.
function asksAboutOffer(text){
 // Keep the quoted price separate from displacement, odometer, model year
 // and repair costs. These transformations are not sent to the viewer or AI.
 const t=text.replace(/(?:维修费|维修记录|修车费|保养费|理赔|出险|定损|换件费|保险费?)(?:金额|花了|了|是|:|为)*\d+(?:\.\d+)?(?:万|w|千|元|块)?\d*/gu,'')
   .replace(/(?<![\d.])(?:19|20)\d\d(?=年|款)/gu,'')
   .replace(/(\d{1,3}),(\d{3})(?=元|块|贵|便宜|合适|能入|能买)/gu,'$1$2')
   .replace(/(\d+(?:\.\d+)?)k(?=[,。]?能(?:不能)?(?:入|买|要))/gu,'$1千')
   .replace(/([一二两三四五六七八九十\d]+)个(?=多|贵|划算|合适|值不值|值得买|能买|可以买|研究得)/gu,'$1万')
   .replace(/([一二两三四五六七八九十]+万)几(?=能买|能入)/gu,'$1')
   .replace(/([0-9一二两三四五六七八九十万千元块w])[,。]?(?:能不能入(?:手)?|能入买?|能要)(?!手|多|几|价)/gu,'$1能入手')
   .replace(/([\d万千元块w])(?:是不是|会不会)?太?(?:高了|贵了|便宜了)/gu,'$1贵')
   .replace(/([万w])大$/u,'$1多');
 const amount=/(?:\d+(?:\.\d+)?(?:万|w|千|元|块)\d*|[一二两三四五六七八九十]+[万千][一二三四五六七八九千百]*|\d+\.\d+|\d{4,6})(?:多|左右|块钱?|元|人民币)?[,，]?(?:(?:买|入手|拿下|买入|买来|买的|收了|收的|买到|买了)(?:算|会不会|价)?|这个价)?(?:贵|便宜|合适|合不合适|值不值|值吗|划算|划不划算|合理|能买|能不能买|可以买|能入手|可以入手|值得买|值得入手|能买吗|可以吗|亏不亏)/u;
 // Transfer / all-in terms describe a price, not a separate question.
 // Normalize only for intent matching. The parser still sees the original
 // mileage, price, vehicle and the viewer's own words.
 const offered=t.replace(/(\d+(?:\.\d+)?)个(?=贵|划算|合适|值不值|值得买|能买|可以买)/gu,'$1万')
   .replace(/([0-9万千元块w])还(?=值得买|值得入手|划算|合适)/gu,'$1')
   .replace(/([0-9万千元块w])[,，。;；]?(?:(?:包(?:含)?|含|带|不包|不含)过户(?:费)?|包牌|全包|落地(?:价)?|到手价|一口价|包提档|包上牌)[,，。;；]?/gu,'$1')
   .replace(/([0-9万元块w])[,，。;；]?(?:值不值得|值不值)(?:入手|买)/gu,'$1值得入手');
 const asking=/(?:商家|车主|车商|卖家)(?:才|只)?卖(?:了)?(?:\d+(?:\.\d+)?[万w千]|[一二两三四五六七八九十]+万)/u.test(offered)
   ||/(?:\d{4,6}(?:块|元)?|\d+(?:\.\d+)?[万w]\d*|[一二两三四五六七八九十]+万[一二两三四五六七八九]?)(?:以下|再少)(?:他|她|车主|卖家|车商)(?:就|都)?不卖/u.test(offered)
   ||/(?:车商|车主|卖家|对方|他|她)(?:那边)?(?:开价|报价|要价?|喊价|卖我)(?:是|我|大概)?[:：]?(?:\d+(?:\.\d+)?|[一二两三四五六七八九十]+[万千])/u.test(offered)
   ||/(?:要价|开价|卖家要|售价|喊价|卖我|要)(?:是|大概|:)?(?:\d{4,6}|\d+(?:\.\d+)?(?:万|w|千|元|块)|[一二两三四五六七八九十]+万)(?![\d年月款]|(?:多|左右)?(?:公里|千米|km))/u.test(offered)
   ||/(?:要价|开价|售价|喊价)[:为]?\d+\.\d+/u.test(offered);
 if(!asking&&!/[万千元块w]/u.test(t)&&/[\u3400-\u9fff][1-3]\.\d(?:能入手|能买吗)/u.test(t)
   &&!/(?:公里|千米|要|价|卖|收|给|出|花)[1-3]\.\d/u.test(t))return false;
 // A separate question following an explicit offer still needs the car's
 // reference price. A repair bill or running cost alone isn't an offer.
 if(amount.test(offered)&&/(?:可以吗|合适吗|贵吗|值不值|能入手|能买(?:吗|不)).{0,12}(?:烧机油|油耗|通病|毛病|故障)/u.test(t))return true;
 return (amount.test(offered)||asking)&&!/(?:怎么选|哪个好|选哪个|烧机油|油耗|通病|毛病|推荐哪|故障|维修成本)/u.test(t);
}
// "报废能给多少钱" asks about the recycler, not a trade-in quote.
// A concrete car plus a choice between selling and scrapping needs both.
function comparesScrap(text){
 const s=text.replace(/[\p{P}\s]/gu,'');
 const sale='(?:卖(?:车|掉|了|出去)?|出手|当二手车出|转手)';
 return new RegExp('(?:报废.{0,9}(?:还是|或是|或者|和|跟|比|不如).{0,8}'+sale+'|'+sale+'.{0,9}(?:还是|或是|或者|和|跟|比|不如).{0,8}报废)','u').test(s);
}
function asksPurchasePrice(text){
 const s=text.replace(/[\p{P}\s]/gu,'').replace(/多少(钱|万|米)?可入手/gu,'多少$1可以入手');
 if(/(?:当年|当时|以前|新车).{0,6}(?:买|入手).*多少钱|(?:买|入手).*(?:能卖|能收|还能值|想卖|收车价)|买了.*卖|买回来.*卖|卖掉/u.test(s))return false;
 if(/多少[,。]?(?:能|可以)整吗|多少(?:钱|万|米|个)?(?:能|可以|才|比较)?(?:入(?!口|户|库)|干合适|买来)|(?:能买|买不买|能买吗|能入手|值得买).{0,6}(?:价格|车价)(?:大概|一般|要)?多少/u.test(s))return true;
 if(/(?:多少钱|多钱|几万|什么价|啥价|多少)(?:左右|大概|才|能|可以){0,3}买(?:得?到|得?下|这[台辆个款]|一[台辆个款]|合适|划算|比较|二手|啊|呀|呢|吗|么|主播|$)/u.test(s))return true;
 if(/(?:多少钱|多少万|几个)(?:能要|能接|能收下|可以要)(?:啊|呀|呢|吗|么|主播)*$/u.test(s))return true;
 return /(?:多少(?:钱|万|米|个)?|多钱|什么价(?:格)?|啥价(?:格)?|几万|几个)(?:左右|大概|比较|才|合适|适合|值得|能|可以|拿来){0,3}(?:入手|买到|买下|买回|买一|拿下|买[啊呀呢吗么]?$)|(?:入手|买|拿下).{0,10}(?:多少钱|多钱|什么价|啥价|多少万|多少合适|几万|多少能|预算多少)|(?:入手|零售|买车|到手)价(?:格)?(?:多少|大概|几|呢|是|$)/u.test(s);
}
function classify(r){
 const t=norm(r.text),plain=t.replace(/[\p{P}\p{S}]/gu,'');
 const vehicleText=maskInspectionGrades(t);
 const v=r.series||vehicle(vehicleText),brand=brandNames.find(x=>x.length>1&&vehicleText.includes(x));
 // “保险赔了2万” isn't a 20,000 km odometer reading. Without a car this
 // otherwise sends a repair question to the missing-model quote path.
 const distanceText=t.replace(/(?:保险赔|理赔|出险|赔付|赔款|赔了|定损|维修费|修车费|要|卖|收|花了?)(?:金额|了|是|有|为|共|大概|将近|[:：])*\d+(?:\.\d+)?[万w](?!(?:多|左右|上下|来)?(?:公里|千米|km))/gu,'');
 const y=RE.year.test(t),m=RE.mileage.test(distanceText)||/\d+(?:\.\d+)?km/u.test(t),price=RE.valueAsk.test(t);
 // Maintenance history is a vehicle attribute, not necessarily a maintenance question.
 const consultText=t.replace(/(?:全程|全是|一直|按时|正常|定期)(?:4s店?|四s店|在4s店)?保养/giu,'')
   .replace(/(?:维修费用?|修车费)(?=(?:花了|一共|大概|是)?[零一二三四五六七八九十几两\d])/gu,'');
 const consult=RE.consult.test(consultText)||/砍(?:吗|不)|能不能砍|好出不|便宜了(?:吗|么)|可以过户|能不能买|贵了(?:吗|么)|亏这么多|亏不亏|值不值得|买.{0,8}合不合适|要不要买|买亏|划不划算|入手.{0,8}贵|建议入手|能不能干|淘汰了?吗|可以要吗|可以吗\d+左右/u.test(t);
 const correction=RE.correction.test(t.replace(/刚刚(?=整备|维修|保养|上牌)/gu,''));
 const flags=[];
 if(/来了|为主播点赞了|关注了主播/.test(t))flags.push('含采集事件文字；原文完整保留');
 const metadata={vehicleHint:v||brand||'',hasWrittenYear:y,hasWrittenMileage:m,parserMatched:r.parserMatched,parserCode:r.parserCode};
 const answer=(category,reason,certainty='明确',extra=[])=>({id:r.id,text:r.text,category,categoryName:['','估价','普通咨询或其他','疑似补充追问'][category],reason,certainty,needsContext:category===3||extra.some(n=>n.includes('需车型或前文')),review:certainty!=='明确'||flags.length>0||extra.length>0,notes:[...flags,...extra],evidence:metadata});
 if(/(?:估价|报价|车辆信息).*(?:示例|越详细|参考价值|越可靠)|(?:路过的家人|欢迎来到|关注关注主播|想了解自己的车值多少吗)|身份测试/u.test(t))return answer(2,'介绍、宣传或测试性文案，不是本人发起估价','明确',['历史采集文本类型待业务确认；未删除']);
 if(/评估还是|评估车还是|老车不评估/u.test(t)||
    /^(?:主播|老板)?(?:19|20)?\d{2}年的?(?:老?车)?[也还都]*(?:可不可以|能不能|可以|能)?(?:看|收|估|估价|评估)(?:吗|嘛|不|么|呀|啊|呢)*$/u.test(plain))
   return {...answer(2,'询问业务是否收车或提供估价','明确'),serviceOnly:true};
 if(RE.event.test(t)&&!v&&!y)return answer(2,'点赞或进场事件记录，不是车辆估价','明确',['历史数据混入事件；未删除']);
 if(RE.reaction.test(plain)&&!price&&!v&&!y&&!m)return answer(2,'问候、感谢或互动回应',/^[\p{P}\p{S}]+$/u.test(t)?'待复核':'明确');
 if(/^(?:主播|老板)?(?:19|20)?\d{2}[年款]的?\d{3}(?:[?？。]|多少钱|什么价)?$/u.test(t))
   return answer(1,'年份加数字型号，车型需核对');
 if(price&&v&&/(?:[0零一二12]几|[\u0304￣＿_][一二三四五六七八九零〇])年/u.test(t))
   return {...answer(1,'车型询价但具体年份未写清'),unclearYear:true};
 const strongBackref=/刚才|上(?:一)?条|我说的是|不是.{0,12}(?:是|而是)|说错|打错|听错|看错|没听清|没听到|再说(?:一|说|下)|重新说|你说的|你说.*吗|刚刚.*(?:说|问|报|那台)/u.test(t);
 if(r.parserMatched&&comparesScrap(t))return {...answer(1,'卖车与报废比较，先估收车价'),saleVsScrap:true};
 if(r.vehicleComparison)return {...answer(2,'多车比较，直接回答选择问题，不单报其中一辆'),vehicleComparison:true};
 if(r.familyIncomplete&&!consult&&(price||y||m||r.badgeOnly))return answer(1,'有车型代号，车系待核对');
 // "刚才没听见" is a courtesy aside when a self-contained valuation
 // precedes it. A bare repeat request or a correction still needs context.
 const missedPrice=r.parserMatched&&(y||m)&&price&&!consult&&/没听(?:清|到|见)|没听上/u.test(t);
 if((strongBackref&&!missedPrice)||(correction&&!(v&&(y||m))))return answer(3,'明确回指、纠正或评价上一轮内容','需上下文');
 if(/买什么(?:车|suv|轿车|越野|二手)|买哪款|推荐(?:什么|一[辆台款])|什么车好/u.test(t))
   return answer(2,'问选车推荐，不是报车估价');
 if(/(?:实际|纯电|真实)续航|续航.{0,15}(?:满意|满足|跑多远|能跑|实测|打折|能有)/u.test(t)
    &&!/(?:卖|收|值|价|买|入手|几万|多少钱)/u.test(t))
   return {...answer(3,'讨论续航，不是报车估价','需上下文'),background:true};
 if(/劝劝?我|帮我拿个?主意|给(?:我|点)(?:点|个)?建议|试驾.*(?:纠结|冲动|心动|喜欢|感觉|想买)/u.test(t))
   return answer(2,'在请主播给购买意见，不是要估车');
 if(!price&&/^(?:那|其实|主要是)?我(?:自己)?(?:现在|目前|之前)(?:开|用|骑)的/u.test(t)&&!m&&!y)
   return {...answer(3,'补充自己正在用的车，未要求估价','需上下文'),background:true};
 if(/(?:加|用|烧|喝|能不能加)(?:几号|什么(?:型号的?)?|9[0258]#?号?)(?:的?汽?油|汽油|燃油|[吗么不？?])|(?:9[0258]#?号?|几号)(?:的?汽?油|汽油)(?:能|可以|行|加|吗|么)/u.test(t))
   return answer(2,'问加油标号，不是问车价');
 // An asking price can be separated from the judgment by mileage or
 // other vehicle details. A year and mileage alone are not such a cue.
 if(y&&m&&(
   (/(?:价格|价钱|价位)(?:咋样|怎么样|合适|合不合适|贵|划算|合理)/u.test(t)&&
     /(?:卖给我|能买|入手|买下|对方|要价|开价|标价|\d+(?:\.\d+)?(?:万|w|元|块|个)(?!多?(?:公里|千米|km)))/u.test(t)&&
     !/(?:维修|保养|配件|修车|换件)(?:的)?(?:价格|价钱|价位)/u.test(t))||
   /(?:公里|千米|km)[,。]?\d{1,3}(?:\.\d+)?(?:能买|能入手|可以买|可以入手)/u.test(t)||
   /\d+(?:\.\d+)?个[,。]?\d+(?:\.\d+)?(?:万|w)?(?:公里|千米|km)[,。]?(?:怎么样|咋样|合适)/u.test(t)))
   return {...answer(1,'报价和疑问之间夹有车辆信息，先估价再判断是否合适'),purchase:true};
 // When the viewer supplies a bid, get a reference price before answering
 // whether to sell or negotiate. Don't price a repair or a vague complaint.
 if(y&&m&&!/(?:维修|保养|配件|修车|换件|贷款|保险)(?:费|报价|价格)?[,:]?\d/u.test(t)){
   if(/(?:车商|车贩子|收车的)(?:那边)?(?:给|出)(?:我|价|了)*\d+(?:\.\d+)?(?:万|w|块|元)?[,。]?(?:卖了)?(?:亏(?:这么多|不亏|吗)|合适|划算)/u.test(t))
     return {...answer(1,'车商给出收车价，先估价再判断是否合适'),saleOffer:true};
   if(/(?:\d+(?:\.\d+)?(?:万|w|元|块)|\d+\.\d+)(?:这个价(?:格)?|这价)?[,。]?(?:还)?(?:能不能|能|可以|可不可以)(?:再)?砍/u.test(t))
     return {...answer(1,'买家给出要价，先估价再判断议价空间'),purchase:true};
 }
 if(asksAboutOffer(t)){
   if(/我(?:想|打算|准备)?卖|我(?:的|这台)车.{0,8}(?:卖|能收)|收我的|卖给|收车价|(?:车商|车贩子|你们)(?:收|给|出价)|报废/u.test(t))
     return answer(r.parserMatched?1:3,'卖方询问收车出价');
   return {...answer(r.parserMatched?1:3,r.parserMatched?'买家给出要价，先估价再判断贵不贵':'对照同车前文判断买入要价'),purchase:true};
 }
 if(asksPurchasePrice(t)||(/买的话.{0,5}多少钱/u.test(t))||
    (r.parserMatched&&/想入手一[辆台]/u.test(t)&&!consult)){
   const car=r.parserMatched||!!(v||brand||y);
   return {...answer(car?1:3,car?'问买入预算，先估收车价再估入手区间':'追问这台车的入手价'),purchase:true};
 }
 // A complete choice/advice question is not a quote just because the parser
 // can match its vehicle. Bare "能入手吗" still depends on the missing subject.
 // Separate a maintenance question from an explicit request to sell a
 // vehicle with that problem. "多少钱换" alone isn't a vehicle price.
 const serviceItem=/(?:机油|变速箱油|正时皮带|正时链条|刹车油|刹车片|防冻液|火花塞)/u.test(t);
 if(serviceItem&&(v||brand||y||m)&&/(?:能卖|能收|能值|还值|收车价|卖价|估价|报价)(?:到|个|大概)?(?:多少|几万|几个|多钱)|(?:帮我|给我)估(?:个价|一下)/u.test(t))
   return answer(1,'说明用车状况并明确问车辆价格');
 if(serviceItem&&/(?:多久|多长时间|多少公里|什么时候|多少钱)(?:需要|要|才|可以)?换|(?:需要|要不要|有必要|用不用|该不该|能不能)换|(?:换|用|加)(?:什么|哪个|哪种|啥|几号)/u.test(t))
   return answer(2,'咨询保养用料或更换周期，不是问车价');
 if(consult){
  if(r.parserMatched&&/(?:怎么样|咋样|好不好)[,。?]*(?:大概|现在|还值|值)?多少钱/u.test(t))
    return answer(1,'询问具体车辆的价格');
  if(!v&&!brand&&!y&&/^(?:那|这|这个|这车|这台车)?(?:\d+(?:\.\d+)?[万块元]?)?(?:能入手吗|能不能买|值得买吗|贵吗|贵不贵|不贵吗|能买吗|合适吗|合不合适|不止吧|多少合适|入手贵吗|买贵了吗)[?？!！。]*$/u.test(t))return answer(3,'省略车辆或价格的判断追问','需上下文');
  return answer(2,'在问选择、值不值得买、业务或用车问题',price?'待复核':'明确',price?['混合意图：咨询中也有询价，需确认主要诉求']:[]);
 }
 if(RE.service.test(t)&&!price)return answer(2,'收车、联系、地点或业务咨询','明确');
 if(/^(?:0\d|1\d|2[0-6])[a-z]{1,3}(?:\d{1,3}(?:max|pro|ultra|air|plus)|(?:豪华|尊贵|时尚|运动|舒适)).{0,16}$/u.test(t)||
    /^(?:0\d|1\d|2[0-6])\s+[a-z]{1,3}\d{1,3}(?:\s|[,，]).*(?:原漆|原版|公里|补漆)/iu.test(String(r.text).trim()))
   return {...answer(1,'年份、车型代号和配置描述，按目录确认车型','推测'),unresolvedVehicle:true};
 if(price){
  if(v||brand||y||m)return answer(1,'询问车价或市场价格，资料缺少也仍是估价','明确',!v?['车型线索不完整，分类不代表可以直接出价']:[]);
  if(/评估一台车|帮.*评估|报价|估价|估一下|我要卖|有台车/u.test(t))return answer(1,'明确提出估价请求，尚未报齐车辆资料','明确',['需车型或前文']);
  if(/报废/u.test(t))return answer(2,'询问报废回收价格，不是车辆估价接口','明确');
  return answer(3,'只问金额或沿用省略的车辆对象','需上下文');
 }
 if(v&&/呢[?？。]*$/u.test(t)&&!y&&!m)return answer(3,'另提车型但省略问题，可能承接上轮比较或问价','需上下文');
 if(y&&/\d+(?:\.\d+)?(?:万|块|元)?(?:可以买|可以吗|能买|能买吗|入手|够不够)/u.test(t))return answer(2,'报出具体价格并询问购买是否合适','待复核');
 if(v||brand){
  // Restrict catalog evidence to descriptive comments, not arbitrary prose.
  if((y||m)&&!/(?:感觉|因为|以前|当年|别人都|哈哈|开到|车轱辘|撵上|不是命)/u.test(t))return answer(1,'报车型和年份／里程，按估价直播场景理解','推测');
  if(r.parserMatched&&t.length<=40&&!/(?:想买|入手|选择|建议|我选了|贵|卖给你|要不要|可以吗|还能|不收|哪里|价格低|可以出口)/u.test(t))return answer(1,'单独报车型或车型配置，倾向请求估价','推测');
  if(/(?:想买|入手|选择|建议|可以吗|有车|可以出口|价格低)/u.test(t))return answer(2,'买车意向、车辆适用或一般咨询','待复核');
 }
 if(!v&&!brand&&(y||m)&&r.parserCode==='NO_SERIES'&&/有车辆线索/u.test(r.parserReason))return answer(1,'存在车辆描述，但车型名称尚未识别，暂按估价请求','待复核',['也可能是补充信息；需车型或前文']);
 if(!v&&!brand&&/^(?:(?:19|20)?\d{2}|(?:二[零〇]|一九)?[零〇一二三四五六七八九]{2})(?:年|款|的)+[\u3400-\u9fff]{2,8}[，。!！?？]*$/u.test(t)&&!RE.fragment.test(t)&&!/(?:月份|五月|六月|七月|八月|九月|十月|公里)/u.test(t))
   return {...answer(1,'年份后疑似车型名称，目录未识别，暂按估价','待复核',['车型名称待确认；不直接出价']),unresolvedVehicle:true};
 if(RE.fragment.test(t)||place.has(plain)||place.has(plain.replace(/[省市]$/u,''))||/^(?:\d+(?:\.\d+)?(?:t|l)?|\d{2,4}(?:年|款)|max|pro|ultra|air)(?:的|版)?[。?？]*$/u.test(t)||/^(?:象牙|珍珠|冰川)?[白黑银灰棕橙蓝红金][色的]?$/u.test(plain)||/^\d+(?:个多吗|区|几呀)|现在是个人自己的|价格合适可以|全国联保|买的时候|价.*能出去|万能出去|发了$/u.test(t)||(!v&&(y||m))){
  return {...answer(3,'仅有年份、里程、配置、车况、地点或数字片段','需上下文'),vehicleDetail:true};
 }
 if(/不止吧|低了点|太少了|多少|还能|给多少|那么|这个|前头|发给你了|留了|我选了|还改了|钱要|就这|了2次险/u.test(t))return answer(3,'含省略指代或延续性表达','需上下文');
 return answer(2,'普通留言；规则尚未找到明确估价或承接证据','待复核');
}

const regions=[...place].filter(s=>s.length>=2);
return (event,parsed={})=>{
 const text=event.text||'';
 const choice=/(?:或(?:者)?|还是|对比|比较一下|选哪|咋选|怎么选|[哪那][个台辆款]更?(?:合适|好|值|便宜|靠谱|划算)|哪个好|二选一)/u;
 // Separate prices for two named cars are not a single-model lookup.
 // Two years followed by one badge (including an ambiguous X3) are.
 const severalCars=/(?:分别|各自|各).{0,8}(?:多少|几万|什么价|啥价|报个价)/u.test(text)&&
   new Set(norm(text).split(/[,、和与跟]|或者/u).map(vehicle).filter(Boolean)).size>1;
 const vehicleComparison=((parsed.separateVehicles||['AMBIGUOUS_SERIES','MULTIPLE_CARS'].includes(parsed.code))&&choice.test(text))
   ||severalCars
   ||/(?:推荐|建议|应该)(?:买|选)?哪[辆个台款]|(?:和|跟|与|还是|对比|或者|都是).{1,32}[哪那][个台辆款]更?(?:好|合适|值得|划算|靠谱)/u.test(norm(text))
   ||/(?:万|w)(?:左右|以内|以下)?(?:二手)?买.{1,20}还是(?!卖|报废|收|贵|便宜)/u.test(norm(text));
 const intent=classify({id:event.id,text,series:parsed.job?.seriesName||'',parserMatched:parsed.ok===true,
  vehicleComparison,familyIncomplete:parsed.familyIncomplete,badgeOnly:parsed.badgeOnly,parserCode:parsed.code||(parsed.ok?'MATCHED':''),parserReason:parsed.reason||''});
 const q=norm(text);
 if(/上门|可以收(?:车)?吗|能收(?:车)?吗|能不能收|收不收|收车吗/u.test(q)&&(/外地|外省|省外|异地|跨省|全国|周边|本地|省内/u.test(q)||regions.some(s=>q.includes(s))))
   return {...intent,areaVisit:true};
 return intent;
};
}
module.exports={createCommentClassifier};
