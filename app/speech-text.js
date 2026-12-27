'use strict';
(function(root){
  const conversationalStyle='用标准普通话，像面对面聊天一样自然、放松地说话，按句意连贯表达和换气。语速适中，重音有轻重变化，保留文案里的啊、呀、啦等口语语气。不用播音腔、广告腔，不逐字念，不夸张拖尾，不添加文案以外的话。';
  const segmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
  const digits='零一二三四五六七八九';
  const digitByDigit=s=>Array.from(s,d=>digits[+d]).join('');
  function quantity(s){
    const [whole,tail]=s.split('.'),n=Number(whole);
    if(whole.length>4||(/^0\d/u).test(whole))return s;
    let out='',zero=false;
    for(let i=0;i<whole.length;i++){
      const d=+whole[i],power=whole.length-1-i;
      if(!d){if(out)zero=true;continue}
      if(zero)out+='零';zero=false;
      if(!(d===1&&power===1&&!out))out+=digits[d];
      out+=['','十','百','千'][power];
    }
    return (n?out:'零')+(tail?'点'+digitByDigit(tail):'');
  }
  // Only rewrite identifiable readings, never the display string or viewer IDs.
  // Read short registration years digit by digit, but not a car's age.
  // The app supplies its own catalogue for bare shorthand like "18年朗逸".
  function registrationYears(s,hasVehicle){
    return s.replace(/(?<![\da-zA-Z.零〇一二三四五六七八九十百千万])(\d{2}|二?十[一二三四五六七八九]?)[ \t\u00a0\u3000]*(年|款)/gu,(match,year,unit,pos)=>{
      const before=s.slice(0,pos).trimEnd(),after=s.slice(pos+match.length).trimStart();
      if(/(?:开了?|用了?|跑了?|满了?|买了|已有|车龄|过去|最近|还有|将近|快|超过)$/u.test(before))return match;
      if(unit==='款'&&/(?:有|共|合计|推出|提供|多达|这|那)$/u.test(before))return match;
      const calendar=unit==='年'&&(/^(?:的)?(?:上牌|上户|登记|注册|出厂|落户|款|\d{1,2}月)/u.test(after)
        ||/(?:上牌|上户|登记|注册|出厂|落户)(?:时间|年份)?[：:是为在\s]*$/u.test(before));
      // Doubao can insert spaces around 年/款 and omit the make in names
      // such as H6 or CR-V, which occur only as full names in the catalogue.
      const car=after.replace(/^的\s*/u,'');
      const modelCode=/^(?:[A-Z]{1,4}\d{1,4}[A-Za-z]{0,3}|[A-Z]{1,4}-[A-Z]{1,3})(?![a-zA-Z\d])/u.test(car);
      if(!calendar&&!modelCode&&!hasVehicle?.(car))return match;
      const y=year.includes('十')?(year.startsWith('二')?'二':'一')+(year.endsWith('十')?'零':year.at(-1)):digitByDigit(year);
      return y+unit;
    });
  }
  function spokenFacts(s,hasVehicle){
    return registrationYears(s,hasVehicle).replace(/(^|[，,。？！\s]|这台|这辆)(\d{2})(?=年[^，,。！？\n]{1,15}(?:收车|正常车况|能卖|报价|参考价))/gu,(_,prefix,year)=>prefix+digitByDigit(year))
      .replace(/(?<![\d.])((?:19|20)\d{2})[ \t\u00a0\u3000]*(?=年|款)/gu,(_,year)=>digitByDigit(year))
      // Avoid mixed Chinese/Arabic numerals ("四万6") in the TTS input.
      // Keep the spoken shorthand exactly as is, without inferring a price.
      .replace(/(?<![\da-z.])(\d{1,4})万([1-9])(?![\da-z]|\.\d)/giu,(_,n,d)=>quantity(n)+'万'+digitByDigit(d))
      .replace(/((?:少收|少卖|少给|少个|便宜|往下减|折价|扣掉|扣个|减掉|减个|少|扣|减)\s*(?:个|大约|大概|差不多)?\s*)([1-9]\d{2,3})\s*(?:到|至|~|～|—|-)\s*([1-9]\d{2,3})(?=这样|左右|上下|[，。；,;！？!?\s]|$)/gu,(_,prefix,lo,hi)=>prefix+quantity(lo)+'到'+quantity(hi))
      .replace(/(?<![\da-z.])(\d+(?:\.\d+)?)(万(?:元)?|元|块钱?)?\s*[-~～—至到]\s*(\d+(?:\.\d+)?)(万(?:元)?|元|块钱?)/giu,(_,a,unit,b,last)=>quantity(a)+(unit||'')+'到'+quantity(b)+last)
      .replace(/(?<![\da-z.])(\d+(?:\.\d+)?)(?=万|元|块|公里|月份?|日上牌)/giu,(_,n)=>quantity(n));
  }
  function prepare(text,{facts=false,hasVehicle}={}){
    // Preserve facts, numbers, car names and user-chosen interjections. Only
    // normalize non-spoken emoji and punctuation that often causes long tails.
    let value=Array.from(segmenter.segment(String(text??'')),x=>x.segment)
      .filter(s=>!/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(s)).join('');
    if(facts)value=spokenFacts(value,hasVehicle);
    return value.replace(/[\u200b\u200c\u200d\ufeff]/g,'').replace(/\r\n?/g,'\n')
      .replace(/([0-9]+(?:\.[0-9]+)?\s*(?:万|元|公里|年|L|T)?)[ \t]*[~～〜]+[ \t]*(?=[0-9])/giu,'$1到')
      .replace(/(?<=[零一二三四五六七八九十百千万])[ \t]*[~～〜]+[ \t]*(?=[零一二三四五六七八九十百千万])/gu,'到')
      .replace(/[~～〜]+(?=[ \t]*(?:\n|$))/gu,'。').replace(/[~～〜]+/gu,'，')
      .replace(/([。！？!?，,])\1+/gu,'$1')
      .replace(/([。！？!?，,])\s*\n+/gu,'$1').replace(/\n+/g,'。')
      .replace(/[ \t]+/g,' ').replace(/([。！？!?])，/gu,'$1').trim();
  }
  function modelReadings(text){
    // The accepted Q3 reading generalizes within the Q family. Do not apply it
    // blindly to X3 (already accepted in its original spelling), other models,
    // multi-digit trims (320Li/280TSI/E300L), IDs, URLs or engine sizes.
    return text.split(/((?:https?:\/\/|www\.)[^\s，。！？]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/u)
      .map((part,i)=>i%2?part:part
        .replace(/理想\s*one(?![A-Za-z0-9_])/giu,'理想 one')
        .replace(/(?<![A-Za-z0-9_/@.])((?:SQ|Q))([1-9])(L)?(?![A-Za-z0-9_./@]|季度|纸|玩家|群)/gu,
        (_,prefix,n,suffix)=>prefix+digits[+n]+(suffix||''))).join('');
  }
  function conversationalPhrasing(text){
    // Connect only an adjacent vehicle description and a choice question.
    // Do not merge unrelated statements, remove a confirmation, or invent facts.
    text=text.replace(/((?:你这|你那|这|那)(?:台|辆)[^。！？!?]{2,36})。(?=你(?:是)?(?:准备|打算|想)[^。！？!?]{1,40}还是)/gu,'$1，');
    return text.replace(/([^。！？!?]+)([？?])/gu,(_,clause,end)=>{
      // A choice question can carry a soft pause; an existing particle wins.
      clause=clause.replace(/((?:你|是)(?:想|准备|打算)[^，,]{1,16})([，,])(还是)/u,(_,first,comma,or)=>
        first+(/[呢呀啊啦嘛吧吗么]$/u.test(first)?'':'呢')+comma+or);
      // No blanket "呀" suffix: leave prices, promises, warnings and yes/no
      // questions intact. Only these conversational question endings soften.
      if(!/[呢呀啊啦嘛吧吗么]$/u.test(clause)&&/(?:问问价|问价|行情|价格|值多少|多少钱|怎么样|哪里|哪儿|哪个)$/u.test(clause))clause+='呀';
      return clause+end;
    });
  }
  function longTextCommas(spoken,input){
    // Count the entered wording before numeric/model pronunciation expansion.
    // Existing prepare() removes silent emoji; punctuation and spaces do not
    // count. Keep short text intact; delete only comma characters above 30.
    const count=Array.from(segmenter.segment(prepare(input)))
      .filter(({segment})=>/[^\p{P}\s]/u.test(segment)).length;
    return count>30?spoken.replace(/[，,]/gu,''):spoken;
  }
  // Shared by the editor and live generation. A name is a vocative, not the
  // end of a sentence. Punctuation is a prosody hint, not an extra spoken word.
  function readName(value){
    // Names aren't amounts. Leave mixed model-like handles (Q3, E300L) intact.
    return value.normalize('NFKC').replace(/(?<![A-Za-z0-9])\d+(?![A-Za-z0-9])/gu,digitByDigit)
      .replace(/^[A-Za-z]{2,5}$/u,word=>word===word.toUpperCase()?word:word.toLowerCase());
  }
  // Speech-only phonetic hints. Never feed them to search, pricing or chat.
  function readings(s,names){
    return typeof module!=='undefined'&&module.exports?require('./tts/mandarin-readings').resolve(s,names):s;
  }
  function generationInput(text,kind='body',viewerName,hasVehicle,nameAt,phonetic=false,names){
    const dialogue=kind==='doubao';
    if((dialogue||kind==='reply')&&viewerName&&text==='感谢'+viewerName+'的关注。')
      return {text:'感谢'+readName(viewerName)+'的关注。',seed:42};
    const body=kind==='body'||kind==='quote'||kind==='reply'||dialogue;
    let lead='';
    // A planned call-out can be in the second clause. Never substitute a
    // matching model name or year elsewhere in the sentence by accident.
    const at=kind==='quote'&&Number.isInteger(nameAt)?nameAt:0;
    if((kind==='quote'||kind==='reply'||dialogue)&&at>=0&&typeof viewerName==='string'&&viewerName&&text.startsWith(viewerName,at)){
      const suffix=text.slice(at+viewerName.length).match(/^(?:老板)?[，,]/u);
      if(suffix){
        lead=(at?modelReadings(prepare(text.slice(0,at),{facts:true,hasVehicle})):'')+readName(viewerName)+suffix[0];
        text=text.slice(at+viewerName.length+suffix[0].length);
      }
    }
    let spoken=prepare(text,{facts:body,hasVehicle});
    if(kind==='nickname'||kind==='salutation')spoken=spoken.replace(/^([\p{L}\p{N}]{1,5}?)(?=(?:老板)?[，,]?$)/u,readName);
    if(body){
      // Model replies still need pronunciations for years, prices and Q3,
      // but must not acquire extra particles or a different sentence.
      spoken=modelReadings(spoken);
      if(!dialogue)spoken=conversationalPhrasing(spoken);
      // A live read-back is the opening question followed by an answer.
      // Keep the original comment, transcript, nickname and answer intact.
      // Apply after phrasing so it cannot put a soft ending back on the recap.
      if(dialogue||kind==='quote'){
        spoken=spoken.replace(/^([^。！？!?]*?[\p{L}\p{N}])\s*[呢啊啦呀]+\s*(?=[？?]\s*\S)/u,'$1');
      }
      // Both live answers and quotes keep the vocative and the condition
      // boundary. The long-script rule belongs only to the manual editor.
      if(kind==='body')spoken=longTextCommas(spoken,text);
    }
    // Only the stock quote planner passes a name offset. When a pronoun
    // addresses the same person, let the salutation flow into that clause.
    // Keep the comma before standalone figures, model codes or other names.
    if(kind==='quote'&&Number.isInteger(nameAt)){
      if(lead&&/^(?:你|我看|咱们)/u.test(spoken))lead=lead.replace(/[，,]$/u,'');
      spoken=spoken.replace(/(?<=[一-龥])[·•](?=[一-龥])/gu,'');
    }
    if(phonetic&&body)spoken=readings(spoken,names);
    return {text:spoken&&kind==='nickname'?spoken.replace(/[，,。.!！?？]+$/u,'')+'，':lead+spoken,seed:42};
  }
  const out={prepare,conversationalStyle,generationInput};
  if(typeof module!=='undefined'&&module.exports)module.exports=out;else root.SpeechText=out;
})(globalThis);
