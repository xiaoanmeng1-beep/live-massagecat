'use strict';
const fs=require('node:fs'), path=require('node:path'), {randomUUID,createHash}=require('node:crypto');
const ResidentVoice=require('./resident-voice');
const VoiceStore=require('./voice-store');
const {reasonLabels,quoteSeconds}=require('./app/live-voice');
const speechText=require('./app/speech-text');
const {direction,replyDirection,quoteDirection,phrases}=require('./app/tts/delivery');
const {Worker}=require('node:worker_threads');
const {preset:maleB,load:loadMalePack,keyOf:voiceKey}=require('./app/tts/voice-pack');
const {install:upgradeMale,LocalRedub,prunePending}=require('./app/tts/male-upgrade');
const femalePreset=require('./app/voice-defaults/female-A.json');
const {levelQuietSpeech}=require('./app/tts/intonation');
const keywordRules=require('./app/voice-keywords');
const topicSync=require('./app/tts/topic-sync');
const topicRules=require('./app/live-topics');
const replyLibrary=require('./app/reply-library');
const scenes=['welcome','intro','quote','missing','reply'];
const retiredSeed=id=>/^(?:stock-)?(?:welcome|intro|quote|missing)-\d+$/.test(id);
const defaults=()=>({version:1,draft:null,scenes:Object.fromEntries(scenes.map(s=>[s,{
  mode:'sequence',enabled:true,rows:[]
}]))});
const validID=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
// Live playback never reuses one fixed sampling seed. Each utterance ID gets
// its own seed derived from a per-process salt, so repeated lines do not
// replay an identical waveform while the same request stays idempotent.
const liveSeedSalt=require('node:crypto').randomBytes(4).readUInt32LE(0);
const liveSeed=(id,text)=>createHash('sha256').update(liveSeedSalt+'\0'+id+'\0'+text).digest().readUInt32LE(0);
// One execution budget per live quote. It follows the active attempt across
// requeues and quality retries, but never runs while waiting for a lane.
function quoteBudget(ms,cancel,onDispatch){
  let active,timer,fired=false,remaining=ms;
  return {
    start(req){
      active=req;
      req.deadline=Date.now()+remaining;
      timer=setTimeout(()=>{fired=true;cancel()},remaining);timer.unref?.();
      onDispatch?.();
    },
    pause(){
      if(!active)return;
      clearTimeout(timer);
      remaining=Math.max(0,active.deadline-Date.now());
      delete active.deadline;active=null;
    },
    expired(){return fired||(active?Date.now()>=active.deadline:remaining<=0)}
  };
}
// Unlike a quote's execution budget, an ordinary answer's clock stops on
// first dispatch. Sound checks, lane migration and retries keep that receipt.
function replyBudget(replyStartBy){
  return {replyStartBy,started:false,start(){this.started=true},pause(){},
    expired(){return !this.started&&Date.now()>replyStartBy}};
}
const clean=(v,max)=>typeof v==='string'&&v.trim()&&v.trim().length<=max?v.trim():null;
function requireReason(k){if(!Object.hasOwn(reasonLabels,k))throw Error('请选择信息不足的拦截原因');return k}
const wavLimit=24*1024*1024;
const digest=value=>createHash('sha256').update(value).digest('hex');
// Speaker-specific calibration, not a template for any particular car or
// viewer. The full recording has a noisy lead-in, then two different deliveries.
// One complete 5.55 s utterance, aligned to the actual recording (not the
// abbreviated text in the old source row). Never edit the original recording,
// add stage directions to its transcript or split the generated speech.
const maleGuide=Object.freeze({
  refText:'打算卖车又不方便在公屏聊的，点击左上角头像私信主播。',
  refWindow:Object.freeze(['018a57d529e8cd1468ca07f949f5b6a220c41db2323b11e55e76bb3c83ffe2bc',24000,24000,157200])
});
const maleConversation=Object.freeze({...maleGuide,maleProsody:'single-v1'});
const quoteDeliveries=new Set(['chat','brief','confirm','amount']);
const originalMaleText='aa66ffac5a320feff16ee9dab6e9eac8271c70cadd35d742a72409aa7fbe8306';
// Only migrate the untouched old preset, never a user's replacement or edited transcript.
function loadFemaleSource(store){
  const saved=store.source();
  // The Windows program-only update carries no female audio. Never make
  // access to the existing library depend on a missing first-install file.
  const file=path.join(__dirname,'app/voice-defaults/female-A.wav');
  if(!fs.existsSync(file))return saved;
  if(saved){
    if(saved.name!=='羊羊 · D 段' ||
       digest(saved.refText||'')!=='a7a16af8163b34ed820c5178487bcf214db73fe44f976109d1009c2074487fa0' ||
       digest(store.sourceAudio(saved.id))!=='098fa9cc6ac834b56799fdefd03b72f019886623a0007448d40ec0071ff47c5d')return saved;
  }
  const wav=fs.readFileSync(file);
  if(digest(wav)!==femalePreset.sha256)throw Error('女声 A 参考录音校验失败');
  store.replaceSource(randomUUID(),femalePreset.name,femalePreset.seconds,wav,femalePreset.refText);
  return store.source();
}
const maleLiveDir='live-male-v1';
const sceneLimit=scene=>scene==='intro'||scene==='reply'?300:100;
class VoiceLibrary{
  constructor(directory,{stageLegacy=false}={}){
    this.root=path.join(directory,'voice-library');this.engine=path.join(directory,'qwen3-tts');
    this.clips=path.join(this.root,'clips');fs.mkdirSync(this.clips,{recursive:true});
    this.transient=new Set();
    this.replyEditor=new replyLibrary.ReplyEditor(this,sceneLimit('reply'));
    this.splitJobs=new Map();
    this.voiceProfiles=new Map();
    this.file=path.join(this.root,'library.json');
    this.store=new VoiceStore(path.join(directory,'valuation.sqlite'));
    this.reference=this.store.source(); // Existing automatic quotation voice (male), never overwritten by the female preset.
    // Local, reversible broadcast override. The editor, original source and
    // recordings are not rewritten. A stock installation has no such pack.
    const manifest=path.join(this.root,maleLiveDir,'index.json');
    if(fs.existsSync(manifest)){
      const pack=JSON.parse(fs.readFileSync(manifest,'utf8'));
      if(pack.v!==1||!Array.isArray(pack.items))throw Error('男声直播录音包格式错误');
      const matches=this.reference&&digest(this.store.sourceAudio(this.reference.id))===pack.source;
      this.liveMale={source:matches?this.reference.id:null,files:new Map(pack.items.map(r=>[r.k,r.sha]))};
    }
    this.femaleStore=new VoiceStore(path.join(this.root,'female-source.sqlite'));
    this.female=loadFemaleSource(this.femaleStore);
    const disk=this.store.read(),stored=disk?.pendingLegacySync?null:disk;
    const previous=stored||(fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):defaults());
    if(previous.scenes&&!Object.hasOwn(previous.scenes,'reply'))previous.scenes.reply=defaults().scenes.reply;
    if(previous.version!==1||!scenes.every(s=>Array.isArray(previous.scenes?.[s]?.rows)))throw Error('话术库格式异常，原文件已保留');
    this.state=structuredClone(previous);
    // Retired bundled recordings are never re-imported, including from pre-SQLite catalogs.
    let migrated=false;
    for(const scene of scenes){
      const s=this.state.scenes[scene],rows=s.rows.filter(r=>!retiredSeed(r.clip));
      if(rows.length!==s.rows.length){s.rows=rows;migrated=true}
    }
    if(this.state.draft&&retiredSeed(this.state.draft.clip)){this.state.draft=null;migrated=true}
    if(!stored&&this.state.draft)this.draftBytes=this.legacyAudio(this.state.draft.clip);
    if(!stored||migrated)this.store.save(stageLegacy?{...this.state,pendingLegacySync:true}:this.state,id=>this.legacyAudio(id));
    this.compute=new (require('./voice-compute').VoiceCompute)(this);
    this.pool=new ResidentVoice(this,{maxChannels:this.store.channelLimit()});
    if(process.platform==='win32'){
      this.health=new (require('./voice-health').VoiceHealth)(this);
      if(fs.existsSync(this.windowsWorker())){
        const {WindowsProsody}=require('./app/tts/windows-prosody');
        this.windowsProsody=new WindowsProsody(path.join(path.dirname(this.windowsWorker()),'prosody'));
      }
    }
  }
  installMaleB({isLive,log,notify}){
    const result=upgradeMale(this);
    if(result.remaining&&!this.redub){
      this.redub=new LocalRedub(this,{isLive,log,notify});
      this.redub.schedule();
    }
    return result;
  }
  installKeywordPack(){
    // The marker is committed with the recordings. User edits and deletions
    // are authoritative after the first import, even if no rows remain.
    if(this.state.keywordPackVersion>=2)return 0;
    const dir=path.join(__dirname,'app/voice-defaults/keyword-replies');
    const groups=JSON.parse(fs.readFileSync(path.join(dir,'groups.json'),'utf8'));
    const digests=JSON.parse(fs.readFileSync(path.join(dir,'sha256.json'),'utf8'));
    if(this.state.keywordPackVersion===1)return replyLibrary.updateShop(this,dir,groups.find(g=>g.id==='shop'),digests);
    const next=structuredClone(this.state),assets=new Map();
    for(const group of groups){
      const commentRule=keywordRules.configure({keywords:group.keywords,readName:true,gender:'female'});
      for(const [i,text] of group.lines.entries()){
        const file=group.id+'-'+(i+1)+'.wav',bytes=fs.readFileSync(path.join(dir,file));
        if(!clean(text,300)||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==digests[file])
          throw Error('关键词录音校验失败：'+file);
        const clip=randomUUID();
        assets.set(clip,bytes);
        next.scenes.reply.rows.push({id:randomUUID(),clip,text,voiceGender:'female',engine:'base',
          groupId:group.id,groupTitle:group.label,groupOrder:i+1,stockRule:true,commentRule});
      }
    }
    next.keywordPackVersion=2;
    this.commit(next,assets);
    return assets.size;
  }
  installQuickReplies(){return replyLibrary.install(this,sceneLimit('reply'))}
  installIdentityReplies(){return replyLibrary.installIdentity(this,sceneLimit('reply'))}
  installOpeningPack(){
    if(this.state.openingPackVersion>=1)return 0;
    const groupId='intro-female-v1',dir=path.join(__dirname,'app/voice-defaults',groupId);
    const lines=JSON.parse(fs.readFileSync(path.join(dir,'lines.json'),'utf8'));
    const next=structuredClone(this.state),rows=next.scenes.intro.rows,assets=new Map();
    if(rows.length+lines.length>sceneLimit('intro')||rows.some(row=>row.groupId===groupId))return 0;
    for(const [i,line] of lines.entries()){
      const bytes=fs.readFileSync(path.join(dir,line.file));
      if(!clean(line.text,300)||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==line.sha256)
        throw Error('开场录音校验失败：'+line.file);
      const clip=randomUUID();
      assets.set(clip,bytes);
      rows.push({id:randomUUID(),clip,text:line.text,voiceGender:'female',engine:'base',
        groupId,groupTitle:'开场介绍',groupOrder:i+1});
    }
    next.openingPackVersion=1;
    this.commit(next,assets);
    return assets.size;
  }
  installReminderPack(){
    if(this.state.reminderPackVersion>=1)return 0;
    const dir=path.join(__dirname,'app/voice-defaults/missing-male-v1');
    const lines=JSON.parse(fs.readFileSync(path.join(dir,'lines.json'),'utf8'));
    const next=structuredClone(this.state),rows=next.scenes.missing.rows,assets=new Map();
    let pack;
    // Only seed missing reasons. A saved edit or a subsequent deletion wins.
    for(const {reason,text,sha256} of lines){
      if(!Object.hasOwn(reasonLabels,reason)||!clean(text,300))throw Error('提醒录音配置有误');
      if(rows.some(r=>r.reason===reason))continue;
      if(rows.length>=sceneLimit('missing'))break;
      const file=path.join(dir,reason+'.wav');
      const bytes=fs.existsSync(file)?fs.readFileSync(file):(pack??=loadMalePack()).read(voiceKey(text)).wav;
      if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==sha256)
        throw Error('提醒录音校验失败：'+reason);
      const clip=randomUUID();
      assets.set(clip,bytes);
      rows.push({id:randomUUID(),clip,text,reason,role:'advice',voiceGender:'male',engine:'base'});
    }
    next.reminderPackVersion=1;
    this.commit(next,assets);
    return assets.size;
  }
  setChannelLimit(count){
    if(this.speed?.current)throw Error('请等测速结束再调整通道');
    this.store.saveChannelLimit(count);
    return this.pool.setMaxChannels(count);
  }
  legacyAudio(id){
    if(!validID(id))throw Error('无效录音：'+id);
    const file=path.join(this.clips,id+'.wav');
    if(fs.statSync(file).size>wavLimit)throw Error('音频过大');
    return fs.readFileSync(file);
  }
  commit(next,assets){
    topicSync.remember(next,[...this.state.scenes.intro.rows,...next.scenes.intro.rows]);
    prunePending(this,next);
    this.store.save(next,id=>{const bytes=assets?.get(id)||(this.state.draft?.clip===id&&this.draftBytes);
      if(!bytes)throw Error('缺少对应的场景录音：'+id);return bytes});
    this.state=next;
  }
  refs(state){return state?[state.draft?.clip,...scenes.flatMap(s=>state.scenes[s].rows.map(r=>r.clip))].filter(Boolean):[]}
  windowsWorker(){return path.join(process.resourcesPath||__dirname,'voice-win','valuation-voice.exe')}
  python(){return path.join(this.engine,'.venv','bin','python')}
  installed(engine='design'){
    if(process.platform==='win32'){
      if(engine!=='base'||!fs.existsSync(this.windowsWorker()))return false;
      try{return require('./app/tts/windows-model.json').files.every(f=>fs.statSync(path.join(this.engine,f.name)).size===f.size)}catch{return false}
    }
    let folder=engine==='base'?'model-base':'model';
    let files=['model.safetensors','speech_tokenizer/model.safetensors'];
    const config=path.join(this.engine,'clone-backend.json');
    if(engine==='base'&&fs.existsSync(config)){
      try{
        const choice=JSON.parse(fs.readFileSync(config,'utf8'));
        if(choice.version!==1||!['qwen3_tts','voxcpm2'].includes(choice.backend))return false;
        if(choice.backend==='voxcpm2'){folder='model-chat';files=['config.json','model.safetensors','tokenizer.json','tokenizer_config.json'];}
      }catch{return false}
    }
    return process.platform==='darwin'&&fs.existsSync(this.python())&&fs.existsSync(path.join(this.engine,'generate.py'))
      &&files.every(f=>fs.existsSync(path.join(this.engine,folder,f)));
  }
  snapshot(){return {...structuredClone(this.state),topicPending:topicSync.pending(this.state),...(this.liveMale?{liveMaleOnly:true}:{}),canGenerate:this.installed(),canClone:this.installed('base'),
    references:{male:this.reference?{...this.reference}:null,female:{...this.female}},reference:this.reference?{...this.reference}:null}}
  sourceFor(id){return id===this.female?.id&&this.female?this.female:id===this.reference?.id?this.reference:null}
  hasReference(id){return !!this.sourceFor(id)}
  setReference(file,slot='male'){
    if(!['male','female'].includes(slot))throw Error('未知声源');
    if(this.busy)throw Error('请等当前生成完成');
    if(fs.statSync(file).size>wavLimit)throw Error('参考录音太大，请截取 3 到 30 秒');
    const b=fs.readFileSync(file);
    if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')throw Error('请选择 WAV 参考录音');
    let byteRate=0,dataSize=0;
    for(let i=12;i+8<=b.length;){
      const size=b.readUInt32LE(i+4),tag=b.toString('ascii',i,i+4),start=i+8;
      if(size>b.length-start)throw Error('参考 WAV 不完整');
      if(tag==='fmt '&&size>=16)byteRate=b.readUInt32LE(start+8);
      if(tag==='data')dataSize=size;
      i=start+size+(size%2);
    }
    if(!byteRate || dataSize/byteRate<3 || dataSize/byteRate>30)throw Error('请选择 3 到 30 秒的 WAV 参考录音');
    const store=slot==='female'?this.femaleStore:this.store;
    if(slot==='male')this.redub?.interrupt();
    store.replaceSource(randomUUID(),path.basename(file),dataSize/byteRate,b);this.female=this.femaleStore.source();
    this.voiceProfiles.clear();
    this.reference=this.store.source();return this.snapshot();
  }
  setReferenceText(id,text){
    if(typeof text!=='string'||text.length>400)throw Error('参考原话最多 400 字');
    if(id===this.reference?.id&&text!==this.reference.refText)this.redub?.interrupt();
    if(!(id===this.female?.id?this.femaleStore:this.store).sourceText(id,text))throw Error('参考录音已更换');
    this.reference=this.store.source();this.female=this.femaleStore.source();
  }
  referenceAudio(id){return (id===this.female?.id?this.femaleStore:this.store).sourceAudio(id)}
  progress(){return this.job?{...this.job}:null}
  publish(stage,tokens){
    if(!this.job||(this.job.stage==='cancelling'&&stage!=='cancelled'))return;
    this.job.stage=stage;if(tokens!=null)this.job.tokens=tokens;
    this.onProgress?.(this.progress());
  }
  cancel(id){
    if(!this.job||this.job.id!==id)return false;
    if(this.job.stage==='cancelling')return true;
    this.publish('cancelling');
    this.cancelSpeech(id);
    return true;
  }
  maleBroadcastAudio(clip){
    const row=scenes.map(scene=>this.state.scenes[scene].rows.find(r=>r.clip===clip)).find(Boolean);
    if(!row||!this.liveMale||!this.reference)throw Error('男声话术或声源已变更');
    const key=digest(row.text),expected=this.liveMale.files.get(key);
    if(expected&&this.liveMale.source===this.reference.id){
      const wav=fs.readFileSync(path.join(this.root,maleLiveDir,key+'.wav'));
      if(digest(wav)!==expected)throw Error('男声话术录音校验失败');
      return wav;
    }
    // A freshly edited line or a changed male reference has no matching
    // pre-recording. Say the current wording with the current male voice.
    return this.ephemeral({id:randomUUID(),engine:'base',reference:this.reference.id,
      scene:'reply',viewerReply:true,text:row.text,question:row.groupTitle||row.commentRule?.keywords?.[0]});
  }
  audio(id){
    if(typeof id==='string'&&id.startsWith('live-male:'))return this.maleBroadcastAudio(id.slice('live-male:'.length));
    const preview=this.replyEditor.audio(id);if(preview)return preview;
    if(!this.refs(this.state).includes(id))throw Error('这条语音已失效');
    if(this.state.draft?.clip===id&&this.draftBytes)return this.draftBytes;
    return this.store.audio(id);
  }
  edit({scene,op,row,draft,mode,enabled,reason,commentRule,topicLink,ids,privateData}={}){
    if(scene==='intro'&&op==='topicImport'){
      topicSync.merge(this,ids,privateData,sceneLimit(scene));return this.snapshot();
    }
    if(!scenes.includes(scene))throw Error('请选择场景');
    const next=structuredClone(this.state),s=next.scenes[scene],i=s.rows.findIndex(r=>r.id===row);
    if(op==='saveMode'&&['sequence','random'].includes(mode))s.mode=mode;
    else if(op==='enable'&&typeof enabled==='boolean')s.enabled=enabled;
    else if(op==='remove'&&i>=0)s.rows.splice(i,1);
    else if(op==='topicLink'&&scene==='intro'&&i>=0){
      s.rows[i].topicLink=topicRules.configure(topicLink);
    }
    else if(op==='commentRule'&&i>=0){
      const rule=keywordRules.configure(commentRule);
      if(JSON.stringify(rule.keywords)!==JSON.stringify(s.rows[i].commentRule?.keywords))delete s.rows[i].stockRule;
      s.rows[i].commentRule=rule;
    }
    else if(op==='append'||op==='replace'){
      if(!next.draft||next.draft.clip!==draft)throw Error('试听稿已变化，请重新选择');
      if(op==='append'){
        if(s.rows.length>=sceneLimit(scene))throw Error('这个场景最多保存 '+sceneLimit(scene)+' 条');s.rows.push({...next.draft,id:randomUUID(),reason:scene==='missing'?requireReason(reason):undefined,role:scene==='quote'?'tail':scene==='missing'?'advice':undefined});
      }else if(i>=0){
        const old=s.rows[i],variants=scene==='intro'&&old.groupMode==='variants';
        // A replacement with different words must no longer compete with the other voice.
        const grouped=(scene==='intro'||scene==='reply')&&old.groupId&&(!variants||next.draft.text===old.text);
        s.rows[i]={...next.draft,id:row,...(old.commentRule?{commentRule:old.commentRule}:{}),
          ...(scene==='intro'&&old.topicLink?{topicLink:old.topicLink}:{}),
          ...(grouped?{groupId:old.groupId,groupTitle:old.groupTitle,groupOrder:old.groupOrder,
            ...(variants?{groupMode:'variants'}:{}),...(old.stockRule?{stockRule:true}:{})}:{}),
          reason:scene==='missing'?requireReason(old.reason):undefined,
          role:scene==='quote'?'tail':scene==='missing'?'advice':undefined};
      }else throw Error('目标话术已变化');
    }else throw Error('操作或目标话术无效');
    this.commit(next);return this.snapshot();
  }
  options(p={},live=false){
    const engine=p.engine||'design';
    if(!['design','base'].includes(engine)||!this.installed(engine))throw Error('本机未安装所选语音模型');
    if(engine==='design')return {engine,style:speechText.conversationalStyle+'\n'+(clean(p.style,400)||'普通话男声，像车行老板平常说话，价格读清楚。')};
    const src=p.reference?this.sourceFor(p.reference):this.reference;
    if(p.reference&&!src)throw Error('参考录音已更换');
    if(!src)throw Error('请先在声音来源选择参考 WAV');
    const refText=clean(p.refText??src.refText,400)||(this.isMaleB(src)?src.refText:'');
    // Warm-up, manual drafts, tests and live speech must condition on the
    // same waveform/text pair. Leave edited transcripts and custom WAVs alone.
    const align=this.compute?.platform==='win32'&&src===this.female&&
      src.refText===femalePreset.refText&&refText===femalePreset.refText&&this.isFemaleA(src);
    return {engine,refDb:src===this.female?this.femaleStore.file:this.store.file,refId:src.id,refText,
      ...(align?require('./app/tts/windows-reference').femaleA:{}),
      ...(process.platform==='win32'?{computeMode:this.compute.mode}:{})};
  }
  // VoxCPM2 supports inline delivery cues. Native Qwen reads them aloud.
  supportsDirection(req){
    if(process.platform!=='darwin'||req.engine!=='base')return false;
    try{
      const spec=JSON.parse(fs.readFileSync(path.join(this.engine,'clone-backend.json'),'utf8'));
      return spec.version===1&&spec.backend==='voxcpm2';
    }catch{return false}
  }
  // Keep explicitly supplied custom transcripts in the editor.
  useF(req){
    // A was auditioned with its transcript. Inline cues would discard that reference.
    return req.refId===this.female?.id&&!req.refText&&this.supportsDirection(req);
  }
  isMaleB(src){
    if(!src||src!==this.reference||digest(src.refText||'')!==maleB.text)return false;
    if(this.guideSource?.id!==src.id)this.guideSource={id:src.id,sha:digest(this.referenceAudio(src.id))};
    return this.guideSource.sha===maleB.source;
  }
  isFemaleA(src){
    if(!src||src!==this.female)return false;
    if(this.femaleFingerprint?.id!==src.id)this.femaleFingerprint={id:src.id,sha:digest(this.referenceAudio(src.id))};
    return this.femaleFingerprint.sha===femalePreset.sha256;
  }
  maleGuideFor(req,body=true){
    const src=this.reference;
    if(!src||req.engine!=='base'||req.refId!==src.id||req.refDb!==this.store.file||
       (req.refText&&req.refText!==src.refText))return null;
    // B was auditioned with the entire original recording AND its exact
    // transcript. Do not crop it, inject directions, or reuse the old curve.
    if(this.isMaleB(src))return {refText:src.refText};
    if(src.refText&&digest(src.refText)!==originalMaleText)return null;
    // A source replacement always gets a new ID. Only cache the fingerprint.
    if(this.guideSource?.id!==src.id)this.guideSource={id:src.id,sha:digest(this.referenceAudio(src.id))};
    if(this.guideSource.sha!==maleGuide.refWindow[0])return null;
    return body?maleConversation:maleGuide;
  }
  // Both engines accept an aligned waveform + transcript. Only VoxCPM2
  // can interpret inline directions; Qwen would speak them as literal words.
  calibratedMale(req){
    return req.engine==='base'&&req.refId===this.reference?.id&&
      (process.platform==='win32'||this.supportsDirection(req));
  }
  async warm(p){
    const opts=this.options(p,true);
    if(this.calibratedMale(opts)){
      const guide=this.maleGuideFor(opts);
      if(guide)Object.assign(opts,guide);
      else if(this.supportsDirection(opts))opts.refText='';
    }else if(this.useF(opts))opts.refText='';
    if(opts.maleProsody==='single-v1')this.windowsProsody?.start();
    const key=ResidentVoice.profileKey(opts);
    if(this.warming?.key===key)return this.warming.promise;
    if(this.warming)this.pool.cancel(this.warming.id);
    const id=randomUUID(),promise=this.pool.run({...opts,id,warm:true},2).catch(e=>{if(!e.cancelled)throw e});
    this.warming={id,key,promise};try{await promise}finally{if(this.warming?.promise===promise)this.warming=null}
  }
  async inspectTake(job,wav,refId){
    // A source is immutable under its ID. Only cache acoustic summaries,
    // never viewers' audio or text. Design mode has no reference to compare.
    const cached=this.voiceProfiles.get(refId);
    const reference=refId&&cached===undefined?this.referenceAudio(refId):null;
    const worker=job.worker=new Worker(require.resolve('./app/tts/quality-worker'),
      {workerData:{wav,reference,cached,questionLead:job.questionLead,checkLoop:job.verbatim}});
    try{
      const report=await new Promise((resolve,reject)=>{
        worker.once('message',resolve);
        worker.once('error',reject);
        worker.once('exit',()=>job.cancelled?resolve(null):reject(Error('音色检查意外中断')));
      });
      if(job.cancelled)return null;
      if(refId){
        if(!this.hasReference(refId))throw Error('参考录音已更换');
        if(reference&&!report.ref)this.pool.log?.('参考录音缺少稳定人声，仅检查音频质量');
        this.voiceProfiles.set(refId,report.ref);
      }
      return report.result;
    }finally{job.worker=null}
  }
  async checkedTake(job,input,priority,progress){
    // Keep the original deadline, voice, delivery cues and queue priority on
    // retry. A cancelled/expired job is not an acoustic failure.
    const expired=()=>job.cancelled||job.budget?.expired()||Date.now()>=input.deadline;
    let stalled=false;
    for(let attempt=0;attempt<3;attempt++){
      if(expired())return null;
      if(attempt)job.active=randomUUID();
      const seed=((input.seed??42)+attempt)>>>0;
      let bytes,result;
      job.budget?.pause();
      try{
        const delivery=input.maleProsody==='single-v1'?this.windowsProsody:null;
        delivery?.start();
        const take={...input,id:job.active,seed};
        const timing=job.timings?{id:job.active,seed,started:Date.now(),postMs:0,checkMs:0}:null;
        if(timing)job.timings.push(timing);
        if(stalled&&job.verbatim){
          // Keep reference conditioning. Change prosodic boundaries only, never split a take.
          const t=input.text.trim().replace(/[。！？!?，,；;…~～]+$/u,'');
          take.text=(attempt===1?t:t.replace(/[；;。！？!?]+/gu,'，'))+'。';
        }
        bytes=await this.pool.run(take,priority,progress,job.budget);
        // Keep the final, reshaped waveform inside the existing quality/retry
        // loop and the same live quote budget, not after those checks.
        if(delivery&&bytes!=null&&!expired()){
          const start=Date.now();
          bytes=await delivery.shape(job.active,input.text,bytes);
          if(timing)timing.postMs+=Date.now()-start;
        }
      }
      catch(e){
        // Both native engines can reject broken audio before sending a WAV.
        // Never retry cancellations, missing sources, OOM or engine errors.
        if(e.cancelled||!/^(声音异常或无声|生成了静音|语音模型未生成声音|音频异常|(?:这句|语音)异常拖长，已丢弃)/.test(e.message))throw e;
        if(e.message.startsWith('语音异常拖长，已丢弃'))stalled=true;
        result={ok:false,reason:e.message.split('，')[0]};
      }
      if(!result){
        if(expired()||bytes==null)return null;
        progress?.('checking',0);
        if(expired())return null;
        const start=Date.now();
        try{result=await this.inspectTake(job,bytes,input.refId)}
        finally{if(job.timings?.length)job.timings.at(-1).checkMs=Date.now()-start}
      }
      if(expired())return null;
      if(job.timings?.length){
        const row=job.timings.at(-1);
        row.elapsedMs=Date.now()-row.started;
        if(Number.isFinite(result.db))row.db=result.db;
        if(!result.ok)row.reason=require('./voice-speed').errorCode(result.reason);
      }
      if(result.ok)return {bytes,seed};
      if(result.reason==='语音持续哼鸣')stalled=true;
      const retry=attempt<2;
      this.pool.log?.(retry?'语音异常，换种子重试':'语音连续异常，已丢弃',{seed,...result});
      if(!retry)throw Error(result.reason+'，换种子重试两次仍异常，未采用这条录音');
      progress?.('retrying',0);
    }
  }
  // All newly synthesized speech is checked. Only the body takes get delivery
  // cues and tone adjustment; stored clips, imports and warm-ups are untouched.
  async runSpeech(req,priority,{conversational=false,progress,question,quoteF=false,body=true,budget,verbatim=false,timings}={}){
    const base=req.engine==='base';
    const female=req.refId===this.female?.id;
    // Only the conversational clone backend understands inline delivery.
    // Never add directions to a nickname, a custom transcript or a Qwen prompt.
    const male=this.calibratedMale(req);
    const standard=male?(!req.refText||req.refText===this.reference.refText):base&&this.useF(req);
    const guide=male&&standard&&this.maleGuideFor(req,body);
    const cue=body&&standard&&!guide&&this.supportsDirection(req)?(quoteF?quoteDirection:female&&conversational
      ?replyDirection(question,req.text):direction(question||req.text)):'';
    const plan=base&&body?phrases(req.text):[];
    // The opening question must be in the actual reply, not merely in the
    // viewer's message. Keep normal prices, names and saved recordings alone.
    const questionLead=(verbatim||req.quoteDelivery==='confirm')&&male&&standard&&body&&/^[^。！？!?]+[？?]\s*\S/u.test(req.text);
    const job={active:req.id,cancelled:false,worker:null,budget,questionLead,verbatim,timings};
    this.splitJobs.set(req.id,job);
    try{
      // One full utterance per attempt, also for custom transcript clones.
      // The separate nickname + saved recording path belongs to the player.
      // With aligned speech the transcript is context, never spoken input.
      // Do not combine an inline voice-design prompt with continuation.
      const input=guide?{...req,...guide}:cue?{...req,refText:'',text:'('+cue+')'+req.text}:req;
      const take=await this.checkedTake(job,input,priority,progress);
      if(job.cancelled||!take)return null;
      req.seed=take.seed;
      if(guide)req.usedGuide=true;
      let wav=Buffer.isBuffer(take.bytes)?take.bytes:Buffer.from(take.bytes);
      if(plan.some(p=>p.lower)){
        const start=Date.now();
        wav=await this.settleTone(job,wav,plan,female);
        if(timings?.length)timings.at(-1).postMs+=Date.now()-start;
      }
      if(job.cancelled)return null;
      return base&&female?levelQuietSpeech(wav):wav;
    }finally{this.splitJobs.delete(req.id)}
  }
  settleTone(job,wav,parts,female){
    // A DSP failure must not discard a usable quote or clog the live queue.
    return new Promise(resolve=>{
      try{
        const worker=job.worker=new Worker(require.resolve('./app/tts/tone-worker'),{workerData:{wav,parts,female}});
        worker.once('message',out=>resolve(out?.byteLength===wav.length?Buffer.from(out):wav));
        worker.once('error',()=>resolve(wav));
        worker.once('exit',()=>resolve(wav));
      }catch{resolve(wav)}
    });
  }
  cancelSpeech(id){
    const job=this.splitJobs?.get(id);
    if(job)job.cancelled=true;
    if(job)this.windowsProsody?.cancel(job.active);
    if(job?.worker){void job.worker.terminate();return}
    this.pool.cancel(job?.active??id);
  }
  async ephemeral(p){
    if(!validID(p?.id)||!clean(p.text,400)||this.transient.has(p.id))throw Error('播报任务无效或重复');
    if(require('./app/live-public').mentions(p.text))throw Error('这条含外部平台名，已跳过直播播报');
    const limit=quoteSeconds(p.quoteTimeoutSeconds)*1000;
    const timedAtDispatch=p.scene==='quote'&&p.deadline===undefined&&!(p.quoteId<0);
    // Explicit deadlines (idle samples and older callers) remain absolute.
    const now=Date.now(),deadline=p.scene==='quote'&&!timedAtDispatch?Math.min(now+limit,Number.isFinite(p.deadline)?p.deadline:Infinity):Infinity;
    if(deadline<=now)return null;
    const opts=this.options(p,true),quoteF=p.scene==='quote'&&this.supportsDirection(opts);
    const verbatim=p.verbatim===true&&(p.scene==='quote'||p.scene==='reply');
    const kind=verbatim?'doubao':p.scene==='quote'?'quote':p.scene==='comment'?'nickname':p.scene==='reply'?'reply':'salutation';
    const spoken=verbatim?String(p.text??'').replace(/(?:嗯[，、。…~～\s]*){2,}/gu,'嗯，'):p.text;
    const {text}=speechText.generationInput(spoken,kind,p.viewerName,s=>this.store.hasVehiclePrefix(s),p.nameAt,true,this.store?.knownVehicleNames?.());if(!text)throw Error('请填写可朗读的文字');
    if(opts.refId===this.reference?.id&&this.supportsDirection(opts)&&!this.isMaleB(this.reference)&&['missing','comment'].includes(p.scene))opts.refText='';
    this.transient.add(p.id);
    const fresh=p.scene==='reply'&&p.viewerReply===true&&Number.isSafeInteger(p.replyStartBy);
    // Queue residence is not synthesis time. Report the actual lane dispatch
    // and final check to the player, never to the model or the audition UI.
    const clock=timedAtDispatch&&p.quoteId>0&&this.onQuoteClock?phase=>{
      if(phase!=='running'&&phase!=='checking'&&phase!=='retrying')return;
      const info={key:p.id,id:p.quoteId,phase,at:Date.now()};
      queueMicrotask(()=>{try{this.onQuoteClock?.(info)}catch{/* a closed renderer must not affect the take */}});
    }:null;
    const budget=timedAtDispatch?quoteBudget(limit,()=>this.cancelLive(p.id),clock?()=>clock('running'):null):fresh?replyBudget(p.replyStartBy):null;
    const timer=fresh?setTimeout(()=>{if(budget.expired())this.cancelLive(p.id)},Math.max(1,p.replyStartBy-Date.now()+1)):
      Number.isFinite(deadline)?setTimeout(()=>this.cancelLive(p.id),Math.max(0,deadline-Date.now())):null;
    timer?.unref();
    try{
      const req={...opts,id:p.id,text,seed:liveSeed(p.id,text),clean:true};
      if(kind==='quote'&&typeof p.quoteDelivery==='string'&&quoteDeliveries.has(p.quoteDelivery))
        req.quoteDelivery=p.quoteDelivery;
      if(Number.isFinite(deadline))req.deadline=deadline;
      if(p.scene==='quote'&&Number.isSafeInteger(p.quoteId))req.quoteId=p.quoteId;
      // The pool cancels and restarts lower-priority work on a level-0
      // arrival. Real replies and prices share the top tier (2:1 within it);
      // neither can cancel the other. Idle cards stay in the background.
      const realQuote=p.scene==='quote'&&!(p.quoteId<0);
      const viewer=p.viewerReply===true&&['reply','comment','missing'].includes(p.scene);
      const priority=realQuote||viewer?0:3;
      const bytes=await this.runSpeech(req,priority,{budget,...(clock?{progress:clock}:{}),conversational:p.scene==='reply',question:p.question,
        quoteF,verbatim,body:p.scene==='quote'||p.scene==='reply'});
      if(budget?.expired())return fresh?{expiredReply:true}:{timedOut:true};
      return Date.now()<deadline?bytes:null;
    }
    catch(e){
      if(budget?.expired())return fresh?{expiredReply:true}:{timedOut:true};
      if(e.yieldedReply)return {yieldedReply:true};
      if(e.cancelled)return null;throw e
    }
    finally{budget?.pause();clearTimeout(timer);this.transient.delete(p.id)}
  }
  cancelLive(id){if(this.transient.has(id))this.cancelSpeech(id)}
  yieldWaitingReply(ids){
    if(!Array.isArray(ids)||!ids.length||ids.length>2||!ids.every(id=>validID(id)))return false;
    return this.pool.yieldWaitingReply(ids.filter(id=>this.transient.has(id)));
  }
  endLive(){for(const id of this.transient)this.cancelLive(id)}
  close(){this.speed?.cancel();this.redub?.close();this.endLive();for(const id of this.splitJobs.keys())this.cancelSpeech(id);this.pool.close();this.windowsProsody?.close();this.health?.close();this.draftBytes=null;this.state.draft=null;this.store.close();this.femaleStore.close()}
  previewInput(text){
    return speechText.generationInput(text,'body',null,s=>this.store.hasVehiclePrefix(s),undefined,true,this.store.knownVehicleNames?.());
  }
  preparePreview({text,style,engine='design',reference,refText,cleanAudio=true}={}){
    if(!['design','base'].includes(engine))throw Error('未知的生成模型');
    if(!this.installed(engine))throw Error('此机未安装所选的生成引擎，可直接播放已有话术或导入 WAV');
    text=clean(text,300);if(!text)throw Error('请填写 300 字以内的目标话术');
    const {text:spokenText,seed}=this.previewInput(text);if(!spokenText)throw Error('请填写可朗读的文字');
    if(engine==='base'){
      const src=this.sourceFor(reference);
      if(!src)throw Error('请重新选择参考 WAV');
      if(refText!=null&&(typeof refText!=='string'||refText.trim().length>400))throw Error('参考原话最多 400 字');
      refText=(refText??src.refText)?.trim()||'';
      if(src===this.reference&&refText===(src.refText||'').trim()&&this.supportsDirection({engine})&&!this.isMaleB(src))refText='';
      style='参考音色：'+src.name;
    }else{
      style=clean(style,400);if(!style)throw Error('请填写 400 字以内的语气提示词');
    }
    const req={...this.options({engine,style,reference,refText}),id:randomUUID(),text:spokenText,seed,clean:!!cleanAudio};
    return {text,style,refText,req,conversational:engine==='base'&&reference===this.female?.id};
  }
  async generate(p){
    if(this.busy)throw Error('正在生成上一条语音');
    const started=Date.now();
    const {text,style,refText,req,conversational}=this.preparePreview(p);
    const {id:clip,text:spokenText,engine,refId:reference}=req;
    const timings=this.speed?[]:undefined;
    const pendingWarm=this.warming?.id;
    let saveStarted,watch;
    const finish=(stage,error)=>{
      // Measure this take, including queueing, retries and saving. Diagnostics
      // must never turn a valid draft into an error, or obscure a real error.
      if(timings&&stage!=='cancelled'){
        const end=Date.now();
        try{this.job.measurement=this.speed.previewReport(req,timings,end-started,error,pendingWarm,
          saveStarted?end-saveStarted:0,watch?.smi)}catch{}
      }
      this.publish(stage);
    };
    this.redub?.interrupt();
    this.busy=true;
    this.job={id:clip,stage:'queued',started,tokens:0};this.publish('queued');
    try{
      watch=this.speed?.watchPreview?.(timings);
      const bytes=await this.runSpeech(req,1,{conversational,timings,progress:(s,n)=>{
        if(timings?.length)this.job.attempt=timings.length;
        this.publish(s,n);
      }});
      if(this.job.stage==='cancelling')throw Error('已取消');
      if(!bytes||bytes.length<=44)throw Error('引擎未返回有效音频');
      const mode=engine==='base'?(req.usedGuide||refText&&!this.useF(req)?'transcript':'audio-only'):'design';
      saveStarted=Date.now();
      this.commit({...this.state,draft:{clip,text,spokenText,style,seed:req.seed,engine,voiceGender:reference===this.female?.id?'female':'male',mode}});
      this.draftBytes=bytes;
      const next=this.snapshot();
      finish('complete');
      return next;
    }catch(e){if(this.job.stage==='cancelling'){finish('cancelled');return {cancelled:true}}finish('failed',e);throw e}
    finally{watch?.close();this.job=null;this.busy=false}
  }
  import(file,scene,reason){
    if(this.busy)throw Error('请等当前生成完成');
    if(scene!==undefined&&!scenes.includes(scene))throw Error('目标场景无效');
    if(scene&&this.state.scenes[scene].rows.length>=sceneLimit(scene))throw Error('这个场景最多保存 '+sceneLimit(scene)+' 条');
    if(fs.statSync(file).size>wavLimit)throw Error('请选择小于 24 MB 的 WAV 文件');
    const buf=fs.readFileSync(file);
    if(buf.length<=44||buf.toString('ascii',0,4)!=='RIFF'||buf.toString('ascii',8,12)!=='WAVE')throw Error('请选择 WAV 音频');
    const clip=randomUUID();
    const next=structuredClone(this.state),item={clip,text:path.basename(file,path.extname(file)).slice(0,300),style:'导入录音'};
    if(scene)next.scenes[scene].rows.push({...item,id:randomUUID(),reason:scene==='missing'?requireReason(reason):undefined,role:scene==='quote'?'tail':scene==='missing'?'advice':undefined});else next.draft=item;
    this.commit(next,scene?new Map([[clip,buf]]):undefined);if(!scene)this.draftBytes=buf;return this.snapshot();
  }
}
function registerVoiceIpc(ipc,library,window,dialog,log=()=>{},onQuoteTrace=()=>{}){
  library.pool.log=log;
  const handle=(key,fn)=>ipc.handle('voice:'+key,(event,arg)=>{
    if(!window()||event.sender!==window().webContents||event.senderFrame!==event.sender.mainFrame)throw Error('仅支持主窗口');
    return fn(arg);
  });
  // No automatic test synthesis. A manual test uses the same validated
  // editor fields as generate(), never raw worker requests or paths.
  handle('channels',()=>library.pool.channelStatus());
  if(library.compute){
    handle('compute',()=>library.compute.state());
    if(library.compute.platform==='win32'){
      const notify=status=>{
        const win=window();
        if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice:speed-progress',status);
      };
      library.speed=new (require('./voice-speed').VoiceSpeed)(library,{notify});
      handle('gpu-engine',choice=>library.compute.selectEngine(choice));
      handle('speed-test',p=>library.speed.run(p));
      handle('speed-cancel',()=>library.speed.cancel());
    }
    library.compute.onChange=status=>{const win=window();if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice:compute-changed',status)};
  }
  handle('set-channels',count=>library.setChannelLimit(count));
  library.pool.onChannels=status=>{const win=window();if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice:channels-changed',status)};
  handle('get',()=>library.snapshot());handle('generate',p=>library.generate(p));handle('audio',id=>library.audio(id));
  handle('preview-reply',p=>library.replyEditor.preview(p));
  handle('save-reply',p=>library.replyEditor.save(p));
  handle('clear-reply',session=>library.replyEditor.clear(session));
  const quoteStages=new Set(['开始合成','音频就绪','开始播放','播完','合成失败','播放失败','取消']);
  const stockStages={welcome:new Set(['定时已到，等待空闲','选中欢迎语','开始播放','没有欢迎语录音','播完','播放失败','被报价打断','被观众回复打断']),intro:new Set(['开始播放','播完','播放失败'])};
  handle('stock-trace',p=>{
    if(p?.scene==='intro'&&p.stage==='顺势接话'&&Object.hasOwn(topicRules.labels,p.topic)){
      log('直播间介绍：顺势接话',{场景:topicRules.labels[p.topic],
        ...(Number.isSafeInteger(p.id)&&p.id>0?{id:p.id}:{})});
      return;
    }
    if(p&&Object.hasOwn(stockStages,p.scene)&&stockStages[p.scene].has(p.stage))
      log((p.scene==='welcome'?'直播欢迎语：':'直播间介绍：')+p.stage);
  });
  handle('viewer-trace',p=>{
    if(!Number.isSafeInteger(p?.id)||p.id<1||typeof p.stage!=='string'||!/^[\u4e00-\u9fff]{2,12}$/u.test(p.stage))return;
    log('观众回复：'+p.stage,{id:p.id,
      ...(['female','male'].includes(p.gender)?{声源:p.gender==='female'?'女':'男'}:{}),
      ...(Number.isFinite(p.elapsedMs)?{耗时毫秒:Math.max(0,Math.round(p.elapsedMs))}:{}),
      ...(typeof p.code==='string'&&/^[A-Z0-9_]{2,48}$/.test(p.code)?{原因:p.code}:{})});
  });
  handle('quote-trace',p=>{
    if(!quoteStages.has(p?.stage)||!Number.isSafeInteger(p.quoteId)||!Number.isFinite(p.elapsedMs))return;
    onQuoteTrace(p);
    log('直播报价语音：'+p.stage,{id:p.quoteId,耗时毫秒:Math.max(0,Math.round(p.elapsedMs)),
      ...(typeof p.reason==='string'?{原因:p.reason.slice(0,180)}:{})});
  });
  library.onProgress=p=>{const win=window();if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice:progress',p)};
  library.onQuoteClock=p=>{const win=window();if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice:quote-clock',p)};
  handle('warm',p=>library.warm(p));handle('make-live',p=>library.ephemeral(p));handle('drop-live',id=>library.cancelLive(id));handle('end-live',()=>library.endLive());
  handle('yield-waiting-reply',ids=>library.yieldWaitingReply(ids));
  handle('progress-get',()=>library.progress());handle('cancel',id=>library.cancel(id));
  handle('reference-text',p=>library.setReferenceText(p.id,p.text));
  handle('reference-audio',id=>library.referenceAudio(id));
  handle('reference',async(slot='male')=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(window(),{title:'选择参考音色（本地 WAV）',properties:['openFile'],filters:[{name:'WAV 音频',extensions:['wav']}]});
    return canceled?null:library.setReference(filePaths[0],slot);
  });
  handle('export',async clip=>{
    const draft=library.state.draft;
    if(!draft||draft.clip!==clip)throw Error('请先生成或导入当前试听稿');
    const audio=library.audio(clip);
    const label=Array.from(draft.text).slice(0,32).join('').replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim();
    const {canceled,filePath}=await dialog.showSaveDialog(window(),{
      title:'导出当前试听稿',defaultPath:'话术-'+(label||'试听稿')+'.wav',
      filters:[{name:'WAV 音频',extensions:['wav']}]
    });
    if(canceled||!filePath)return null;
    await fs.promises.writeFile(filePath,audio);
    return path.basename(filePath);
  });
  handle('edit',p=>library.edit(p));handle('import',async target=>{
    const scene=typeof target==='string'?target:target?.scene;
    const {canceled,filePaths}=await dialog.showOpenDialog(window(),{title:scene?'添加场景录音':'导入试听稿',properties:['openFile'],filters:[{name:'WAV 音频',extensions:['wav']}]});
    return canceled?null:library.import(filePaths[0],scene,target?.reason);
  });
}
module.exports={VoiceLibrary,registerVoiceIpc};
