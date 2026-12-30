'use strict';
(function(root){
  const finished=new Set(['播完','取消','合成失败','播放失败','估价失败','豆包失败','新留言替换','道谢收尾',
    '重复询价','已并入报价','未入队','豆包未启用','缺少报价参考','仅记录补充','回复过期','重复留言','刷屏暂停']);
  const misses={MULTIPLE_CARS:'有多辆车，未选定单一车型',DATE:'上牌时间或年款不明确',
    AMBIGUOUS_SERIES:'多个车系符合',MODEL_CONFLICT:'车名与型号矛盾',NO_SERIES:'车系未确认',
    NO_TRIM:'没有匹配的配置',NO_YEAR_MATCH:'年份无对应车款',LOCATION:'本地地区资料不完整'};
  const order=['开始播放','开始合成','生成称呼','豆包识别车型','平台复查车型','等待豆包','豆包已回复','音频就绪','等待播报','已匹配话术','估价中','等待估价','等待回复','收到留言'];
  const labels={'开始播放':'播报中','开始合成':'语音排队 / 合成','生成称呼':'生成昵称','等待豆包':'豆包回答中','等待回复':'等豆包','新留言替换':'队满，已让位','豆包未启用':'豆包未开启'};
  class ViewerProgress{
    static finished(stage){return finished.has(stage)}
    constructor(render,trace,clock=Date.now){
      this.render=render;this.trace=trace;this.clock=clock;this.jobs=new Map();this.reset();
    }
    reset(){
      this.jobs.clear();this.last=null;this.issue=null;this.replaced=0;this.render(null);
    }
    change(event){
      const {id,stage}=event,now=this.clock();
      const prev=this.jobs.get(id);
      if(!prev&&stage!=='收到留言')return;
      if(prev?.stage===stage)return;
      const job={since:now,...prev,...event};
      this.jobs.set(id,job);
      // This is a change of route, not the end of the viewer's turn.
      if(stage==='转豆包回复'&&job.operatorDetail)this.issue={...job,at:now};
      if(finished.has(stage)){
        this.jobs.delete(id);this.last=job;
        if(stage==='新留言替换')this.replaced++;
        if(stage==='播完'&&this.issue?.id===id&&this.issue.stage==='转豆包回复'){
          this.issue={...this.issue,stage:'豆包已接话',at:now};
        }else if(stage==='已并入报价'){
          const parent=this.jobs.get(job.mergedInto);
          if(parent)parent.text=job.text;
        }else if(!['播完','道谢收尾','重复询价','仅记录补充','回复过期','重复留言','刷屏暂停'].includes(stage))this.issue={...job,at:now};
      }
      // The renderer holds only current work. Never duplicate viewer names,
      // comments or the response body in the diagnostic log.
      this.trace({id,stage,gender:job.gender,elapsedMs:now-job.since,
        code:/^[A-Z0-9_]{2,48}$/.test(job.reason||'')?job.reason:undefined});
      this.draw();
    }
    draw(){
      if(this.issue&&this.clock()-this.issue.at>=15000)this.issue=null;
      const rank=r=>{const n=order.indexOf(r.stage);return n<0?order.length:n};
      const active=[...this.jobs.values()].sort((a,b)=>rank(a)-rank(b)||a.since-b.since);
      const focus=active[0]||this.last;
      if(!focus)return this.render(null);
      const label=r=>(r.gender==='female'?'女声 · ':r.gender==='male'?'男声 · ':'')+(labels[r.stage]||r.stage);
      const message=r=>(r.name||'观众')+'：'+(r.text||'');
      const more=active.slice(1);
      const secondary=more.find(x=>x.gender!==focus.gender)||more[0];
      let reason=this.issue?.reason;
      if(this.issue?.stage==='合成失败'&&reason){
        reason=String(reason).replace(/^Error invoking remote method ['"]voice:make-live['"]:\s*(?:Error:\s*)?/i,'').trim();
      }
      if(this.issue?.stage==='未入队'&&Object.hasOwn(misses,reason))reason=misses[reason];
      if(this.issue?.stage==='估价失败'){
        reason=reason==='PROVIDER_TRIM_CONFLICT'?'瓜子没有匹配的车型、年款或动力，已跳过':
          reason==='DOUBAO_INACTIVE'?'豆包未连接，未能识别车型':
          reason==='MODEL_LOOKUP_UNAVAILABLE'?'车型识别尚未就绪':
          reason==='MODEL_INVALID_REPLY'?'豆包返回的车型信息格式有误':
          reason==='MODEL_LOOKUP_FAILED'?'车型识别请求失败':
          reason==='MODEL_REMATCH_FAILED'?'已认出车系，车型库未匹配到对应车款，未送估价':
          '平台没返回有效价格'+(reason?'（'+String(reason).slice(0,32)+'）':'');
      }
      if(this.issue?.operatorDetail&&['估价失败','未入队','转豆包回复','豆包已接话','豆包未启用'].includes(this.issue.stage))
        reason=this.issue.reason==='MODEL_REMATCH_FAILED'?'已认出车系，'+this.issue.operatorDetail+'，未送估价':this.issue.operatorDetail;
      this.render({
        title:label(focus)+(active.length?' · '+Math.floor((this.clock()-focus.since)/1000)+' 秒':''),
        message:message(focus),count:more.length?'另 '+more.length+' 条':'',
        next:secondary?label(secondary)+' · '+message(secondary):'',
        issueDetail:this.issue?.stage==='合成失败'||this.issue?.operatorDetail?reason:'',
        issue:this.issue?'#'+this.issue.id+' '+(labels[this.issue.stage]||this.issue.stage)+
          (reason?' · '+String(reason).slice(0,this.issue.operatorDetail?80:46):''):'',
        replaced:this.replaced
      });
    }
  }
  if(typeof module!=='undefined'&&module.exports)module.exports=ViewerProgress;
  else root.ViewerProgress=ViewerProgress;
})(globalThis);
