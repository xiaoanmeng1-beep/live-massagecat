'use strict';
(function(root){
  const normalize=value=>String(value??'').normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
  // Only remove the zero-count claim itself: an actual repair in the same
  // sentence still matters. Don't turn 10次出险 or 出险0.8万 into "none".
  function stripZeroClaims(text){
    return text.normalize('NFKC').replace(/0\uFE0F?\u20E3/gu,'0')
      .replace(/(?<![\d.一二三四五六七八九十百千])(?:0|零)\s*(?:次\s*)?(?:出险|理赔|事故)(?:记录)?/gu,' ')
      .replace(/(?:出险|理赔|事故)(?:记录)?\s*[:：为]?\s*(?:0|零)\s*次/gu,' ');
  }
  function configure(input={}){
    const raw=Array.isArray(input.keywords)?input.keywords:String(input.keywords||'').split(/[\n,，;；]/u);
    const keywords=[...new Set(raw.map(x=>String(x).trim()).filter(Boolean))];
    if(keywords.length>50||keywords.some(x=>Array.from(x).length>40))throw Error('最多50个关键词，每个不超过40字');
    const readName=input.readName===true;
    if(input.gender&&!['male','female'].includes(input.gender))throw Error('请选择男声或女声');
    return {keywords,readName,gender:input.gender||'male',...(input.exact===true?{exact:true}:{})};
  }
  const compact=s=>normalize(s).replace(/[^\p{L}\p{N}]/gu,'');
  // Do not swallow "谢谢，置换能补多少" or "英朗和科鲁兹选哪个，谢谢".
  function justThanks(text){
    return /^(?:(?:好|好嘞|好的|行|行了|好滴|收到|明白了|懂了|知道了|ok+|非常|太|1|真是|真的)*(?:谢谢|感谢|多谢|辛苦)(?:您|你|了|主播|老师|大哥|哥|老板|啦|哈|啊|呀|哦|哟|的耐心回答|我有个价就行|撤了哈)*)+$/u.test(compact(text));
  }
  // Stock aliases such as 有事故 are also substrings of 没有事故.
  // User-authored rules retain their literal substring semantics.
  function stockMatch(group,text,word){
    if(group==='accident'||group==='claim')text=stripZeroClaims(text);
    if(group==='trade'&&/^(?:我)?想[买卖](?:车)?$/u.test(word))
      return text.replace(/[\p{P}\s]/gu,'').replace(/(?:呀|啊|呢|啦|哈)$/u,'')===word;
    if(!['accident','claim','door','light','modify'].includes(group))return text.includes(word);
    for(let i=text.indexOf(word);i!==-1;i=text.indexOf(word,i+1)){
      if(!/(?:无|没|未|没[有过]|不(?:是|算)?|从没|从未)$/u.test(text.slice(0,i)))return true;
    }
    return false;
  }
  // A viewer asking how to message us (including from their own second
  // account) is not asking who sent an incoming message.
  function identityGroup(text){
    const s=compact(text);
    const incoming=/(?:私信|私聊|发消息|发信息|联系我|加我|找我|给我发|让我.{0,8}(?:付款|打款|转钱|转账|先交|交定金|付钱|先转))/u;
    const other=/(?:别的|其它|其他|另外(?:一)?个?|另一个|不同的|另[一1])(?:的)?(?:账|帐)?号|小号|非直播号|不是(?:你们|你|现在|当前|正在|这个|的){0,5}直播(?:的)?(?:这个)?(?:账|帐)?号/u;
    if(/(?:我|我自己|我想|我能|我可以|我能不能|我可不可以)(?:用|换)(?:个|了|一个)?(?:其他|小号|别的|另)|(?:私信|联系|私聊)(?:一下)?你们?(?:吗|怎么|可以|行吗|没回|了|$)/u.test(s)&&
       !/(?:私信我|给我发|联系我|让我|找我)/u.test(s))return '';
    if(other.test(s)&&incoming.test(s)&&!/(?:没收到|并没有|没有用|没用|不是用|不是小号)/u.test(s))
      return 'identity-other';
    const verify=/(?:是不是|是|真是|算不算)(?:你们?|主播|咱们)(?:直播间|店里|店|这边|那边)?的?(?:人|客服|员工|助理|同事|本人|官方|工作人员|账号|小号|发的)|(?:冒充|假冒|自称|说是)(?:你们?|主播|客服|工作人员)|核实身份/u;
    const account=/(?:账号|帐号|头像|微信号|这个号|这个人|号码|客服|那个人)/u;
    const doubt=/(?:是你|你们的|是不是|真的假的|靠谱吗|可信吗|能信吗|怎么核实|真假|确认身份|骗子|冒充|本人吗|官方吗)/u;
    if(verify.test(s)&&(/(?:你们?|主播|咱们)(?:店里|这边|直播间)?的?(?:人|客服|员工|工作人员|助理|同事|本人)(?:吗|嘛|么|吧|呀|啊|$)/u.test(s)||account.test(s)||incoming.test(s)))return 'identity-check';
    if((incoming.test(s)||account.test(s))&&doubt.test(s))return 'identity-check';
    if(/(?:私信|私聊|联系我|加我|给我发消息)/u.test(s)&&/(?:让我|叫我|要我|要先).{0,8}(?:转|付|打款|交钱|交费|交定金)/u.test(s))return 'identity-check';
    return '';
  }
  // A keyword is evidence for one answer, not the whole message. Inspect both
  // sides of THAT phrase. Removing every hit at once would hide two questions
  // such as “能上门吗，怎么联系”. Never send the stripped text to Doubao.
  const questionWord=/多少|多钱|多久|多长时间|多大|几(?:点|天|次|成|年|个)|谁|哪[些个里儿种款家边一]|在哪|什么|啥|怎么|咋|如何|为什么|为啥|是否|能否|可否|(?:想知道|想问下|请教|帮我看看).+/u;
  const questionChoice=/([能要用会算值行是好收贵划合需可大卖]|可以|需要|划算|合适|值得)不\1|有没有/u;
  const questionEnding=/.+(?:吗|嘛|么|(?:行|能|要|收|卖|对|合适|可以|影响|加钱|支持|处理|方便)不)[啊呀呢吧哈]*$/u;
  function extraQuestion(comment,word){
    const rest=comment.replaceAll(word,'，');
    // A bare intent is covered by a recording; a preference, story or
    // counter-offer needs the rest of this viewer's conversation.
    if(/^(?:我)?想[买卖](?:车)?$/u.test(word)&&
      !/^(?:主播|老板|大哥|你好|请问|我|也|有点|车|一[辆台]车|的|呀|啊|呢|吗|嘛|吧|哈|啦)*$/u.test(compact(rest)))return true;
    if(/事故|出险|理赔|改装/u.test(word)&&
      /(?:最好别|别碰|不建议|别买|不如|我觉得|我认为|开得?心焦|都是问题|全是问题|哈哈|呵呵|聊聊|全损|[0-9一二三四五六七八九十百]+多?万)/u.test(rest))return true;
    if(/劝劝?我|帮我拿个?主意|给(?:我|点)(?:点|个)?建议|试驾.*(?:冲动|心动|纠结|感觉)/u.test(rest))return true;
    for(const part of rest.match(/[^，,。;；!?！？、\n]+[?？]?/gu)||[]){
      const s=compact(part);
      if(!s||justThanks(s))continue;
      if(/^(?:请问(?:一下)?|想问(?:一下|下)?|我想知道|请教一下|问一下|主播|老板|大哥|你好|您好|你们?|您|呀|啊|呢|吗|嘛|吧|哈|啦)+$/u.test(s))continue;
      // Explicit questions may have no punctuation at all in a live feed.
      if(questionWord.test(s)||questionChoice.test(s)||questionEnding.test(s))return true;
      if(/[?？]$/u.test(part)&&s.length>1&&!/^(?:我|车|车子|人)?在.{2,5}$/u.test(s))return true;
    }
    return false;
  }
  function matches(library,text,intent){
    const comment=normalize(text);if(!comment)return [];
    const identity=identityGroup(comment),reply=library?.scenes?.reply;
    if(identity&&reply?.enabled!==false){
      const hits=reply?.rows?.filter(r=>r.stockRule&&r.groupId===identity&&r.commentRule?.keywords?.length);
      if(hits?.length)return hits.map(row=>({scene:'reply',row}));
    }
    // Many different recordings share the same keyword list.
    const covered=new Map();
    function covers(word){
      if(!covered.has(word))covered.set(word,!extraQuestion(comment,word));
      return covered.get(word);
    }
    // A named location asks about coverage, not an unconditional appointment.
    // Substitute area clips only if the visit phrase covers the question.
    const visitAtPlace=intent?.areaVisit&&reply?.enabled!==false&&reply?.rows?.some(row=>
      row.stockRule&&['visit','area'].includes(row.groupId)&&row.commentRule?.keywords?.some(k=>{
        const word=normalize(k);return word&&comment.includes(word)&&covers(word);
      }));
    const found=[],whole=[],full=compact(comment);
    const addressed=full.replace(/^(?:主播|老板|大哥|请问)(?:你好|请问)?/u,'');
    const location=addressed.replace(/^(?:我|车|车子|人)?在/u,'');
    for(const [scene,bank] of Object.entries(library?.scenes||{})){
      if(scene==='missing'||bank.enabled===false)continue;
      for(const row of bank.rows||[]){
        if(row.stockRule&&['identity-check','identity-other'].includes(row.groupId))continue;
        if(intent?.knownVehicle&&row.stockRule&&(['short-B1','short-B7info','short-A8','missed'].includes(row.groupId)
          ||row.groupId==='trade'&&/型号|车型|哪款车/.test(row.text)))continue;
        if(row.commentRule?.exact){
          if(full&&row.commentRule.keywords.some(k=>compact(k)===full||
              (row.groupId?.startsWith('short-B5')&&location&&compact(k)===location)||
              ((row.stockRule||row.groupId?.startsWith('short-'))&&addressed&&compact(k)===addressed)))whole.push({scene,row});
          continue;
        }
        if(row.stockRule&&row.groupId==='shop'&&/^(?:你们?|咱们)?(?:具体)?位置在哪(?:里|儿)?[呀啊呢]?$/u.test(addressed)
          &&row.commentRule?.keywords?.some(k=>compact(k)==='店在哪')){
          found.push({scene,row});continue;
        }
        if(visitAtPlace&&scene==='reply'&&row.stockRule){
          if(row.groupId==='visit')continue;
          if(row.groupId==='area'){found.push({scene,row});continue}
        }
        if(row.commentRule?.keywords?.some(k=>{
          const word=normalize(k);
          return word&&(scene==='reply'&&row.stockRule?stockMatch(row.groupId,comment,word):comment.includes(word))&&covers(word);
        }))found.push({scene,row});
      }
    }
    // Only an exact, complete question can supersede a longer stock answer.
    if(whole.length)return whole;
    const combined=/(?:上门|能收|收车吗|能来).*(?:费|钱|收费|不卖|时间|几点)|(?:钱|费|时间|几点).*上门|(?:收车价|回收价).*(?:入手|贵不贵|值得买|合适吗|能买)/u.test(full);
    return combined?found.filter(hit=>!hit.row.stockRule):found;
  }
  function groups(rows){
    const groups=new Map();
    for(const row of rows){
      const key=JSON.stringify([row.groupId||row.id,row.commentRule,row.voiceGender]);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(row);
    }
    return [...groups.values()];
  }
  const signature=row=>JSON.stringify([row.clip,row.commentRule]);
  const out={configure,matches,identityGroup,signature,stripZeroClaims,groups,justThanks};
  if(typeof module!=='undefined'&&module.exports)module.exports=out;else root.VoiceKeywords=out;
})(globalThis);
