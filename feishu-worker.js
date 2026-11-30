'use strict';
// Runs outside the monitored event loop. Only the worker reads the private config.
const fs = require('node:fs');
const { createHmac } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const PERIOD = 2000, STALL = 30000;

function readConfig(file) {
  let c;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw Error('配置不可读或 JSON 格式有误'); }
  if (!/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9-]+$/.test(c?.webhook || ''))
    throw Error('飞书机器人地址格式有误');
  return c;
}
async function deliver(config, body, fetchImpl = fetch) {
  const payload = {msg_type:'text', content:{text:body}};
  if (config.secret) {
    payload.timestamp = String(Math.floor(Date.now()/1000));
    payload.sign = createHmac('sha256', payload.timestamp+'\n'+config.secret).digest('base64');
  }
  let res;
  try {
    res = await fetchImpl(config.webhook, {method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
  } catch { throw Error('网络连接失败或超时'); }
  if (!res.ok) throw Error('HTTP '+res.status);
  let data;
  try { data = await res.json(); } catch { throw Error('机器人响应不是 JSON'); }
  if (data?.code !== 0) throw Error('机器人返回错误码 '+(Number.isInteger(data?.code)?data.code:'未知'));
}
function watchdog(notify, now = () => performance.now()) {
  let main = now(), ui = null, lastTick = main, mainReported = false, uiReported = false;
  return {
    beat(){ main=now(); mainReported=false; },
    watchUI(active){ ui=active?now():null; uiReported=false; },
    uiBeat(){ if(ui!==null){ui=now();uiReported=false;} },
    tick(){
      const t=now();
      // The observer itself did not run (sleep/suspend): give the app a fresh interval.
      if(t-lastTick > PERIOD*3){main=t;if(ui!==null)ui=t;}
      lastTick=t;
      if(t-main>=STALL){
        if(!mainReported){mainReported=true;notify('应用主进程连续 30 秒无响应，请检查估价应用。');}
      }else if(ui!==null && t-ui>=STALL && t-main<PERIOD*2 && !uiReported){
        uiReported=true;notify('主窗口连续 30 秒无响应，主进程仍在运行。');
      }
    }
  };
}
const message = (content, at=Date.now()) => '【2CatPrice 应用报警】'+content+'\n时间：'+
  new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）';

function run(file){
  let config;
  const log = text => { if(process.connected)process.send({log:text},()=>{}); };
  try{config=readConfig(file);}catch(e){log(e.message);process.disconnect();return;}
  let queue=Promise.resolve();
  function notify(content, at){
    const body=message(content,at);
    queue=queue.then(()=>deliver(config,body)).catch(e=>log('飞书告警发送失败：'+e.message))
      .then(()=>delay(650)); // serialize bursts below the per-robot minute limit
  }
  const monitor=watchdog(notify), timer=setInterval(()=>monitor.tick(),PERIOD);
  process.on('message',m=>{
    if(m?.type==='beat')monitor.beat();
    if(m?.type==='ui')monitor.watchUI(m.active);
    if(m?.type==='uiBeat')monitor.uiBeat();
    if(m?.type==='alert')notify(m.text,m.at);
  });
  process.once('disconnect',()=>{clearInterval(timer);}); // finish already queued sends
}
if(require.main===module){
  if(process.argv[2]==='--test-message'){
    Promise.resolve().then(()=>deliver(readConfig(process.argv[3]), message('【测试】告警通道连通性测试，不是实际故障。')))
      .then(()=>console.log('飞书已接收测试消息（code=0）'),e=>{console.error(e.message);process.exitCode=1;});
  }else if(process.send)run(process.argv[2]);
}
module.exports={deliver,watchdog,message,PERIOD};
