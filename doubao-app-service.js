'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DoubaoAppDirect}=require('./integrations/doubao/app-direct.cjs');
const {DoubaoAppRuntime}=require('./doubao-app-runtime');
const {conversationCue,BEFORE_COMPOUND_PROMPT,BEFORE_DAMAGE_PROMPT,PREVIOUS_INITIAL_PROMPT,LONG_INITIAL_PROMPT,BEFORE_CONVERSATIONAL_PROMPT,CONVERSATIONAL_PROMPT,DEFAULT_INITIAL_PROMPT,DEFAULT_REQUEST_TEMPLATE,SPLIT_PRICE_PROMPT,BEFORE_MD_PROMPT,PREVIOUS_MD_PROMPT,FIRST_200_MD_PROMPT,BEFORE_KNOWLEDGE_PROMPT,BEFORE_CHAT_PROMPT,PREVIOUS_REQUEST_TEMPLATE,NAMED_REQUEST_TEMPLATE,renderRequest,recapCandidate}=require('./app/doubao-prompts');
const {DoubaoRequestQueue}=require('./app/doubao-request-queue');
const {ReplyKnowledge}=require('./app/reply-knowledge');
const {PROMPT_STYLES,LIVE_PUBLIC_RULE}=require('./app/prompt-styles');
const livePublic=require('./app/live-public');
// v1.2.9 had three selectable canned prompts in addition to the Markdown
// default. Preserve the selected tone; leave hand-edited settings untouched.
const stockStyles=new Map([
  ['d669543e9ec6008abe39d390dc8e52209f87a662314bf17879269b9099cd86a7','live-chat'],
  ['19101f01cd2632eef03a8725a797afb4c44e468266490c9b8b1c48b9b4f3a260','concise'],
  ['81682f85bafca27014c266d56d713c9e1f55efffec36835c3627ae83b8d8d8c5','warm']
]);
const {isEmptyTrimReply,estimateIssue}=require('./app/live-price-dialog');
function estimateInstruction(side){
  const role=side==='buy'?'个人入手价，不是车商收车价':'收车价，不是零售价';
  return '\n这条换回直播口播。只按本条和所附同一人的前文，独立粗估现在的'+role+'。'+
    '用已知车型、年份、里程和车况，给一个大致总价范围，口头说清是粗估，两个数字用“到”连接并带元或万。'+
    '配置对不上就按同车系同年份放宽范围，说清按什么估，别认定冲突的配置。损伤算在总价里，不重复扣。'+
    '别套旧价、承诺成交、说信息不齐或估不了，不追问、不说查询过程。只回自然口语，不回JSON。';
}
const {modelPrompt,readHint}=require('./app/live-model-match');
const {addressLiveReply}=require('./app/live-voice');
const MODEL_ONLY=Symbol('model-only');
const BOSS_PROMPT_HASH='68868d6002b03ab2adcb07b5f28725b6e05a2ba1515cd017e94a52427d0e37cf';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cancelled=()=>({ok:false,code:'LIVE_CANCELLED',ignored:true,connected:false});
class DoubaoAppService{
  constructor({directory,runtime=new DoubaoAppRuntime(),direct=new DoubaoAppDirect(),choosePath,wait=sleep,log}={}){
    this.log=log;
    Object.assign(this,{runtime,direct,choosePath,wait});this.file=path.join(directory,'doubao-app-settings.json');
    this.settings={appPath:'',conversationId:'',conversationTitle:'2CatPrice专用对话',initialPrompt:DEFAULT_INITIAL_PROMPT,requestTemplate:DEFAULT_REQUEST_TEMPLATE};
    this.busy=false;this.connected=false;this.uncertain=false;this.loadError='';
    this.session=new AbortController();this.opening=null;this.closing=null;this.probeId=0;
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
      const oldStyle=stockStyles.get(stockHash);
      if(oldStyle)this.settings.initialPrompt=PROMPT_STYLES.find(s=>s.id===oldStyle).prompt;
      const preMerge=[
        '9195a627b0b349b94919016a5438f787b8c940e7f4cc83d1e4694042be35fd0e', // 1.2.9 MD
        '17026f39ebbf7587ed66cc267307abc0d62b87709ddeadc779504f9d6e17a776', // previous casual prompt
        '075014293a472fc986ae6e727dfd7f047ca2dbbc08b5b6a3adfb3e0b2c50895f', // prior conversational default
        '554f993851ac01449463c9f60499f58c7a9fe85aee8e0de0c923fb1d004737b6', // before small talk and contextual follow-ons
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
      // Only migrate the two exact prior shipped/project defaults.
      const priorDefault=['b897e464dcf10706f35a5a4c12cdc7d88aded2477cb083d92796853ba9134f83',
        '5dd92f97d5c8e54414e36c848075b956e8723f8b231da734cc1e1065a7cf6434']
        .includes(require('node:crypto').createHash('sha256').update(String(this.settings.initialPrompt)).digest('hex'));
      if(preMerge||priorDefault||[BEFORE_COMPOUND_PROMPT,BEFORE_DAMAGE_PROMPT,PREVIOUS_INITIAL_PROMPT,LONG_INITIAL_PROMPT,BEFORE_CONVERSATIONAL_PROMPT,CONVERSATIONAL_PROMPT,SPLIT_PRICE_PROMPT,BEFORE_MD_PROMPT,PREVIOUS_MD_PROMPT,FIRST_200_MD_PROMPT,BEFORE_KNOWLEDGE_PROMPT,BEFORE_CHAT_PROMPT].includes(this.settings.initialPrompt))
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
  async exclusive(fn,{queued=false}={}){
    if(this.closing||this.busy||(!queued&&this.queue.running))return {ok:false,code:'BUSY',attempted:false};
    const {signal}=this.session;
    this.busy=true;
    let cancel;
    // Disconnect is not a normal FIFO operation. Settle callers even when
    // the external application never sends a reply or closes its socket.
    const stopped=new Promise(resolve=>{
      cancel=()=>resolve(cancelled());
      signal.addEventListener('abort',cancel,{once:true});
    });
    try{
      const result=await Promise.race([fn(signal),stopped]);
      return signal.aborted?cancelled():result;
    }catch(e){return signal.aborted?cancelled():{ok:false,code:e.message,attempted:false};}
    finally{
      signal.removeEventListener('abort',cancel);
      if(!signal.aborted)this.busy=false;
    }
  }
  async styles(){return PROMPT_STYLES;}
  async status(){
    if(this.loadError)return {...this.snapshot(),ok:false,code:this.loadError};
    if(this.busy||this.closing)return this.snapshot();
    const {signal}=this.session,probeId=++this.probeId;
    const stale=()=>signal.aborted||this.opening||probeId!==this.probeId;
    try{
      const appPath=await this.runtime.discover(this.settings.appPath);
      if(stale())return this.snapshot();
      if(!appPath){this.connected=false;return {...this.snapshot(),installed:false,code:'APP_NOT_FOUND'};}
      const ready=await this.runtime.portState(appPath)==='ready';
      if(stale())return this.snapshot();
      const probe=this.connected&&ready?await this.direct.status():null;
      if(stale())return this.snapshot();
      if(!ready||probe?.ok===false)this.connected=false;
      return {...this.snapshot(),installed:true,detectedPath:appPath,channelReady:ready,version:probe?.version,code:probe?.ok===false?probe.code:undefined};
    }catch(e){if(stale())return this.snapshot();this.connected=false;return {...this.snapshot(),ok:false,code:e.message};}
  }
  async choose(){return this.exclusive(async signal=>{
    if(this.connected||this.runtime.managedPath)throw Error('DISCONNECT_FIRST');
    const appPath=await this.choosePath?.();if(!appPath)return {ok:true,cancelled:true};
    if(!await this.runtime.validate(appPath))throw Error('APP_NOT_FOUND');
    signal.throwIfAborted();this.save({...this.settings,appPath});return this.snapshot();
  });}
  async open(input={}){
    if(input.confirmed!==true)return {ok:false,code:'CONFIRM_LOCAL_CHANNEL_REQUIRED',attempted:false};
    if(this.opening)return this.opening;
    if(this.closing)return {ok:false,code:'DISCONNECTING',connected:false,attempted:false};
    // Joining a room is not a request for a second conversation.
    const reuse=input.reuseConnected===true&&this.connected;
    if(reuse&&this.queue.running)return {...this.snapshot(),uncertain:false,reused:true,initialPromptSent:false};
    const pending=this.exclusive(async signal=>{
      this.probeId++;
      if(reuse&&!this.uncertain){
        let probe;
        try{this.runtime.assertChannel?.();probe=await this.direct.status();}
        catch(e){probe={ok:false,code:e.message};}
        signal.throwIfAborted();
        if(probe.ok)return {...this.snapshot(),reused:true,initialPromptSent:false};
        this.connected=false;
        if(probe.code==='LOGIN_REQUIRED')return {...this.snapshot(),ok:false,code:probe.code};
      }
      return this.openSession(signal);
    });
    this.opening=pending;
    try{return await pending;}
    finally{if(this.opening===pending)this.opening=null;}
  }
  async openSession(signal){
    if(this.loadError)throw Error(this.loadError);
    this.connected=false;
    this.direct.releaseWindow?.();
    try{
      const appPath=await this.runtime.discover(this.settings.appPath);
      signal.throwIfAborted();
      if(!appPath)throw Error('APP_NOT_FOUND');
      this.save({...this.settings,appPath});
      await this.runtime.connect(appPath,{confirmed:true},signal);
      signal.throwIfAborted();
      let probe;
      const deadline=Date.now()+20000;
      do{
        probe=await this.direct.status();signal.throwIfAborted();
        if(probe.ok)break;
        if(probe.code==='LOGIN_REQUIRED')break;
        await this.wait(400);signal.throwIfAborted();
      }while(Date.now()<deadline);
      if(!probe.ok)return {...this.snapshot(),ok:false,code:probe.code||'APP_RUNTIME_NOT_READY'};
      const init=await this.beginConversation(signal);
      signal.throwIfAborted();
      if(!init.ok)return {...this.snapshot(),ok:false,stage:'initial-prompt',code:init.code||'INITIAL_PROMPT_FAILED',
        attempted:init.attempted,initialPromptSent:false,questionSent:false};
      this.connected=true;this.recapTurn=0;
      return {...this.snapshot(),version:probe.version,initialPromptSent:!!init.initialPromptSent,reused:false};
    }catch(e){
      return {...this.snapshot(),ok:false,code:e.message,attempted:false};
    }finally{
      if(!signal.aborted&&!this.connected)this.direct.releaseWindow?.();
    }
  }
  async ready(signal=this.session.signal){
    signal.throwIfAborted();
    if(!this.connected)throw Error('CONNECT_FIRST');
    if(this.runtime.assertChannel){try{this.runtime.assertChannel();return;}catch(e){this.connected=false;throw e;}}
    const ready=await this.runtime.portState(this.settings.appPath);
    signal.throwIfAborted();
    if(ready!=='ready'){this.connected=false;throw Error('CHANNEL_CLOSED');}
  }
  async conversations(){return this.exclusive(async signal=>{await this.ready(signal);signal.throwIfAborted();return this.direct.conversations();});}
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
  async create(){return this.exclusive(async signal=>{
    if(this.loadError)throw Error(this.loadError);
    await this.ready(signal);
    return this.beginConversation(signal);
  });}
  async beginConversation(signal){
    signal.throwIfAborted();
    const initialPrompt=this.settings.initialPrompt;
    this.uncertain=false;
    this.save({...this.settings,conversationId:'',conversationTitle:'2CatPrice专用对话'});
    if(!initialPrompt.trim())return {...this.snapshot(),created:false};
    const result=await this.send(initialPrompt,{initial:true,signal});
    return {...result,stage:'initial-prompt',created:result.ok,initialPromptSent:result.ok};
  }
  async select({id=''}={}){return this.exclusive(async signal=>{
    if(this.loadError)throw Error(this.loadError);
    if(id===''){
      this.uncertain=false;this.save({...this.settings,conversationId:'',conversationTitle:'2CatPrice专用对话'});
      return this.snapshot();
    }
    if(typeof id!=='string'||!/^\d{12,24}$/.test(id))throw Error('INVALID_CONVERSATION');
    await this.ready(signal);signal.throwIfAborted();
    const result=await this.direct.conversation(id);signal.throwIfAborted();if(!result.ok)return result;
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
    const kind=input[MODEL_ONLY]?'识别车型':input.estimate?'口头粗估':input.unpriced?'未匹配接话':input.purchase?'买价':input.discount?'车况':input.comparison?'对比':'咨询';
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
    const hint=readHint(result.reply,text);
    if(!hint&&!/^(?:```(?:json)?\s*)?\{\s*\}(?:\s*```)?$/i.test(String(result.reply||'').trim()))return {ok:false,code:'MODEL_INVALID_REPLY'};
    return hint?{ok:true,hint}:{ok:false,code:'MODEL_UNKNOWN'};
  }
  async askNow(input={}){return this.exclusive(async signal=>{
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
    // other types of work never consume a turn.
    const natural=!identify&&input.liveReply===true&&initialPrompt===DEFAULT_INITIAL_PROMPT&&this.settings.requestTemplate===DEFAULT_REQUEST_TEMPLATE;
    const mood=natural?conversationCue(input.prompt):'';
    const unpriced=!identify&&input.liveReply===true&&input.unpriced===true;
    const estimate=unpriced&&Number.isSafeInteger(input.liveCommentId)&&['buy','sell'].includes(input.estimate);
    const eligible=!unpriced&&mood!=='接梗'&&!identify&&this.settings.requestTemplate===DEFAULT_REQUEST_TEMPLATE&&recapCandidate(input);
    const recap=eligible&&this.recapTurn===3;
    // Stock sales / damage cues assume a price or ask for more details.
    // Here we have neither a verified price nor a request for a sales pitch.
    let requestPrompt=identify?input.prompt:renderRequest(this.settings.requestTemplate,unpriced?input:this.knowledgeStore().enrich(input),
      {recap,natural,mood,plainName:this.useLegacyAddress(this.settings)});
    if(!identify&&input.liveReply===true&&Number.isSafeInteger(input.liveCommentId)){
      // Keep custom initial text and existing conversation intact. No second
      // initialization and no additional request. Never apply to model JSON.
      requestPrompt=livePublic.plain(requestPrompt);
      if(estimate){
        if(!this.settings.requestTemplate.includes('{资料}')&&input.facts)
          requestPrompt+='\n车辆线索：'+livePublic.plain(input.facts);
        requestPrompt+=estimateInstruction(input.estimate);
      }else if(unpriced)requestPrompt+='\n这条换回直播口播，只回能直接念的话，不返回JSON。没有唯一车辆，别猜车或报金额。只回应留言中能确定的具体问题，不追问、不让补资料、不说信息不齐或后台流程。';
      if(!initialPrompt.includes(LIVE_PUBLIC_RULE))requestPrompt+='\n口播不提平台、软件或项目名，不引流，不追问车辆资料。';
    }
    if(!requestPrompt||requestPrompt.length>16000)throw Error('INVALID_REQUEST_TEMPLATE');
    await this.ready(signal);signal.throwIfAborted();
    const ordinary=input.liveReply&&!identify&&!input.discount&&!input.comparison&&!input.purchase&&Number.isSafeInteger(input.replyStartBy);
    const expired=()=>identify?!identify():ordinary?Date.now()>input.replyStartBy:
      (input.discount||input.comparison||input.purchase)&&Date.now()>=input.expiresAt;
    const skipped={ok:false,code:ordinary?'REPLY_EXPIRED':'QUOTE_EXPIRED',attempted:false,questionSent:false};
    if(expired())return skipped;
    // Explicit creation and lazy creation share the same persisted conversation
    // ID. Never clear that conversation between questions or replay its rules.
    let initialPromptSent=false;
    if(!this.settings.conversationId&&initialPrompt.trim()){
      const init=await this.send(initialPrompt,{initial:true,signal});signal.throwIfAborted();
      if(!init.ok)return {...init,stage:'initial-prompt',questionSent:false,initialPromptSent:false};
      initialPromptSent=true;
      if(expired())return {...skipped,initialPromptSent};
    }
    this.receipt(input,'调用发送');
    const result=await this.send(requestPrompt,{signal,expired});signal.throwIfAborted();
    if(result.ok&&eligible)this.recapTurn=(this.recapTurn+1)%8;
    // The existing "remember an uninformative trim only" rule is a playback
    // decision, never a second version of the model's answer.
    const skip=input.liveReply===true&&result.ok&&isEmptyTrimReply(input.trim,result.reply);
    // Never edit the model's reply. Only live first turns may need a vocative
    // at synthesis time. A recap instruction is not proof it was followed.
    const firstTurn=result.ok&&input.liveReply===true&&!identify&&!skip&&!input.continuation;
    const problem=estimate&&result.ok&&estimateIssue(result.reply,input.estimate);
    return {...result,...(firstTurn?{liveOpening:recap?'recap':'name'}:{}),...(skip?{skipSpeech:true}:{}),
      ...(estimate&&result.ok?(problem?{estimateIssue:problem}:{estimateOK:true}):{}),
      requestPrompt,messagePrompt:requestPrompt,initialPromptSent,questionSent:result.attempted!==false,
      endToEndMs:Math.round(performance.now()-started)};
  },{queued:true});}
  async send(prompt,{initial=false,expired=()=>false,signal=this.session.signal}={}){
    signal.throwIfAborted();
    const started=performance.now();
    // Persist before sending: a crash must not turn into an automatic duplicate.
    this.uncertain=true;this.save();
    let result;
    try{
      const conversationId=this.settings.conversationId;
      const ask=()=>this.direct.ask({prompt,timeoutMs:45000,conversationId,isolateContext:false});
      result=await ask();
      // Only a failed read BEFORE dispatch is safe to repeat.
      if(conversationId&&result.attempted===false&&(
        /^CONVERSATION_LOOKUP_HTTP_(502|503|504)$/.test(result.code)||
        result.code==='CONVERSATION_LOOKUP_FAILED'&&!result.serverCode&&
        /fetch|timeout|timed out|network|connection|aborted|unexpected end/i.test(result.error||''))){
        await this.wait(450);signal.throwIfAborted();
        if(!expired()&&conversationId===this.settings.conversationId)result=await ask();
      }
    }
    catch(e){result={ok:false,code:e.message,attempted:true};}
    // A late receipt must never overwrite the ID or uncertainty flag of
    // a later connection, even if the external sender ignored cancellation.
    signal.throwIfAborted();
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
  close(){
    if(this.closing)return this.closing;
    this.connected=false;this.opening=null;
    this.queue.stop();
    this.session.abort();this.session=new AbortController();
    this.queue=new DoubaoRequestQueue(input=>this.askNow(input));
    this.busy=false;
    // Wait only for OS launch/cleanup, never for a question or its timeout.
    // Do not race restoration against a startup which has already begun.
    this.closing=Promise.resolve().then(async()=>{
      let result;
      try{await this.direct.close?.();}
      finally{result=await this.runtime.disconnect();}
      return {...result,...this.snapshot(),uncertain:false};
    }).catch(error=>({...this.snapshot(),ok:false,code:error.message,uncertain:false}))
      .finally(()=>{this.closing=null;});
    return this.closing;
  }
  async destroy(){
    const result=await this.close();
    if(!result.ok)throw Error(result.code);
    return result;
  }
}
module.exports={DoubaoAppService,addressLiveReply};
