'use strict';
// Link recordings to the *subject of the viewer's question*, not to words
// invented by a model. These labels are local. They never enter a prompt.
(function(root){
  const labels=Object.freeze({
    visit:'上门收车',region:'收车范围',fee:'是否收费',shop:'门店位置',contact:'联系看车',
    sell:'准备卖车',basis:'收车价是什么',price:'价格差异',detail:'准确估价',format:'估价怎么发',
    damage:'事故维修',choose:'选车比较',power:'动力对比',buy:'买车预算',trade:'置换',scrap:'报废',ev:'电车版本'
  });
  function configure(input){
    if(!Array.isArray(input?.topics)||input.topics.some(t=>typeof t!=='string'||!Object.hasOwn(labels,t)))
      throw Error('请选择有效的关联场景');
    const topics=[...new Set(input.topics)],rotate=input.rotate!==false;
    if(!topics.length&&!rotate)throw Error('请选一个接话场景，或勾选日常轮播');
    return {topics,rotate};
  }
  const short={
    A1:'basis',A2:'sell',A3:'fee',A4:'fee',A5:'region',A6:'region',A7:'contact',A8:'format',
    B1:'sell',B2:'detail',B3:'price',B3paint:'price',B4door:'damage',B4lamp:'damage',B4claim:'damage',
    B5local:'visit',B5out:'region',B6one:'buy',B6two:'choose',B7info:'format',B7photo:'detail',B7repair:'damage'
  };
  const stock={visit:'visit',contact:'contact',shop:'shop',low:'price',exact:'detail',accident:'damage',
    door:'damage',light:'damage',claim:'damage',basis:'basis',area:'region',missed:'format'};
  const clean=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  function smallTalk(question){
    const s=clean(question);
    // Laughing at the end of a real question doesn't turn it into a joke.
    if(/怎么选|哪[个款台]好|怎么卖|多少钱|能收吗|收不收|上门|收费|要钱吗|怎么联系|贵不贵|合适吗|怎么估|能卖|私信|值不值|烧机油吗|省油吗/u.test(s))return false;
    return /哈哈|呵呵|笑死|开玩笑|调侃|劝劝?我|气死|太棒|好开心|舍不得|以前我|我之前|我感觉他|最好别|别碰|我记得当年|我那时候|砍急眼|吃饭[了没]|吃了没|你累不累|你辛苦了|下班了|打[个声]招呼|路过看看/u.test(s);
  }
  function topicFor(question,row,request={}){
    const s=clean(question),group=row?.groupId||'';
    if(!s||request.discount||request.purchase||/^identity-/u.test(group))return '';
    if(group.startsWith('short-')&&Object.hasOwn(short,group.slice(6)))return short[group.slice(6)];
    // An anecdote isn't a business request just because it mentions a car.
    if(smallTalk(s)||/估价示例|评论车型信息|给主播留言|报价最低/u.test(s))return '';
    if(/(?:上门|估价|看车|估车|不卖|不成交|没成交|白跑|收车|评估)/u.test(s)&&
       /(?:手续费|费[用吗不]|收费|免费|收钱|要钱|路费|花钱|收不收钱|要不要钱|上门费)/u.test(s))return 'fee';
    if(/(?:店|门市|门面|地址).*(?:在哪|哪里|位置|地址|怎么走)|(?:有|去)实体店|位置在哪/u.test(s))return 'shop';
    if(/(?:外地|异地|外省|跨省|省外|全国|范围|周边).*(?:收|上门|来|过去)|(?:收车范围|哪些地方|收哪些地区)/u.test(s))return 'region';
    if(/上门|收车吗|能收吗|收不收车|来收吗|可以收吗|来收车/u.test(s))return 'visit';
    if(/(?:怎么|如何|咋|哪里)(?:能|可以|能跟你)?(?:联系|找你|私信)|照片发哪/u.test(s))return 'contact';
    if(/(?:收车价|回收价|收购价|零售价|什么价|哪种价)/u.test(s)&&/(?:报的|是|吗|哪种价)/u.test(s))return 'basis';
    if(/准确.{0,4}价|价.{0,4}准|准一点|实价|准价|到手价|估得准/u.test(s))return 'detail';
    if(/太少|低了|价.*(?:太低|低这么多|差这么多|这么少)|报低|还能加/u.test(s))return 'price';
    if(/(?:怎么|如何|哪里|哪儿)(?:发|估车|估价|报价)|发什么|发哪[些里]|要什么资料|没给我报|不回我|格式/u.test(s))return 'format';
    if(/报废/u.test(s))return 'scrap';
    if(/置换|以旧换新/u.test(s))return 'trade';
    if(/(?:事故|理赔|出险|维修|剐蹭|钣金|补漆|换过.{0,4}[灯门]).*(?:影响|掉价|少[多收卖]|折价|便宜|贬值|怎么算)/u.test(s))return 'damage';
    if(/(?:续航|电池容量|长续|标续).*(?:哪|区分|发|怎么填|版本)|电车怎么估/u.test(s))return 'ev';
    if(/选哪|[哪那][个台种款辆]更?(?:好|适合|合适|值得|省油|划算|入手)|推荐|买什么|怎么选|二选一|买哪款|选车/u.test(s)){
      if(/\d[tl].{0,14}\d[tl]|纯油.*混|自吸.*涡轮|涡轮.*自吸|哪[个款]动力/u.test(s))return 'power';
      return 'choose';
    }
    if(/(?:预算|买车|买二手车|想买|多少.*(?:入手|能买)|能买什么|包过户)/u.test(s))return 'buy';
    if(/(?:有车卖|想卖|卖给你|要卖车|怎么卖车|收车不|车也收|做回收)/u.test(s))return 'sell';
    return row?.stockRule&&Object.hasOwn(stock,group)?stock[group]:'';
  }
  // Two texts can repeat the same call to action without sharing any of
  // their literal words. Match what the listener has already heard.
  const ideas=[
    /私信|私聊|点.{0,5}头像|后台|单独聊|单独发|单独说/u,
    /不收[取钱费]|免费|不用.{0,5}(?:掏|付|交|给).{0,4}(?:钱|费)|不花钱|不收费|路费/u,
    /约.{0,5}(?:时间|上门)|哪天|啥时候|什么时候|时间.{0,5}(?:定|对|约|说好)|提前约/u,
    /广东省?内|广东.{0,4}(?:可以|都能)|省外.{0,9}(?:安排|确认|得看)|外地.{0,6}上门|离得远/u,
    /先.{0,7}(?:估个价|听个价|聊聊价|看个价)|先在.{0,5}估|也能先聊聊价/u,
    /在哪个[市区]|哪个城市|车.{0,3}(?:停在哪|放在哪|所在)|所在[市区]|车在哪儿/u,
    /车头|车尾|前后左右|四周|四面|几张照片|拍几张|拍一下/u,
    /车型.{0,16}(?:公里|里程)|年份.{0,12}公里数|哪年.{0,12}跑了/u,
    /挂牌|零售价|卖给车商|车商.{0,5}卖|两个价|标价|挂的价/u,
    /保险.{0,4}过户|过户.{0,4}保险/u,
    /后排|老人孩子|一家子|带着家人|空间大/u,
    /补贴|补多少|又补了/u,
    /门框|内框|门柱/u,
    /维修费|修车钱|维修单|直接扣|修了多少钱/u,
    /长续航|标[准]?续航/u,
    /满载|坐满|爬坡|上坡|上个坡/u,
    /起步|跟脚|走走停停/u
  ];
  function overlaps(answer,line){
    const a=clean(answer),b=clean(line);
    return !a||!b||a===b||(a.length>=8&&b.includes(a))||a.includes(b)||
      ideas.some(re=>re.test(a)&&re.test(b));
  }
  function eligible(entry,bank){
    if(!entry||entry.dead||entry.fanInteraction||entry.warning||!bank?.rows?.length||bank.enabled===false)return;
    const request=entry.request||{},answer=entry.answer||entry.row?.text;
    const topic=topicFor(request.question,entry.generated?null:entry.row,request);
    if(!topic||!answer)return;
    // A full explanation / several distinct useful steps need no sales tail.
    // “私信说一下哪个区，咱约个时间” is one booking instruction,
    // not three separate explanations just because it has three keywords.
    const parts=answer.split(/[！？。!?\n]+/u).map(clean).filter(t=>t.length>3);
    if(parts.length>=3||parts.filter(s=>s.length>=20).length>=2)return;
    const gender=entry.voice?.gender||entry.row?.voiceGender||'male';
    const seen=new Set(),rows=[];
    for(const r of bank.rows){
      if(!r.clip||r.clip===entry.row?.clip||!r.topicLink?.topics?.includes(topic)||
         (r.voiceGender||'male')!==gender||!r.text||seen.has(r.text)||overlaps(answer,r.text))continue;
      seen.add(r.text);rows.push(r);
    }
    if(rows.length)return {topic,rows};
  }
  const api={labels,configure,topicFor,smallTalk,overlaps,eligible};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.LiveTopics=api;
})(globalThis);
