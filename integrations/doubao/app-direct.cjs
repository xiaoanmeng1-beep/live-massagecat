'use strict';
// Standalone transport into the signed-in Doubao desktop runtime.
// No UI input/clicks, no Codex API, no cookie export, no local model.
const {performance}=require('node:perf_hooks');
const ENDPOINT='http://127.0.0.1:9225';

class Cdp {
  constructor(url){this.url=url;this.nextId=0;this.pending=new Map();}
  async connect(){
    const url=new URL(this.url);
    if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.port!=='9225')throw Error('UNEXPECTED_DEBUG_ENDPOINT');
    this.socket=new WebSocket(this.url);
    await new Promise((resolve,reject)=>{
      const t=setTimeout(()=>{this.socket.close();reject(Error('CDP_CONNECT_TIMEOUT'));},3000);
      this.socket.addEventListener('open',()=>{clearTimeout(t);resolve();},{once:true});
      this.socket.addEventListener('error',()=>{clearTimeout(t);reject(Error('CDP_CONNECT_FAILED'));},{once:true});
      this.socket.addEventListener('close',()=>{clearTimeout(t);reject(Error('CLIENT_CLOSED'));},{once:true});
    });
    this.socket.addEventListener('message',event=>{
      const message=JSON.parse(String(event.data)),p=this.pending.get(message.id);if(!p)return;
      this.pending.delete(message.id);clearTimeout(p.timer);
      if(message.error)p.reject(Error(message.error.message));else p.resolve(message.result);
    });
    this.socket.addEventListener('close',()=>this.rejectPending('CDP_CLOSED'));
  }
  rejectPending(reason){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error(reason));}this.pending.clear();}
  send(method,params,timeoutMs=10000){return new Promise((resolve,reject)=>{
    const id=++this.nextId,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP_TIMEOUT'));},timeoutMs);
    this.pending.set(id,{resolve,reject,timer});this.socket.send(JSON.stringify({id,method,params}));
  });}
  async evaluate(expression,timeoutMs=10000){
    const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},timeoutMs);
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result?.value;
  }
  close(){this.rejectPending('CLIENT_CLOSED');this.socket?.close();}
}

