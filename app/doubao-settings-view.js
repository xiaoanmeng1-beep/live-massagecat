'use strict';
(()=>{
  const api=window.desktop?.doubao,panel=document.getElementById('doubaoSettings');if(!api||!panel)return;
  const el=id=>document.getElementById('doubao'+id);
  let busy=false,connected=false,managed=false,uncertain=false,initialized=false,missingApp=false;
  let promptReady=false,promptDirty=false,promptTimer,promptSave=Promise.resolve();
  const live=el('Live');
  let liveSession=0;
  function updateLive(){
    const session=++liveSession;
    const enabled=()=>session===liveSession&&live.checked&&connected&&!uncertain;
    api.live(enabled()).catch(()=>{if(session===liveSession)message('直播车型识别未连接',true)});
    const ask=async(request,current)=>{
      const {ref,id,facts,discount,purchase}=request;
      await savePrompt();
      if(!enabled()||!current())return;
      // The main process already isolates the topic. A quote supplement
      // must not lose history merely because a renderer flag is absent.
      const prior=ref?await window.desktop.liveReplyContext({ref,id,discount,purchase}):{};
      if(!enabled()||!current())return;
      // Already in the short-term transcript. No answer and no TTS for a
      // redundant or unverifiable trim fragment without a new question.
      if(!facts&&prior.skipSpeech)return {ok:true,skipSpeech:true};
      if((discount||purchase)&&!facts&&!prior.basis)return {ok:false,code:'QUOTE_EXPIRED'};
      // The renderer passes only a spoken nickname, never an account ID or the feed.
      const result=await api.ask({...window.LiveVoices.replyInput(request,prior),liveReply:true,liveCommentId:id});
      if(!enabled()||!current())return;
      if(['PREFETCH_BUSY','REPLY_EXPIRED','BEFORE_LIVE_ENABLED','LIVE_CANCELLED'].includes(result.code))return result;
      if(['CHANNEL_CLOSED','CONNECT_FIRST','LOGIN_REQUIRED'].includes(result.code))connected=false;
      if(result.code==='PREVIOUS_SEND_UNCERTAIN')uncertain=true;
      state(result);
      if(result.ok){
        el('Reply').textContent=result.reply||'';
        el('SentText').textContent=result.requestPrompt||'';
        el('SentRequest').hidden=!el('SentText').textContent;
      }else{
        message(messages[result.code]||'豆包回复失败',true,result.code);
      }
      return {...result,...(prior.basis?{basis:prior.basis}:{}),...(prior.continuation?{continuation:true}:{})};
    };
    window.dispatchEvent(new CustomEvent('doubao-live-handler',{detail:enabled()?ask:null}));
  }
  live.onchange=updateLive;
  const messages={
    APP_NOT_FOUND:'未找到豆包，请先安装或手动选择。',
    CONFIRM_LOCAL_CHANNEL_REQUIRED:'请先确认连接。',
    APP_RUNTIME_NOT_READY:'请登录豆包并打开聊天页，再连接。',
    DOUBAO_CHAT_RUNTIME_MISSING:'请登录豆包并打开聊天页，再连接。',
    LOGIN_REQUIRED:'请先登录豆包。',CONNECT_FIRST:'请先连接豆包。',
    CHANNEL_CLOSED:'连接已断开，请重连。',
    DEBUG_PORT_IN_USE:'9225端口被占用，请处理后重试。',
    DEBUG_PORT_NOT_LOOPBACK:'通道配置异常，请退出豆包后重连。',
    APP_EXIT_TIMEOUT:'请手动退出豆包后重连。',
    APP_START_TIMEOUT:'启动超时，请检查豆包后重试。',
    CONVERSATION_NOT_FOUND:'对话不可用，请重新选择。',
    CONVERSATION_MODE_UNSUPPORTED:'请选择普通聊天，或新建对话。',
    CONVERSATION_BUSY:'上一条还在生成，请稍后。',
    CONTEXT_ISOLATION_FAILED:'上下文隔离失败，本条未发送。',
    QUEUE_REPLACED:'已跳过，优先处理较新的留言。',QUEUE_CLOSED:'已停止等待。',
    PREVIOUS_SEND_UNCERTAIN:'请先到豆包核对上次回答。',
    REPLY_TIMEOUT:'回复超时，请到豆包查看。',
    SETTINGS_SAVE_FAILED:'设置保存失败，回答已保留。',
    DISCONNECT_FIRST:'请先断开连接。',BUSY:'上一项还在处理。',
    INVALID_REQUEST:'请输入问题。',INVALID_INITIAL_PROMPT:'提示词最多16000个字符。',INVALID_REQUEST_TEMPLATE:'发送内容为空或超过16000个字符，请检查模板。',SETTINGS_READ_FAILED:'设置读取失败，详情见「更多」。'
  };
  function message(text,error=false,detail=''){
    el('Message').textContent=text;el('Message').dataset.error=String(error);
    el('ErrorDetail').textContent=detail;el('ErrorDetail').hidden=!detail;
  }
  function controls(){
    live.disabled=!connected||uncertain;
    if(live.disabled&&live.checked){live.checked=false;updateLive()}
    for(const button of panel.querySelectorAll('button'))if(!button.closest('#knowledgePanel'))button.disabled=busy;
    for(const name of ['Send','List','Use','New'])el(name).disabled=busy||!connected||(name==='Send'&&uncertain);
    el('Question').disabled=busy;el('Conversation').disabled=busy||!connected;
    el('Facts').disabled=busy;el('Context').disabled=busy;
    el('InitialPrompt').disabled=!promptReady;el('RequestTemplate').disabled=!promptReady;
    el('Acknowledge').hidden=!uncertain;
    el('Connect').hidden=connected;
    el('Disconnect').hidden=!connected&&!managed;
    el('Choose').hidden=!missingApp;
  }
  function state(result){
    if(result.code==='APP_NOT_FOUND')missingApp=true;
    else if(result.installed===true||result.connected===true)missingApp=false;
    if(typeof result.connected==='boolean')connected=result.connected;
    if(typeof result.managed==='boolean')managed=result.managed;
    if(typeof result.uncertain==='boolean')uncertain=result.uncertain;
    if(result.settings){
      const s=result.settings;
      if(!promptDirty){el('InitialPrompt').value=s.initialPrompt||'';el('RequestTemplate').value=s.requestTemplate??'';}
      promptReady=true;
      el('Selected').textContent=s.conversationId?'当前：'+s.conversationTitle:'首次发送时创建对话';
      el('Selected').title=s.conversationId||'';
      el('Selected').dataset.conversationId=s.conversationId||'';
      if(s.conversationId&&!Array.from(el('Conversation').options).some(o=>o.value===s.conversationId))el('Conversation').add(new Option(s.conversationTitle,s.conversationId));
      el('Conversation').value=s.conversationId||'';
      el('Selected').hidden=true;
    }
    el('State').textContent=connected?'已连接 · 独立窗口':'未连接';el('State').dataset.connected=String(connected);
    if(result.version)el('State').title='豆包 '+result.version+' · 普通快速聊天';
    controls();
  }
  function savePrompt(){
    clearTimeout(promptTimer);
    if(!promptDirty)return promptSave;
    const value=el('InitialPrompt').value,template=el('RequestTemplate').value;
    promptSave=promptSave.catch(()=>{}).then(async()=>{
      const result=await api.configure({initialPrompt:value,requestTemplate:template});
      if(!result.ok)throw Error(messages[result.code]||result.code||'保存失败');
      if(el('InitialPrompt').value===value&&el('RequestTemplate').value===template){promptDirty=false;el('PromptStatus').hidden=true;}
    }).catch(error=>{el('PromptStatus').hidden=false;el('PromptStatus').textContent='保存失败';el('PromptStatus').title=error.message;throw error;});
    return promptSave;
  }
  for(const name of ['InitialPrompt','RequestTemplate']){
  el(name).addEventListener('input',()=>{
    promptDirty=true;clearTimeout(promptTimer);
    el('PromptStatus').hidden=false;el('PromptStatus').textContent='保存中…';
    promptTimer=setTimeout(()=>savePrompt().catch(()=>{}),400);
  });
  el(name).addEventListener('change',()=>savePrompt().catch(()=>{}));
  }
  async function run(button,task){
    if(busy)return;busy=true;window.ButtonLoading?.setBusy(button,true);controls();message('');
    try{
      await savePrompt();
      const result=await task();state(result);
      if(result.ok===false||result.code==='APP_NOT_FOUND')message((result.stage==='initial-prompt'?'初始化失败：':'')+(messages[result.code]||'操作失败，详情见「更多」。'),true,result.code+(typeof result.error==='string'?'\n'+result.error:''));
      else message('');
      return result;
    }catch(e){message('操作失败，详情见「更多」。',true,e.message);}
    finally{busy=false;window.ButtonLoading?.setBusy(button,false);controls();}
  }
  // Only the explicit Connect click starts the local channel; panel/status reads never do.
  el('Connect').onclick=()=>run(el('Connect'),()=>api.open({confirmed:true}));
  el('Disconnect').onclick=()=>{
    live.checked=false;updateLive();
    return run(el('Disconnect'),()=>api.close());
  };
  el('Choose').onclick=()=>run(el('Choose'),async()=>{
    const result=await api.choose();if(result.ok&&!result.cancelled)missingApp=false;return result;
  });
  el('Refresh').onclick=()=>run(el('Refresh'),()=>api.status());
  el('Conversation').onchange=()=>{el('Selected').hidden=el('Conversation').value===el('Selected').dataset.conversationId;};
  el('List').onclick=()=>run(el('List'),async()=>{
    const result=await api.conversations();if(result.ok){
      el('Conversation').replaceChildren(new Option('选择对话',''));
      for(const c of result.conversations)el('Conversation').add(new Option(c.title,c.id));
      if(!result.conversations.length)el('Conversation').options[0].textContent='暂无对话';
    }
    return result;
  });
  el('Use').onclick=()=>{
    const id=el('Conversation').value;if(!id){message('请先选一个对话。',true);return;}
    run(el('Use'),()=>api.select({id}));
  };
  el('New').onclick=async()=>{
    el('Reply').textContent='';el('Timing').textContent='';
    el('SentRequest').hidden=true;el('SentText').textContent='';
    const result=await run(el('New'),()=>api.create());
    if(result?.ok&&result.created){
      el('Timing').textContent='';
      el('Selected').title+=' · 初始提示词已发送';
    }
  };
  el('Acknowledge').onclick=()=>run(el('Acknowledge'),()=>api.acknowledge());
  el('Send').onclick=async()=>{
    if(!el('Question').value.trim()){message('请输入问题。',true);return;}
    el('Reply').textContent='';el('Timing').textContent='';
    el('SentRequest').hidden=true;el('SentText').textContent='';
    const started=performance.now();const timer=setInterval(()=>{el('Timing').textContent=`${((performance.now()-started)/1000).toFixed(1)} 秒`;},100);
    try{
      const result=await run(el('Send'),()=>api.ask({prompt:el('Question').value,facts:el('Facts').value,context:el('Context').value}));
      if(result){
        el('Reply').textContent=result.reply||'';
        el('SentText').textContent=result.questionSent?result.requestPrompt||'':'';
        el('SentRequest').hidden=!el('SentText').textContent;
        const total=result.endToEndMs??result.independentTotalMs,first=result.timings?.submitToFirstTextMs;
        el('Timing').textContent=`${((total??(performance.now()-started))/1000).toFixed(1)} 秒`;
        el('Timing').title=(first!=null?`首字 ${(first/1000).toFixed(2)} 秒`:'')+(result.initialization?.sent?' · 含首次初始化':'');
        if(uncertain)message('请先到豆包核对上次回答。',true,result.code||'RESULT_UNCERTAIN');
      }
    }finally{clearInterval(timer);}
  };
  panel.addEventListener('toggle',()=>{if(panel.open&&!initialized){initialized=true;run(el('Connect'),()=>api.status());}});
  controls();
})();
