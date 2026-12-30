'use strict';
// Only for the public broadcast. Provider routing, diagnostics, chat receipts,
// private account settings and the user's source recordings stay unmodified.
(function(root){
  const clean=s=>String(s??'').replace(/[\u200b\u2060\ufeff]/gu,'').trim();
  const key=s=>clean(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  // Match the complete nickname before shortening it for speech. In particular,
  // "车300" is a service; "坦克300", "E300", "车3000块" are not.
  const terms=[
    '瓜子二手车直卖网','瓜子二手车','瓜子网','瓜子','guazi.com','guazi','懂车帝','dongchedi',
    '车三百','车300','che300','汽车之家','autohome','易车网','易车app','易车','人人车','优信二手车',
    '查博士','车信盟','天天拍车','二手车之家','卖车通','淘车车','车易拍','58同城',
    '豆包','doubao','deepseek','深度求索','chatgpt','openai','codex','文心一言','通义千问',
    '腾讯元宝','kimi助手','抖音直播伴侣','抖音','快手','小红书','微信','视频号','哔哩哔哩',
    '2catprice','2cat','live-messagecat','live-massagecat'
  ];
  // Match a compact key once, not a huge expression of Unicode punctuation
  // classes repeated after every character. Preserve the untouched text.
  const termRE=new RegExp(terms.map(w=>key(w)+
    (w==='车300'||w==='车三百'?'(?![0-9]|公里|千米|元|块|万|米|km|马力|多公里)':'')).join('|'),'gu');
  const mentions=s=>key(s).search(termRE)!==-1;
  function plain(value){
    if(!mentions(value))return value;
    const raw=String(value),start=[],end=[];
    let compact='',pos=0;
    for(const ch of raw){
      const norm=key(ch);
      for(let i=0;i<norm.length;i++){start.push(pos);end.push(pos+ch.length);}
      compact+=norm;
      pos+=ch.length;
    }
    let result='',cursor=0;
    for(const match of compact.matchAll(termRE)){
      result+=raw.slice(cursor,start[match.index])+'平台';
      cursor=end[match.index+match[0].length-1];
    }
    return (result+raw.slice(cursor)).replace(/(?:平台){2,}/gu,'平台');
  }
  const nickname=s=>mentions(s)?'直播观众':s;
  // Do not accidentally turn "昨天 22:57", a row from an IM sidebar, into
  // a viewer called "昨天22" asking about "57". Do not discard real numeric names.
  function unwanted(name,text){
    const sender=key(name),body=key(text);
    if(/^(?:(?:今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天])(?:上午|下午|晚上)?|上午|下午|晚上)(?:[01]?\d|2[0-3])$/.test(sender)&&
       /^[0-5]\d$/.test(body))return 'UI_TIME';
    const contact=/(?:私信|私聊|联系|加|留|发|报)(?:一下|个|我|给我|我个|一下你|下|我一下|你的|您|我你|我你的){0,3}(?:电话|号码|手机|微信|联系方式|v信|vx)|(?:电话|手机|号码|微信|联系方式)(?:发我|给我|私信|留一下)/u;
    const pitch=/价比三家我最高|(?:报价|出价|收车价)我最高|我(?:这边|这|可以|来|给你)?(?:给你|为你|给您|为您)?(?:出个价|出价|高价收|报个价)|高价回收|全国收车|同行加我/u;
    if((contact.test(body)&&pitch.test(body))||
       (mentions(name)&&/私信发我|私信给我|加我(?:微信|vx)|发我(?:电话|号码)|价比三家我最高|高价回收/u.test(body)))
      return 'LEAD_AD';
    return '';
  }
  // A legitimate car question may mention a site. Preserve the car, year,
  // offer and viewer ID. Do not use a platform account's avatar as a logo.
  function event(input){
    const hidden=mentions(input.name);
    return {...input,name:nickname(input.name),text:plain(clean(input.text)),
      ...(hidden?{hidePublicAvatar:true}:{})};
  }
  function card(job){
    if(!job||!mentions(job.name)&&!job.hidePublicAvatar)return job;
    return {...job,name:nickname(job.name),avatar:''};
  }
  const policy={clean,mentions,plain,nickname,unwanted,event,card};
  if(typeof module!=='undefined'&&module.exports)module.exports=policy;
  else root.LivePublic=policy;
})(globalThis);
