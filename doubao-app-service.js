'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DoubaoAppDirect}=require('./integrations/doubao/app-direct.cjs');
const {DoubaoAppRuntime}=require('./doubao-app-runtime');
const {BEFORE_COMPOUND_PROMPT,BEFORE_DAMAGE_PROMPT,PREVIOUS_INITIAL_PROMPT,LONG_INITIAL_PROMPT,BEFORE_CONVERSATIONAL_PROMPT,CONVERSATIONAL_PROMPT,DEFAULT_INITIAL_PROMPT,DEFAULT_REQUEST_TEMPLATE,SPLIT_PRICE_PROMPT,BEFORE_MD_PROMPT,PREVIOUS_MD_PROMPT,FIRST_200_MD_PROMPT,BEFORE_KNOWLEDGE_PROMPT,BEFORE_CHAT_PROMPT,PREVIOUS_REQUEST_TEMPLATE,NAMED_REQUEST_TEMPLATE,renderRequest,recapCandidate}=require('./app/doubao-prompts');
const {DoubaoRequestQueue}=require('./app/doubao-request-queue');
const {ReplyKnowledge}=require('./app/reply-knowledge');
const {isEmptyTrimReply}=require('./app/live-price-dialog');
const {modelPrompt,readHint}=require('./app/live-model-match');
const {spokenNickname,followThanks,isFollowOnly}=require('./app/live-voice');
function addressLiveReply(input,reply){
  const nick=spokenNickname(input.name);
  if(typeof reply!=='string'||!reply.trim())return reply;
  if(isFollowOnly(input.prompt))return followThanks(input.name);
  const line=reply.trim().replace(/^收到[，。,\s]+(?=.{0,8}感谢.{0,6}关注)/u,'');
  const rest=nick&&line.startsWith(nick)?line.slice(nick.length).replace(/^(?:老板)?[，,。！!\s]+/u,''):line;
  const thanks=followThanks(input.name);
  const direct=rest.startsWith(thanks.slice(0,-1))?rest.slice(thanks.length-1):null;
  if(direct!==null&&/^(?:[，,。！!\s]|$)/u.test(direct))return thanks+direct.replace(/^[，,。！!\s]+/u,'');
  if(/^(?:谢谢|感谢)(?:你|您)?的?关注(?:[，,。！!\s]|$)/u.test(rest))
    return thanks+rest.replace(/^(?:谢谢|感谢)(?:你|您)?的?关注[，,。！!\s]*/u,'');
  if(!nick||['直播观众','没有昵称'].includes(nick))return line;
  const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
  if(norm(line).startsWith(norm(nick))||/^.{1,56}[？?].+/u.test(line)||norm(input.prompt).length>=4&&norm(line).startsWith(norm(input.prompt)))return line;
  return nick+'，'+line;
}
const MODEL_ONLY=Symbol('model-only');
const BOSS_PROMPT_HASH='68868d6002b03ab2adcb07b5f28725b6e05a2ba1515cd017e94a52427d0e37cf';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
class DoubaoAppService{
  constructor({directory,runtime=new DoubaoAppRuntime(),direct=new DoubaoAppDirect(),choosePath,wait=sleep,log}={}){
    this.log=log;
    Object.assign(this,{runtime,direct,choosePath,wait});this.file=path.join(directory,'doubao-app-settings.json');
    this.settings={appPath:'',conversationId:'',conversationTitle:'2CatPrice专用对话',initialPrompt:DEFAULT_INITIAL_PROMPT,requestTemplate:DEFAULT_REQUEST_TEMPLATE};
    this.busy=false;this.connected=false;this.uncertain=false;this.loadError='';
    this.queue=new DoubaoRequestQueue(input=>this.askNow(input));
    this.recapTurn=0;
    try{
      const raw=JSON.parse(fs.readFileSync(this.file,'utf8'));
      for(const key of Object.keys(this.settings))if(typeof raw[key]==='string')this.settings[key]=raw[key];
      // Fill the old, never-configured empty prompt once. With the template
      // setting present, an explicitly cleared initial prompt stays empty.
      if(!Object.hasOwn(raw,'requestTemplate')&&!this.settings.initialPrompt.trim())this.settings.initialPrompt=DEFAULT_INITIAL_PROMPT;
      // Upgrade exact stock versions only, including Windows line endings.
      const stockHash=require('node:crypto').createHash('sha256')
        .update(this.settings.initialPrompt.replace(/\r\n/g,'\n')).digest('hex');
      const preMerge=[
        BOSS_PROMPT_HASH, // first-turn name + mandatory title
        'b060633c99ed8b1046bcc51c1865ea2423c4c504bd3927d87e7605568eebcbdd',
        '7128b8855a3148a25ec687df36088780efacbda30466ebfb073a77995a081d32',
        'fbeabe5e10c5ee69d397de22cb97223ad91333195f2ab88c31b276c5f4fc6035',
        '4612c2fc61b981e58f10df9c60d6f14a75c26d4d3b5b7703f70c9ad472008bad',
        'f177a0653c1ecd977fa2abc16bc2a3b881fc1d0ae01eebecaa78cd819771245e',
        '17a596537da298ed5a6207db4a6aeff19dbae1702accd1f68086501291fc7b35',
        '6fe974596a6647bb5a11339f9d525ee9068312605ed133fcf6847004b6a6482d',
        '1be56359bb4d9a3153095874865746f2bc1c2217d48df065c2e33f2caf3eef42',
        '5aeeaf30630202cddc48e57157a4a846aafd3d473c78bab96c21a4354783f73a',
        '50a8db4fe0e1e0bd88bc348f3439768132c8eea6fb5d52736336b8efa429fe12',
        '7eef589c1f5d461949984aef2c04b8ea1c5d5d7f582044715e55144152e31d6d',
        '471ba51212591bf8ce1367259926a19ba943ed5e8157ee9dfb60324e1bd58389', // verbatim reply v1
        'def408e29a5d8507158d654aa07324ca51dbc7885f23d70967b6a93cdafe6373', // face-to-face v1
        '8c3c04103e39d51696e0e77e0877aa70a1bfe6d035ffeb4f738e8544596afd52', // price echo v1
        'bee1bab8b93141084c878c8df4fd95c4ff61a0aa0747098a6940bb309e6f2b5c', // recap with spoken particles
        '47429a972bde5e64078678f5b87c41c05e0be79409da185faed1c145b849987f', // recap v1
        '86ff0ecec2eb2c6d27adc7125169c3df4d2455d7ff6f01437e10c57af55c1d29', // estimate v1
        'c92aa092f09f2095bc4e459d78cb489fb10b1a746e92faaca345625515e6b613' // fixed first name / estimate wording
      ].includes(stockHash);
      if(preMerge||[BEFORE_COMPOUND_PROMPT,BEFORE_DAMAGE_PROMPT,PREVIOUS_INITIAL_PROMPT,LONG_INITIAL_PROMPT,BEFORE_CONVERSATIONAL_PROMPT,CONVERSATIONAL_PROMPT,SPLIT_PRICE_PROMPT,BEFORE_MD_PROMPT,PREVIOUS_MD_PROMPT,FIRST_200_MD_PROMPT,BEFORE_KNOWLEDGE_PROMPT,BEFORE_CHAT_PROMPT].includes(this.settings.initialPrompt))
        this.settings.initialPrompt=DEFAULT_INITIAL_PROMPT;
      if([PREVIOUS_REQUEST_TEMPLATE,NAMED_REQUEST_TEMPLATE].includes(this.settings.requestTemplate.replace(/\r\n/g,'\n')))
        this.settings.requestTemplate=DEFAULT_REQUEST_TEMPLATE;
      if(this.settings.conversationId&&!/^\d{12,24}$/.test(this.settings.conversationId))throw Error('INVALID_CONVERSATION');
      // Keep the old window without sending another initialization. Correct
      // its old address instruction on named first turns only, not the answer.
      if((stockHash===BOSS_PROMPT_HASH||raw.legacyAddress===true)&&this.settings.initialPrompt===DEFAULT_INITIAL_PROMPT)
        this.legacyAddressId=this.settings.conversationId;
      this.uncertain=raw.uncertain===true;
    }catch(e){if(e.code!=='ENOENT')this.loadError='SETTINGS_READ_FAILED';}
  }
  snapshot(){return {ok:true,connected:this.connected,busy:this.busy,queue:this.queue.snapshot(),uncertain:this.uncertain,settings:{...this.settings},managed:Boolean(this.runtime.managedPath)};}
  knowledgeStore(){return this.knowledgeDB??=new ReplyKnowledge(path.dirname(this.file))}
  knowledge(){return this.knowledgeStore().snapshot()}
  editKnowledge(input){return this.knowledgeStore().edit(input)}
  save(next=this.settings){
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const legacy=this.useLegacyAddress(next);
    const temp=this.file+'.tmp';fs.writeFileSync(temp,JSON.stringify({...next,uncertain:this.uncertain,...(legacy?{legacyAddress:true}:{})},null,2),{mode:0o600});
    fs.renameSync(temp,this.file);this.settings={...next};
    if(!legacy)this.legacyAddressId='';
  }
  useLegacyAddress(settings){
    return !!this.legacyAddressId&&settings.conversationId===this.legacyAddressId&&settings.initialPrompt===DEFAULT_INITIAL_PROMPT;
  }
  async exclusive(fn,{queued=false}={}){if(this.busy||(!queued&&this.queue.running))return {ok:false,code:'BUSY',attempted:false};this.busy=true;try{return await fn();}catch(e){return {ok:false,code:e.message,attempted:false};}finally{this.busy=false;}}
  async status(){
    if(this.loadError)return {...this.snapshot(),ok:false,code:this.loadError};
    if(this.busy)return this.snapshot();
    try{
      const appPath=await this.runtime.discover(this.settings.appPath);
      if(!appPath)return {...this.snapshot(),installed:false,code:'APP_NOT_FOUND'};
      const ready=await this.runtime.portState(appPath)==='ready';
      const probe=this.connected&&ready?await this.direct.status():null;
      if(!ready||probe?.ok===false)this.connected=false;
      return {...this.snapshot(),installed:true,detectedPath:appPath,channelReady:ready,version:probe?.version,code:probe?.ok===false?probe.code:undefined};
    }catch(e){this.connected=false;return {...this.snapshot(),ok:false,code:e.message};}
  }
  async choose(){return this.exclusive(async()=>{
    if(this.connected||this.runtime.managedPath)throw Error('DISCONNECT_FIRST');
    const appPath=await this.choosePath?.();if(!appPath)return {ok:true,cancelled:true};
    if(!await this.runtime.validate(appPath))throw Error('APP_NOT_FOUND');
    this.save({...this.settings,appPath});return this.snapshot();
  });}
  async open(input={}){return this.exclusive(async()=>{
    if(input.confirmed!==true)throw Error('CONFIRM_LOCAL_CHANNEL_REQUIRED');
    if(this.loadError)throw Error(this.loadError);
    const appPath=await this.runtime.discover(this.settings.appPath);if(!appPath)throw Error('APP_NOT_FOUND');
    this.save({...this.settings,appPath});
    await this.runtime.connect(appPath,{confirmed:true});
    this.connected=false;
    try{
    await this.direct.newWindow();
    let probe;
    const deadline=Date.now()+20000;
    while(Date.now()<deadline){
      probe=await this.direct.status();if(probe.ok){
        this.uncertain=false;
        this.save({...this.settings,conversationId:'',conversationTitle:'2CatPrice专用对话'});
        this.connected=true;return {...this.snapshot(),version:probe.version};}
      await this.wait(400);
    }
    return {...this.snapshot(),ok:false,code:probe?.code||'APP_RUNTIME_NOT_READY'};
    }finally{if(!this.connected)await this.direct.endWindow().catch(()=>{});}
  });}
  async ready(){
    if(!this.connected)throw Error('CONNECT_FIRST');
    if(this.runtime.assertChannel){try{this.runtime.assertChannel();return;}catch(e){this.connected=false;throw e;}}
    if(await this.runtime.portState(this.settings.appPath)!=='ready'){this.connected=false;throw Error('CHANNEL_CLOSED');}
  }
  async conversations(){return this.exclusive(async()=>{await this.ready();return this.direct.conversations();});}
  async configure(input={}){
    // The dynamic template applies to the next question. A changed initial
    // prompt is only sent when a new conversation is created.
    try{
      if(this.loadError)throw Error(this.loadError);
      const next={...this.settings};
      for(const key of ['initialPrompt','requestTemplate'])if(Object.hasOwn(input,key)){
        if(typeof input[key]!=='string'||input[key].length>16000)throw Error(key==='initialPrompt'?'INVALID_INITIAL_PROMPT':'INVALID_REQUEST_TEMPLATE');
        next[key]=input[key];
      }
      this.save(next);return this.snapshot();
    }catch(e){return {ok:false,code:e.message,attempted:false};}
  }
  async create(){return this.exclusive(async()=>{
    if(this.loadError)throw Error(this.loadError);
    const initialPrompt=this.settings.initialPrompt;
    await this.ready();
    this.uncertain=false;
    this.save({...this.settings,conversationId:'',conversationTitle:'2CatPrice专用对话'});
    if(!initialPrompt.trim())return {...this.snapshot(),created:false};
    const result=await this.send(initialPrompt,{initial:true});
    return {...result,stage:'initial-prompt',created:result.ok,initialPromptSent:result.ok};
  });}
  async select({id=''}={}){return this.exclusive(async()=>{
    if(this.loadError)throw Error(this.loadError);
    if(id===''){
      this.uncertain=false;this.save({...this.settings,conversationId:'',conversationTitle:'2CatPrice专用对话'});
      return this.snapshot();
    }
    if(typeof id!=='string'||!/^\d{12,24}$/.test(id))throw Error('INVALID_CONVERSATION');
    await this.ready();const result=await this.direct.conversation(id);if(!result.ok)return result;
    this.uncertain=false;this.save({...this.settings,conversationId:id,conversationTitle:result.conversation.title});return this.snapshot();
  });}
  async ask(input={}){
    if(typeof input.prompt!=='string'||!input.prompt.trim()||input.prompt.length>16000){
      this.receipt(input,'未发出','INVALID_REQUEST');
      return {ok:false,code:'INVALID_REQUEST',attempted:false};
    }
    // A speculative price supplement must never push a live model lookup
    // or a real viewer question out of the one shared conversation.
    if(input.ifIdle&&input.liveReply&&(this.busy||this.queue.running||this.queue.pending.length)){
      this.receipt(input,'预取暂缓','PREFETCH_BUSY');
      return {ok:false,code:'PREFETCH_BUSY',attempted:false,questionSent:false};
    }
    if(this.busy&&!this.queue.running){
      this.receipt(input,'未发出','BUSY');
      return {ok:false,code:'BUSY',attempted:false};
    }
    return this.submit(structuredClone(input));
  }
  // Link the feed to the local sender, not to the message body. Neither the
  // comment id nor diagnostic fields are serialised into the Doubao prompt.
  receipt(input,stage,code){
    const id=input.liveCommentId;
    if(!this.log||!Number.isSafeInteger(id)||id<=0||(!input.liveReply&&!input[MODEL_ONLY]))return;
    const kind=input[MODEL_ONLY]?'识别车型':input.purchase?'买价':input.discount?'车况':input.comparison?'对比':'咨询';
    try{this.log('直播豆包请求',{id,kind,stage,...(/^[A-Z0-9_]{2,48}$/.test(code||'')?{code}:{})});}
    catch{} // A failing diagnostic sink must not interrupt the conversation.
  }
  async submit(input){
    this.receipt(input,'排队');
    try{
      const result=await this.queue.submit(input);
      // A transport attempt is not a receipt. Count only a verified answer.
      this.receipt(input,result?.ok?'收到回复':result?.questionSent===false||result?.attempted===false?'未发出':'未确认',result?.code);
      return result;
    }catch(e){this.receipt(input,'未确认',e?.code);throw e;}
  }
  async identifyModel(text,current,liveCommentId){
    const code=(!this.connected||!current())?'LIVE_CANCELLED':this.busy&&!this.queue.running?'BUSY':'';
    if(code){
      this.receipt({liveCommentId,[MODEL_ONLY]:current},'未发出',code);
      return {ok:false,code};
    }
    // Share the fixed conversation, single sender and two pending slots.
    // Neither the normal speech template nor the knowledge base belongs here.
    const result=await this.submit({prompt:modelPrompt(text),[MODEL_ONLY]:current,liveCommentId});
    if(!current())return {ok:false,code:'LIVE_CANCELLED'};
    if(!result?.ok)return {ok:false,code:result?.code||'MODEL_FAILED'};
    const hint=readHint(result.reply);
    return hint?{ok:true,hint}:{ok:false,code:'MODEL_UNKNOWN'};
  }
  async askNow(input={}){return this.exclusive(async()=>{
    const started=performance.now();
    if(this.loadError)throw Error(this.loadError);
    if(typeof input.prompt!=='string'||!input.prompt.trim()||input.prompt.length>16000)throw Error('INVALID_REQUEST');
    if(this.uncertain)throw Error('PREVIOUS_SEND_UNCERTAIN');
    const initialPrompt=this.settings.initialPrompt;
    // Resolve the latest approved entries at dequeue, not when a comment arrived.
    // Preserve custom templates, original price facts and viewer-specific context.
    const identify=input[MODEL_ONLY];
    if(identify&&!identify())return {ok:false,code:'LIVE_CANCELLED',attempted:false};
    // Count at dequeue, not enqueue. Dropped comments, failed requests and
    // other types of work never consume one of the three eligible turns.
    const eligible=!identify&&this.settings.requestTemplate===DEFAULT_REQUEST_TEMPLATE&&recapCandidate(input);
    const recap=eligible&&this.recapTurn===0;
    const requestPrompt=identify?input.prompt:renderRequest(this.settings.requestTemplate,this.knowledgeStore().enrich(input),
      {recap,plainName:this.useLegacyAddress(this.settings)});
    if(!requestPrompt||requestPrompt.length>16000)throw Error('INVALID_REQUEST_TEMPLATE');
    await this.ready();
    const ordinary=input.liveReply&&!identify&&!input.discount&&!input.comparison&&!input.purchase&&Number.isSafeInteger(input.replyStartBy);
    const expired=()=>identify?!identify():ordinary?Date.now()>input.replyStartBy:
      (input.discount||input.comparison||input.purchase)&&Date.now()>=input.expiresAt;
    const skipped={ok:false,code:ordinary?'REPLY_EXPIRED':'QUOTE_EXPIRED',attempted:false,questionSent:false};
    if(expired())return skipped;
    // Explicit creation and lazy creation share the same persisted conversation
    // ID. Never clear that conversation between questions or replay its rules.
    let initialPromptSent=false;
    if(!this.settings.conversationId&&initialPrompt.trim()){
      const init=await this.send(initialPrompt,{initial:true});
      if(!init.ok)return {...init,stage:'initial-prompt',questionSent:false,initialPromptSent:false};
      initialPromptSent=true;
      if(expired())return {...skipped,initialPromptSent};
    }
    this.receipt(input,'调用发送');
    const result=await this.send(requestPrompt);
    if(result.ok&&eligible)this.recapTurn=(this.recapTurn+1)%3;
    // The existing "remember an uninformative trim only" rule is a playback
    // decision, never a second version of the model's answer.
    const skip=input.liveReply===true&&result.ok&&isEmptyTrimReply(input.trim,result.reply);
    return {...result,...(result.ok&&input.liveReply&&!identify&&!skip?{reply:addressLiveReply(input,result.reply)}:{}),...(skip?{skipSpeech:true}:{}),requestPrompt,messagePrompt:requestPrompt,initialPromptSent,questionSent:result.attempted!==false,endToEndMs:Math.round(performance.now()-started)};
  },{queued:true});}
  async send(prompt,{initial=false}={}){
    const started=performance.now();
    // Persist before sending: a crash must not turn into an automatic duplicate.
    this.uncertain=true;this.save();
    let result;
    try{result=await this.direct.ask({prompt,timeoutMs:45000,conversationId:this.settings.conversationId,isolateContext:false});}
    catch(e){result={ok:false,code:e.message,attempted:true};}
    if(result.ok&&!/^\d{12,24}$/.test(result.conversationId||''))result={...result,ok:false,code:'MISSING_RECEIPT',attempted:true};
    if(result.ok||result.attempted===false)this.uncertain=false;
    const next={...this.settings};
    if(result.conversationId&&/^\d{12,24}$/.test(result.conversationId)&&(!next.conversationId||next.conversationId===result.conversationId)){
      next.conversationId=result.conversationId;
      if(!this.settings.conversationId)next.conversationTitle=initial?'2CatPrice专用对话':prompt.trim().slice(0,40);
    }
    try{this.save(next);}catch(e){
      this.settings=next;this.uncertain=true;
      return {...result,ok:false,code:'SETTINGS_SAVE_FAILED',replyReceived:result.ok,saveError:e.message,...{settings:{...next},uncertain:true}};
    }
    return {...result,endToEndMs:Math.round(performance.now()-started),settings:{...this.settings},uncertain:this.uncertain};
  }
  async acknowledge(){return this.exclusive(async()=>{this.uncertain=false;this.save();return this.snapshot();});}
  async close(){return this.exclusive(async()=>{this.connected=false;await this.direct.close();const result=await this.runtime.disconnect();return {...result,ok:true,...this.snapshot()};});}
  async destroy(){
    // No resends, no broadcasts. Only restore the app this service restarted.
    await this.queue.stop();
    this.connected=false;await this.direct.close();return this.runtime.disconnect();
  }
}
module.exports={DoubaoAppService,addressLiveReply};