// Evaluated in the authenticated app, never returns credentials to Node.
async function desktopRequest({prompt,timeoutMs=10000,inspectOnly=false,action='ask',conversationId='',isolateContext=false}){
  const began=performance.now();
  if(!['doubao:','chrome:'].includes(location.protocol)||location.hostname!=='doubao-chat')return {ok:false,code:'WRONG_APP_RUNTIME',attempted:false};
  const keys=['aid','real_aid','channel','chromium_version','client_platform','device_id','device_platform','doubao_device_platform','doubao_pc_version','fp','language','pc_version','pkg_type','region','runtime','runtime_version','samantha_web','sys_region','tea_uuid','tz_name','use-olympus-account','version_code','web_id','web_platform','web_tab_id'];
  const entry=performance.getEntriesByType('resource').slice().reverse().find(e=>{
    try{const u=new URL(e.name);return u.origin==='https://www.doubao.com'&&u.pathname.startsWith('/im/')&&u.searchParams.get('aid')==='582478'&&u.searchParams.has('device_id');}catch{return false;}
  });
  if(!entry)return {ok:false,code:'APP_RUNTIME_NOT_READY',attempted:false};
  const source=new URL(entry.name).searchParams,params=new URLSearchParams();
  for(const key of keys)if(source.has(key))params.set(key,source.get(key));
  const signedIn=localStorage.getItem('flow_tea_user_id');
  if(!signedIn||signedIn==='0')return {ok:false,code:'LOGIN_REQUIRED',attempted:false};
  if(inspectOnly)return {ok:true,source:'doubao-app-direct',aid:params.get('aid'),version:params.get('doubao_pc_version')||params.get('pc_version'),runtimeReady:true};
  if(conversationId&&!/^\d{12,24}$/.test(conversationId))return {ok:false,code:'INVALID_CONVERSATION',attempted:false};
  // Only expose conversation identifiers/titles, never the app's auth state.
  if(action==='list'){
    const uid=localStorage.getItem('flow_tea_user_id');
    if(!uid||uid==='0')return {ok:false,code:'LOGIN_REQUIRED',attempted:false};
    const conversations=new Map();
    const visit=data=>{
      for(const c of data?.conversations||[]){
        const id=String(c.conversation_id||'');
        if(/^\d{12,24}$/.test(id)&&!conversations.has(id))conversations.set(id,{id,title:String(c.name||'未命名对话').slice(0,120)});
      }
      for(const group of [...(data?.projects||[]),...(data?.devices||[])])visit(group);
    };
    for(const entry of await indexedDB.databases()){
      if(!entry.name?.startsWith('DoubaoPC_'))continue;
      const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(entry.name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      try{
        if(!db.objectStoreNames.contains('conversationListDataSnapshots'))continue;
        const rows=await new Promise((resolve,reject)=>{const r=db.transaction('conversationListDataSnapshots','readonly').objectStore('conversationListDataSnapshots').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        for(const row of rows)if(String(row.uid)===String(uid))visit(row.data);
      }finally{db.close();}
    }
    return {ok:true,conversations:[...conversations.values()],source:'app-session-cache'};
  }
  let isolatedSectionId='',isolationMs=0;
  if(conversationId){
    try{
      const lookupDeadline=performance.now()+Math.min(timeoutMs,8000);
      while(true){
      const response=await fetch('https://www.doubao.com/im/conversation/batch_get?'+params,{
        method:'POST',credentials:'include',headers:{'content-type':'application/json; encoding=utf-8'},signal:AbortSignal.timeout(Math.max(1,Math.ceil(lookupDeadline-performance.now()))),
        body:JSON.stringify({cmd:1111,uplink_body:{batch_get_conv_info_uplink_body:{conversation_id:[conversationId],option:{recent_message_count_per_conv:4},ext:{}}},sequence_id:crypto.randomUUID(),channel:2,version:'1'})
      });
      if(!response.ok)return {ok:false,code:'CONVERSATION_LOOKUP_HTTP_'+response.status,attempted:false};
      const result=await response.json();
      if(result.status_code&&String(result.status_code)!=='0')return {ok:false,code:'CONVERSATION_LOOKUP_FAILED',serverCode:result.status_code,error:String(result.status_desc||'').slice(0,200),attempted:false};
      const item=result.downlink_body?.batch_get_conv_info_downlink_body?.conversation_info_list?.find(c=>String(c.conversation_id)===conversationId);
      if(!item)return {ok:false,code:'CONVERSATION_NOT_FOUND',attempted:false};
      let extra={};try{extra=JSON.parse(item.extra||'{}');}catch{}
      // Do not silently convert an existing Work/Agent task into fast chat.
      if(String(extra.mode_id)!=='1')return {ok:false,code:'CONVERSATION_MODE_UNSUPPORTED',attempted:false};
      const last=(item.messages||[]).slice().sort((a,b)=>BigInt(a.index_in_conv||0)>BigInt(b.index_in_conv||0)?-1:1)[0];
      const active=Boolean(last?.user_type===1||(last?.user_type===2&&String(last.ext?.is_finish)!=='1'&&last.ext?.is_interrupted!=='true'));
      if(action==='get')return {ok:true,conversation:{id:conversationId,title:String(item.name||'未命名对话').slice(0,120),busy:active}};
      if(!active)break;
      // SSE text completes before the server persists the reply (observed live).
      // Wait for that write; never resend the question or invent a new chat.
      if(performance.now()+300>=lookupDeadline)return {ok:false,code:'CONVERSATION_BUSY',serverState:{userType:last?.user_type,finish:last?.ext?.is_finish,index:last?.index_in_conv},attempted:false};
      await new Promise(resolve=>setTimeout(resolve,300));
      }
    }catch(e){return {ok:false,code:'CONVERSATION_LOOKUP_FAILED',error:String(e.message),attempted:false};}
  }
  if(conversationId&&isolateContext){
    const isolationStarted=performance.now();
    try{
      // Desktop clearConversationContext uses this route (cmd 2101). It starts
      // a new context section in the SAME conversation, without deleting chat
      // history. Never continue with old history when isolation fails.
      const response=await fetch('https://www.doubao.com/im/message/clear_context?'+params,{
        method:'POST',credentials:'include',headers:{'content-type':'application/json; encoding=utf-8'},signal:AbortSignal.timeout(8000),
        body:JSON.stringify({cmd:2101,uplink_body:{clear_msg_context_uplink_body:{conversation_id:conversationId,conversation_type:3,scene_type:0,reason:0}},sequence_id:crypto.randomUUID(),channel:2,version:'1'})
      });
      if(!response.ok)return {ok:false,code:'CONTEXT_ISOLATION_FAILED',attempted:false,httpStatus:response.status};
      const result=await response.json();
      isolatedSectionId=String(result.downlink_body?.clear_msg_context_downlink_body?.new_section_id||'');
      if(String(result.status_code)!=='0'||!/^\d{12,24}$/.test(isolatedSectionId))return {ok:false,code:'CONTEXT_ISOLATION_FAILED',attempted:false,serverCode:result.status_code};
      isolationMs=Math.round(performance.now()-isolationStarted);
    }catch(e){return {ok:false,code:'CONTEXT_ISOLATION_FAILED',attempted:false,error:String(e.message)};}
  }
  const uuid=()=>crypto.randomUUID(),localMessageId=uuid(),init={need_ack_conversation:true};
  const general={action:0,thread_local_message_id:[localMessageId],runtime_type:1,agent_task_param:{runtime_type:1},agent_task_param_change:{runtime_changed:false,device_changed:false,sandbox_auth_type_changed:false},need_modify_conversation:false,task_input_json:JSON.stringify({schema_version:1,project_context:{}})};
  const body={
    client_meta:{local_conversation_id:'local_'+Date.now()+'_'+uuid(),conversation_id:'',bot_id:'7338286299411103781',last_section_id:'',last_message_index:null},
    messages:[{local_message_id:localMessageId,content_block:[{block_type:10000,content:{text_block:{text:prompt}},block_id:uuid()}],message_status:0}],
    option:{create_time_ms:Date.now(),agent_mode:2,need_deep_think:0,unique_key:uuid(),recovery_option:{is_recovery:false,req_create_time_sec:Math.floor(Date.now()/1000),append_sse_event_scene:0},need_create_conversation:true,is_old_user:true,message_from:0,sse_recv_event_options:{support_chunk_delta:true},general_task_param:general,conversation_init_option:init,conversation_init_ext:{mode_id:'1',model_item_key:'0'}},
    ext:{general_task_param:JSON.stringify(general),use_deep_think:'0',agent_mode:'2',sub_conv_firstmet_type:'1',collection_id:'',is_finish:'1',conversation_init_option:JSON.stringify(init),commerce_credit_config_enable:'0'},user_context:[]
  };
  if(conversationId){
    body.client_meta.conversation_id=conversationId;
    if(isolatedSectionId)body.client_meta.last_section_id=isolatedSectionId;
    body.option.need_create_conversation=false;
    delete body.option.conversation_init_option;
    delete body.option.conversation_init_ext;
  }
  let textDelta='';
  const state={ok:false,attempted:false,reply:'',conversationId:'',runId:'',events:[],source:'doubao-app-direct',mode:'快速',localMessageId,uiActions:0,codexRequired:false,contextIsolated:isolateContext,isolatedSectionId,isolationMs};
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),timeoutMs);let reader,first=null,sent;
  const finish=(code)=>({...state,code,timings:{prepareMs:Math.round(sent-began),submitToFirstTextMs:first,submitToCompleteMs:state.ok?Math.round(performance.now()-sent):null,totalMs:Math.round(performance.now()-began)}});
  try{
    sent=performance.now();state.attempted=true;
    const response=await fetch('https://api5-normal-gl.doubao.com/chat/completion?'+params,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:ac.signal});
    state.httpStatus=response.status;
    if(!response.ok){state.error=(await response.text()).slice(0,500);return finish('HTTP_ERROR');}
    if(!response.headers.get('content-type')?.includes('text/event-stream')){state.error=(await response.text()).slice(0,500);return finish('NOT_EVENT_STREAM');}
    reader=response.body.getReader();const decoder=new TextDecoder();let buffer='';
    while(true){
      const {done,value}=await reader.read();if(done)break;
      buffer+=decoder.decode(value,{stream:true}).replace(/\r\n/g,'\n');let index;
      while((index=buffer.indexOf('\n\n'))>=0){
        const frame=buffer.slice(0,index);buffer=buffer.slice(index+2);
        const event=frame.split('\n').find(l=>l.startsWith('event:'))?.slice(6).trim()||'';
        const raw=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('');
        if(!raw)continue;let data;try{data=JSON.parse(raw);}catch{continue;}
        state.events.push({event,atMs:Math.round(performance.now()-sent),...(event==='SSE_REPLY_END'?{endType:data.end_type,finish:data.msg_finish_attr}:{}),...(event==='STREAM_MSG_NOTIFY'?{blockTypes:data.content?.content_block?.map(b=>b.block_type)}:{})});
        if(event==='SSE_ACK'){
          state.conversationId=String(data.ack_client_meta?.conversation_id||'');state.runId=String(data.query_list?.[0]?.question_id||'');
          if(conversationId&&state.conversationId!==conversationId)return finish('CONVERSATION_RECEIPT_MISMATCH');
        }
        if(event==='CHUNK_DELTA'&&typeof data.text==='string')textDelta+=data.text;
        if(event==='STREAM_CHUNK')for(const op of data.patch_op||[])for(const block of op.patch_value?.content_block||[]){
          if(block.block_type===10000&&block.content?.text_block?.text){state.reply+=block.content.text_block.text;if(first===null)first=Math.round(performance.now()-sent);}
        }
        if(event==='STREAM_MSG_NOTIFY'){
          for(const block of data.content?.content_block||[])if(block.block_type===10000&&block.content?.text_block?.text&&!state.reply){state.reply=block.content.text_block.text;if(first===null)first=Math.round(performance.now()-sent);}
        }
        if(event==='SSE_REPLY_END'){
          // Only finalize at the server end marker. A conversation preview
          // can be a 100-character prefix, not the complete spoken answer.
          if(data.end_type===1&&data.msg_finish_attr?.brief){
            const preview=data.msg_finish_attr.brief.trim();
            let body=state.reply.trim();
            const prefix=preview.replace(/(?:…+|\.{3})$/u,'').trimEnd();
            // The first fragment can be delivered in a separate text block.
            // Join only when all of the server's preview matches exactly.
            if(prefix.length&&textDelta){
              const delta=textDelta.trimEnd();
              for(let k=0;k<=Math.min(body.length,prefix.length-1);k++){
                const candidate=body.slice(0,k)+delta;
                if(candidate.startsWith(prefix)&&candidate.length>body.length){
                  body=candidate;break;
                }
              }
            }
            const longer=prefix.length>0&&body.length>prefix.length&&body.startsWith(prefix);
            state.reply=longer?body:preview;
            state.textSource=longer?'full_body':'brief';
            state.bodyLength=body.length;
            state.briefLength=preview.length;
            state.ok=Boolean(state.conversationId&&state.runId);
            state.completion='server_reply_text_end';state.auxiliaryStreamAwaited=false;
            return finish(state.ok?'OK':'MISSING_RECEIPT');
          }
          if(data.end_type===3){state.ok=Boolean(state.reply&&state.conversationId&&state.runId);state.completion='server_stream_end';return finish(state.ok?'OK':'EMPTY_REPLY');}
        }
        if(event==='STREAM_ERROR'){state.error={code:data.error_code,message:data.error_msg};return finish('STREAM_ERROR');}
      }
    }
    return finish('INCOMPLETE_STREAM');
  }catch(error){state.error=String(error.message);return finish(ac.signal.aborted?'REPLY_TIMEOUT':'REQUEST_ERROR');}
  finally{clearTimeout(timer);try{await reader?.cancel();}catch{}}
}

