'use strict';

// F: a fixed set of voice directions, never pass the viewer's words as instructions.
const quoteDirection='标准普通话，像当面跟车主聊价钱，车型顺着说，价格说清楚，自然收尾';
function direction(question){
  return '标准普通话，'+manner(question);
}
// Follow the answer's intonation, not the question mark in the incoming chat.
// Fixed cues only: a viewer's text is never embedded as a model direction.
function replyDirection(question,text){
  if(!question||/第一次|怕|担心|着急|催我|慌|拿不准/.test(question))return direction(question);
  if(/先别转|先别付|核实|冒充/.test(text))return '标准普通话，认真提醒朋友，先说重点，放轻声音自然收尾';
  const opening=/冲动|心动|试驾|劝劝|纠结/.test(question)?'像朋友商量买车，带点笑意接话':
    /加油|号油|汽油|标号|油耗|保养/.test(question)?'像跟熟人聊用车，顺口回答':
    /[？?]$/.test(text)?'像当面跟朋友确认一件事，语气轻松':'像跟眼前一个人聊天，顺着对方的话说';
  return '标准普通话，'+opening+'，称呼连着下句说，只重读重点，句尾轻收';
}
function manner(question){
  const q=typeof question==='string'?question.slice(0,400):'';
  if(/没见到|转账|打钱|付定金|先交钱|没看车|你们的人|冒充|自称你们/.test(q))return '平静低声地提醒朋友，语气认真';
  if(/想卖车|我有台车出售|要卖车|要发什么|发哪些|怎么发|发哪里|发哪儿|评论区|公屏|年份.*发|公里数.*发|要准备/.test(q))return '像跟熟人随口聊车，笑着接上话，把车型和年份顺着说，语气词轻轻带过';
  if(/店在哪|店在哪里|怎么联系|怎么约|要钱吗|收钱吗/.test(q))return '像在跟眼前的人搭话，先爽快地答一句，再放松地接着说';
  if(/推荐|怎么选|选哪个|哪个好|要不要|需不需要|合适吗/.test(q))return '跟朋友商量着拿主意，像聊家常一样自然地接话';
  if(/上门|收不收费|收费吗|在哪儿|哪里收车/.test(q))return '笑着随口答一句，轻松爽快，别拖长尾音';
  if(/第一次|怕|担心|着急|催我|慌|拿不准/.test(q))return '轻声安慰朋友，语气温和连贯';
  if(/差了|差这么|这么低|便宜这么|报低/.test(q))return '普通说话的音量，略有疑问，认真核对';
  if(/哈哈|笑死|开玩笑|看中/.test(q))return '自然地聊家常，略带笑意，不夸张';
  if(/换过|修过|事故|理赔/.test(q))return '耐心地解释，语气平和自然';
  if(/暂时|不准备卖|只问/.test(q))return '用随和的语气，轻松地说';
  if(/刚进来|欢迎|新来的/.test(q))return '像见到熟人，笑着打个招呼，后面顺口说完';
  return '跟车主当面聊天，前面轻轻带过，后面自然说完';
}

// Decide from the reply itself. A viewer asking a question doesn't make
// the host's answer a question. Never lower a whole line or change the text.
function phrases(text){
  const chunks=text.match(/[^。！？!?]+[。！？!?]*/gu)||[];
  return chunks.map(raw=>{
    const s=raw.trim(),words=s.replace(/[。！？!?]+$/u,'');
    const ask=/[?？]|谁|哪里|哪儿|哪台|哪款|哪个|什么|多少|怎么|几[年万台]|咋|还是|是不是|要不要|有没有|能不|吗|嘛[呢啊啦]$/u;
    const lower=/[啊啦呢]$/u.test(words)&&!ask.test(s)&&!/[！!]/u.test(s)&&
      !/[“”「」『』]/u.test(s)&&!/(真[的]?|居然|竟然|原来|没想到|不会吧|难道|天哪|哇)/u.test(s);
    return {length:(words.match(/[\p{L}\p{N}]/gu)||[]).length,lower};
  }).filter(p=>p.length);
}
module.exports={direction,replyDirection,quoteDirection,phrases};