class DoubaoAppDirect {
  constructor(){this.busy=false;this.liveTarget=null;this.clients=new Set();this.session=new AbortController();}
  // Borrow the existing chat window. Only an explicit reconnection may
  // choose a different window; never create or close the user's window.
  releaseWindow(){
    this.session.abort();this.session=new AbortController();this.busy=false;this.liveTarget=null;
    for(const client of this.clients)client.close();
    this.clients.clear();
  }
  done(client){if(client){this.clients.delete(client);client.close();}}
  async connect(){
    const {signal}=this.session;
    const response=await fetch(ENDPOINT+'/json/list',{signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])});
    if(!response.ok)throw Error('CDP_DISCOVERY_HTTP_'+response.status);
    const targets=await response.json();
    signal.throwIfAborted();
    const target=targets.find(t=>{try{const u=new URL(t.url);return (!this.liveTarget||t.id===this.liveTarget)&&t.type==='page'&&['doubao:','chrome:'].includes(u.protocol)&&u.hostname==='doubao-chat'&&/^\/chat(?:\/|$)/.test(u.pathname);}catch{return false;}});
    if(!target?.webSocketDebuggerUrl)throw Error('DOUBAO_CHAT_RUNTIME_MISSING');
    const client=new Cdp(target.webSocketDebuggerUrl);this.clients.add(client);
    try{
      await client.connect();signal.throwIfAborted();
      if(this.liveTarget&&this.liveTarget!==target.id)throw Error('DOUBAO_CHAT_RUNTIME_MISSING');
      this.liveTarget=target.id;
      return client;
    }catch(error){this.done(client);throw error;}
  }
  async status(){let c;try{c=await this.connect();return await c.evaluate('('+desktopRequest.toString()+')({inspectOnly:true})');}catch(e){return {ok:false,code:String(e.message),open:false};}finally{this.done(c);}}
  async open(){return this.status();}
  async conversations(){return this.read({action:'list'});}
  async conversation(id){return typeof id==='string'&&/^\d{12,24}$/.test(id)?this.read({action:'get',conversationId:id}):{ok:false,code:'INVALID_CONVERSATION',attempted:false};}
  async read(input){let c;try{c=await this.connect();return await c.evaluate('('+desktopRequest.toString()+')('+JSON.stringify(input)+')',12000);}catch(e){return {ok:false,code:String(e.message),attempted:false};}finally{this.done(c);}}
  async ask({prompt,timeoutMs=45000,conversationId='',isolateContext=false}={}){
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>16000||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>180000)return {ok:false,code:'INVALID_REQUEST',attempted:false};
    if(typeof conversationId!=='string'||(conversationId&&!/^\d{12,24}$/.test(conversationId)))return {ok:false,code:'INVALID_CONVERSATION',attempted:false};
    if(typeof isolateContext!=='boolean')return {ok:false,code:'INVALID_REQUEST',attempted:false};
    if(this.busy)return {ok:false,code:'BUSY',attempted:false};
    this.busy=true;const session=this.session,start=performance.now();let c,attempted=false;
    try{c=await this.connect();attempted=true;const value=await c.evaluate('('+desktopRequest.toString()+')('+JSON.stringify({prompt,timeoutMs,conversationId,isolateContext})+')',timeoutMs+22000);return {...value,independentTotalMs:Math.round(performance.now()-start)};}
    catch(e){return {ok:false,code:String(e.message),attempted,independentTotalMs:Math.round(performance.now()-start)};}
    finally{this.done(c);if(session===this.session)this.busy=false;}
  }
  async close(){this.releaseWindow();return {closed:true,appKeptRunning:true};}
  destroy(){this.releaseWindow();}
}
module.exports={DoubaoAppDirect,Cdp,desktopRequest};
