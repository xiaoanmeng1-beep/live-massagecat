'use strict';
(()=>{
  const panel=document.getElementById('voicePanel'),api=window.desktop;
  if(!panel||!api?.getVoices)return;
  const el=id=>document.getElementById('voice'+id);
  let library,busy=false,action='',statusEpoch=0;
  const rules=window.LiveVoices,storeKey='live-voice-rules-v2';let prefs={};
  try{
    const value=JSON.parse(localStorage.getItem(storeKey));
    if(value&&typeof value==='object'&&!Array.isArray(value))prefs=value;
  }catch{}
  const currentTemplates=()=>rules.quoteTemplates(prefs.templates||library?.quoteTemplates);
  function save(value=prefs){try{localStorage.setItem(storeKey,JSON.stringify(value));return true}catch{return false}}
  const channels=el('Channels'),channelHint=el('ChannelHint');
  let channelState=null,channelEvents=0,channelSaving=false;
  function drawChannels(status,error=''){
    channelState=status;
    channels.value=String(status?.max??1);channels.disabled=!status||channelSaving;
    channelHint.textContent=error||(status?.max===1&&status.count===2?status.reason:
      status?.max===2?(status.count===2?'双通道已启用':'当前单通道：'+status.reason):'');
    channelHint.hidden=!channelHint.textContent;
  }
  api.onVoiceChannels(status=>{channelEvents++;drawChannels(status)});
  api.getVoiceChannels().then(status=>{if(!channelEvents)drawChannels(status)})
    .catch(e=>{if(!channelEvents)drawChannels(null,'读取合成通道数失败：'+e.message)});
  channels.onchange=async()=>{
    const n=Number(channels.value),priorEvents=channelEvents;
    channelSaving=true;channels.disabled=true;
    try{
      const status=await api.setVoiceChannels(n);
      channelSaving=false;drawChannels(channelEvents===priorEvents?status:channelState);
    }catch(e){channelSaving=false;drawChannels(channelState,'保存合成通道数失败：'+e.message)}
  };
  const timeoutInput=el('QuoteTimeout'),timeoutHint=el('TimeoutHint');
  timeoutInput.min=rules.quoteTimeout.min;timeoutInput.max=rules.quoteTimeout.max;
  timeoutInput.value=rules.quoteSeconds(prefs.quoteTimeoutSeconds);
  function commitTimeout(){
    const old=rules.quoteSeconds(prefs.quoteTimeoutSeconds),n=timeoutInput.valueAsNumber;
    let error='';
    if(!rules.validQuoteSeconds(n))error=`请输入 ${timeoutInput.min}～${timeoutInput.max} 的整数秒数，当前仍为 ${old} 秒。`;
    else if(n!==old){prefs.quoteTimeoutSeconds=n;if(!save()){prefs.quoteTimeoutSeconds=old;error='保存失败，当前仍为 '+old+' 秒。'}}
    timeoutInput.value=rules.quoteSeconds(prefs.quoteTimeoutSeconds);timeoutHint.textContent=error;timeoutHint.hidden=!error;
  }
  timeoutInput.addEventListener('change',commitTimeout);
  timeoutInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();timeoutInput.blur()}});
  const gender=()=>el('Gender').value==='female'?'female':'male';
  const chosen=()=>gender()==='female'?library?.references?.female:library?.reference;
  const profile=()=>({engine:el('Model').value,style:el('Style').value,reference:chosen()?.id,refText:el('RefText').value});
  let warmEpoch=0,warmState="";
  function warm(live=false){
    const source=live&&library?.canClone&&(library.reference||library.references?.female);
    const p=source?{engine:'base',reference:source.id,refText:source.refText}:profile(),seq=++warmEpoch;
    if(!library||!(p.engine==='base'?library.canClone&&(source||chosen()):library.canGenerate))return;
    el('Engine').textContent=warmState='正在预热本机语音模型…';
    api.warmVoice(p).then(()=>{if(seq===warmEpoch)el('Engine').textContent=warmState='模型已预热 · 直播和试听共用'}).catch(e=>{if(seq===warmEpoch)el('Engine').textContent=warmState='预热失败：'+e.message});
  }
  const progressCard=document.getElementById('viewerProgress');
  const progress=progressCard&&window.ViewerProgress?new window.ViewerProgress(info=>{
    progressCard.hidden=!info;
    if(!info)return;
    for(const [suffix,text] of Object.entries({Stage:info.title,Count:info.count,Text:info.message,Next:info.next,Issue:info.issue})){
      const target=document.getElementById('viewerProgress'+suffix);
      if(target.textContent!==text)target.textContent=text;
      const title=suffix==='Issue'&&info.issueDetail?info.issueDetail:text;
      if(target.title!==title)target.title=title;
    }
  },event=>api.traceViewerReply?.(event)?.catch(()=>{})):null;
  const player=new rules.LivePlayer({
    engineTimesQuotes:true,quoteClock:!!api.onQuoteClock,
    continuousPlayback:prefs.continuousPlayback,playbackGapMs:prefs.playbackGapMs,
    yieldWaitingReply:ids=>api.yieldWaitingReply(ids).catch(()=>{}),
    replyWidth:()=>channelState?.sharedModel&&channelState.max===2&&channelState.count===2?2:1,
    readReplyContext:req=>api.liveReplyContext(req),
    onViewer:event=>progress?.change(event),
    answered:({ref,id,question,answer})=>api.liveAnswered({ref,id,question,answer}),
    trace:event=>{(event.scene?api.traceLiveStock(event):api.traceLiveQuote(event)).catch(()=>{})},
    release:p=>api.boardVoice({type:'release',...p}),
    synth:(...args)=>api.makeLiveVoice(rules.liveSpeechRequest(library,profile(),...args)),
    abort:id=>api.dropLiveVoice(id).catch(()=>{}),settings:()=>({...prefs,templates:currentTemplates()}),
    load:(id,item)=>item.bytes||(item.reference?api.voiceReferenceAudio(id):api.voiceAudio(id)),report:msg=>{el('Playing').textContent=msg},
    prime:(bytes,prefix)=>window.VoicePlayer.primeWav(bytes,prefix),
    play(bytes,done,tag){
      const started=()=>player.playing(tag);
      const scene=tag.preview ? undefined : tag.scene;
      if(tag.prefixBytes)return window.VoicePlayer.playWavPair(tag.prefixBytes,bytes,done,started,scene,tag.flow);
      return window.VoicePlayer.playWav(bytes,done,started,scene,tag.flow);
    }
  });
  const continuous=el('Continuous'),gap=el('Gap'),resetGap=el('GapReset'),flowHint=el('FlowHint');
  function drawPlayback(){
    const ms=player.playbackGapMs;
    continuous.checked=player.continuousPlayback;
    el('GapControls').hidden=!continuous.checked;
    gap.disabled=!continuous.checked;
    gap.value=ms==null?gap.defaultValue:String(ms/1000);
    const value=ms==null?'自动':(ms/1000).toFixed(1)+' 秒';
    el('GapValue').textContent=value;
    gap.setAttribute('aria-valuetext',value);
    resetGap.disabled=ms==null||!continuous.checked;
  }
  function savePlayback(change){
    const next={...prefs,...change};
    const saved=save(next);
    if(saved){prefs=next;player.setPlayback(prefs)}
    drawPlayback();
    flowHint.hidden=saved;
    flowHint.textContent=saved?'':'播放设置保存失败，仍用原设置。';
  }
  continuous.onchange=()=>savePlayback({continuousPlayback:continuous.checked});
  gap.oninput=()=>savePlayback({playbackGapMs:Math.round(gap.valueAsNumber*1000)});
  resetGap.onclick=()=>savePlayback({playbackGapMs:null});
  drawPlayback();
  window.addEventListener('doubao-live-handler',e=>player.setReplyHandler(e.detail||null));
  // Each visible recording owns its controls and cursor. Opening the settings does
  // not read every WAV into memory; closed banks never fetch their recordings.
  const widgets=new Map(),observer=new IntersectionObserver(entries=>{
    for(const e of entries)if(e.isIntersecting)widgets.get(e.target)?.load();
  });
  function clearAudio(slot){
    const w=widgets.get(slot);if(!w)return;
    widgets.delete(slot);observer.unobserve(slot);
    if(player.current?.audition===w)player.stop(false);
    w.audio.onplay=w.audio.onpause=w.audio.onended=w.audio.onerror=null;
    w.audio.pause();window.VoicePlayer.outputRoute?.release(w.audio);w.audio.removeAttribute('src');w.audio.load();
    if(w.url)URL.revokeObjectURL(w.url);slot.replaceChildren();
  }
  function showAudio(slot,item,isReference=false){
    const old=widgets.get(slot);
    if(old&&item?.clip===old.clip)return;
    clearAudio(slot);if(!item)return;
    const audio=document.createElement('audio'),replay=document.createElement('button');
    audio.controls=true;audio.preload='metadata';audio.className='voice-audio';
    audio.setAttribute('aria-label',item.text+' 播放器');replay.type='button';replay.textContent='从头重听';
    const w={clip:item.clip,audio,loading:null,url:null};
    const release=()=>{if(player.current?.audition===w){player.stop(false);player.drain()}};
    audio.onplay=()=>{if(audio.paused||player.current?.audition===w)return;
      player.stop(false);player.current={preview:true,audition:w,clip:item.clip};
      player.cleanup=()=>audio.pause();player.report('正在播放：'+item.text);
    };
    audio.onpause=()=>{if(audio.paused)release()};audio.onended=release;
    audio.onerror=()=>{release();note('这条 WAV 播放失败。')};
    w.load=()=>{
      if(w.url)return Promise.resolve(true);
      if(!w.loading)w.loading=(isReference?api.voiceReferenceAudio(item.clip):api.voiceAudio(item.clip)).then(async bytes=>{
        if(widgets.get(slot)!==w)return false;
        await window.VoicePlayer.outputRoute?.element(audio,false);
        if(widgets.get(slot)!==w)return false;
        audio.src=w.url=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));return true;
      }).catch(err=>{if(widgets.get(slot)===w)note('录音读取失败：'+err.message);return false}).finally(()=>{w.loading=null});
      return w.loading;
    };
    replay.onclick=window.ButtonLoading.wrap(async()=>{if(await w.load()&&widgets.get(slot)===w){audio.currentTime=0;return audio.play().catch(e=>note(e.message))}});
    widgets.set(slot,w);slot.append(audio,replay);observer.observe(slot);
  }
  const note=s=>{el('Note').textContent=s};
  let job=null,progressEvents=0;
  const stages={queued:'排队等待（含模型预热）',waiting:'先生成直播报价，随后继续试听',loading:'加载模型',preparing:'准备声音',generating:'正在合成',finishing:'整理试听音频',checking:'检查音色',retrying:'语音异常，正在重新生成',cancelling:'正在取消'};
  function drawJob(){
    el('Job').hidden=!job;if(!job)return;
    const stage=job.stage,secs=Math.max(0,Math.floor((Date.now()-job.started)/1000));
    const n={loading:1,preparing:2,generating:3,finishing:4}[stage];
    if(n)el('JobBar').value=n;else el('JobBar').removeAttribute('value');
    const step=n?n+'/4 · ':'';
    el('JobText').textContent=(job.attempt>1?'第 '+job.attempt+' 次 · ':'')+step+(stages[stage]||'处理中')+
      (stage==='generating'?' · 已合成约 '+(job.tokens/12.5).toFixed(1)+' 秒音频':'')+' · 已用 '+secs+' 秒';
    el('Cancel').disabled=stage==='cancelling';
  }
  function updateJob(p){
    job=p&&stages[p.stage]?p:null;drawJob();buttons();
    if(!job&&p&&action!=='generate'){
      api.getVoices().then(s=>{library=s;render()}).catch(e=>note(e.message));
      note(p.stage==='complete'?'新试听稿已就绪。':p.stage==='cancelled'?'已取消，上一条试听稿保留。':'生成失败。');
    }
  }
  api.onVoiceProgress(p=>{progressEvents++;updateJob(p)});
  api.onMaleVoiceUpdated?.(changes=>{
    let changed=false;
    for(const {scene,previous,row} of changes){
      const bank=library?.scenes?.[scene];
      const i=bank?.rows.findIndex(r=>r.id===row.id&&r.clip===previous&&r.text===row.text);
      if(i>=0){bank.rows[i]=row;changed=true}
    }
    if(changed)render();
  });
  api.getVoiceProgress().then(p=>{if(!progressEvents&&p)updateJob(p)}).catch(()=>{});
  el('Cancel').onclick=window.ButtonLoading.wrap(async()=>{if(!job)return;el('Cancel').disabled=true;try{await api.cancelVoice(job.id)}catch(e){note(e.message);drawJob()}});
  const base=()=>el('Model').value==='base';
  if(['base','design'].includes(prefs.engine))el('Model').value=prefs.engine;
  el('Model').onchange=()=>{prefs.engine=el('Model').value;save();note('');render();warm()};
  // When not live, preheat what the Windows operator is going to audition.
  // The automatic broadcast still preheats the male quote profile.
  function warmSelected(){warm(player.auto||!base()||api.audioDriver?.platform!=='win32'||!chosen())}
  window.addEventListener('voice-gpu-switched',()=>{warmState='';warmSelected()});
  panel.addEventListener('toggle',()=>{if(panel.open&&!player.auto)warm()});
  el('Gender').value=prefs.manualVoiceGender==='female'?'female':'male';
  el('Gender').onchange=()=>{prefs.manualVoiceGender=gender();save();el('RefText').value=chosen()?.refText||'';note('');warmState='';render();warm()};
  el('RefText').oninput=()=>{buttons();const src=chosen();if(src){src.refText=el('RefText').value;api.saveVoiceRefText(src.id,src.refText).catch(e=>note(e.message))}};
  el('PickReference').onclick=window.ButtonLoading.wrap(()=>work('reference',async()=>{
    const next=await api.chooseVoiceReference(gender());
    if(next){el('RefText').value='';setTimeout(warm,0)}
    return next;
  },'已选参考录音，可以直接生成。'));
  for(const key of ['Style','Text']){
    const field=el(key),store='voice-editor-v1-'+key;
    try{const value=localStorage.getItem(store);if(value!==null)field.value=value}catch{}
    field.addEventListener('input',()=>{try{localStorage.setItem(store,field.value)}catch{};buttons()});
  }
  const names={welcome:'欢迎语',intro:'直播间介绍',quote:'估车报价',reply:'关键词回复',missing:'旧提醒录音'};
  const banks=new Map(),pendingConfirm=new WeakSet();
  async function confirmEdit(button,message,task){
    if(pendingConfirm.has(button))return;
    pendingConfirm.add(button);
    try{
      // Waiting for a decision is not a running write. Start the spinner only
      // after confirmation; keep the existing right-side confirmation intact.
      if(await window.RightFeedback.confirm(message))return await window.ButtonLoading.run(button,task);
    }catch(e){note('操作失败：'+e.message)}
    finally{pendingConfirm.delete(button)}
  }
  function append(scene){
    if(library?.draft)return edit(scene,{op:'append',draft:library.draft.clip,reason:banks.get(scene)?.reason?.value},'试听稿已加入「'+names[scene]+'」。');
  }
  for(const [scene,name] of Object.entries(names)){
    const bank=el('BankTemplate').content.firstElementChild.cloneNode(true);
    bank.dataset.bank=scene;bank.setAttribute('aria-label',name);bank.querySelector('h3').textContent=name;
    const parts={nodes:new Map()};
    const detail=document.createElement('details'),summary=document.createElement('summary');summary.textContent='管理话术';detail.append(summary);
    parts.detail=detail;
    for(const node of Array.from(bank.children).slice(1))detail.append(node);
    bank.append(detail);
    const info=document.createElement('p');info.className='voice-rule-hint';bank.querySelector('header').after(info);
    info.textContent={welcome:'空档欢迎 · 读最近进房观众昵称（最多5字，跳过表情）· 每分钟最多一次',intro:'报价等介绍播完 · 观众回复可插播',quote:'上主卡才播 · 两辆车穿插一条回复 · 每播完三次报价，接一条本组录音',missing:'仅保留试听，不再自动播报或触发关键词。'}[scene];
    if(scene==='reply')info.textContent='同一条留言只随机播一条，不参与暖场。';
    if(scene==='quote'){
      const ed=document.createElement('textarea');ed.setAttribute('aria-label','报价主句模板，每行一句');ed.rows=3;ed.value=currentTemplates().join('\n');
      const label=document.createElement('label'),title=document.createElement('span');
      const refreshTitle=()=>{title.textContent=currentTemplates()===rules.templates?'自动接话示例 · 编辑后按自定义句子播':'自定义报价 · 每行一句'};
      ed.onchange=()=>{const v=ed.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
        if(!v.length||v.length>12||v.some(x=>x.length>90||!x.includes('{车系}')||!x.includes('{价格}'))){ed.value=currentTemplates().join('\n');note('每句都要有 {车系} 和 {价格}，最多 12 句。');return}prefs.templates=v;save();refreshTitle()};
      parts.templates=ed;parts.refreshTitle=refreshTitle;refreshTitle();label.append(title,ed);summary.after(label);
    }
    if(scene==='missing'){
      const select=document.createElement('select');select.setAttribute('aria-label','拦截原因');
      for(const [code,title] of Object.entries(rules.reasonLabels))select.add(new Option(title,code));
      const label=document.createElement('label');label.textContent='拦截原因';label.append(select);summary.after(label);
      parts.reason=select;select.onchange=()=>{if(library)renderBank(scene,parts)};

    }

    for(const key of ['import','append','count'])parts[key]=bank.querySelector('[data-'+key+']');
    parts.rows=bank.querySelector('ol');parts.rows.setAttribute('aria-label',name+'录音列表');
    if(scene==='reply'&&window.ReplyManagement&&api.saveReply){
      const manager=document.createElement('div'),audio=document.createElement('details'),heading=document.createElement('summary');
      manager.id='replyManager';heading.textContent='逐条录音与 WAV 导入';
      parts.audio=audio;
      audio.append(heading,parts.rows,parts.import.parentElement);detail.append(manager,audio);
      parts.groupView=window.ReplyManagement.replies(manager,{showAudio,clearAudio,commit:state=>{library=state;render()}});
    }
    parts.import.onclick=window.ButtonLoading.wrap(()=>work('import',()=>api.importVoice(scene,parts.reason?.value),'录音已添加到「'+name+'」。'));
    parts.append.onclick=window.ButtonLoading.wrap(()=>append(scene));
    const target=document.createElement('button');target.type='button';target.textContent=name;
    target.dataset.target=scene;target.onclick=window.ButtonLoading.wrap(()=>append(scene));parts.target=target;el('DraftTargets').append(target);
    if(scene==='missing'){
      // Old recordings stay searchable and playable by hand, not a target
      // for newly generated replies or keyword assignment.
      parts.archive=bank;parts.import.parentElement.remove();target.remove();
    }
    banks.set(scene,parts);el('Banks').append(bank);
  }
  // Search the library, not just mounted rows: the missing-info selector
  // hides other reasons. Keep the original editors, audio and ordering intact.
  const search=el('Search'),results=el('SearchResults');
  const searchKey=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
  function showMatches(){
    const query=searchKey(search.value);
    results.replaceChildren();results.hidden=!query;
    if(!query)return;
    const add=(title,text,terms,jump)=>{
      if(![title,text,...terms].some(value=>searchKey(value).includes(query)))return;
      const item=document.createElement('button'),label=document.createElement('small');
      item.type='button';label.textContent=title;item.append(label,text);
      item.onclick=()=>{
        search.value='';showMatches();
        const target=jump();
        if(!target)return;
        panel.querySelector('.voice-search-hit')?.classList.remove('voice-search-hit');
        target.classList.add('voice-search-hit');
        if(target.tagName==='LI')target.tabIndex=-1;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
        target.addEventListener('blur',()=>target.classList.remove('voice-search-hit'),{once:true});
      };
      results.append(item);
    };
    if(library)for(const [scene,b] of banks){
      const ed=b.templates;
      if(ed)ed.value.split('\n').forEach((line,i)=>add('估车报价 · 主句 '+(i+1),line,[],()=>{
        b.detail.open=true;
        const start=ed.value.split('\n').slice(0,i).reduce((total,s)=>total+s.length+1,0);
        ed.setSelectionRange(start,start+line.length);return ed;
      }));
      for(const row of library.scenes[scene].rows){
        const title=[names[scene],rules.reasonLabels[row.reason],row.groupTitle,
          row.voiceGender==='female'?'女声':row.voiceGender==='male'?'男声':''].filter(Boolean).join(' · ');
        const links=(row.topicLink?.topics||[]).map(k=>window.LiveTopics.labels[k]);
        add(title,row.text,[...(row.commentRule?.keywords||[]),...links],()=>{
          b.detail.open=true;
          if(b.audio)b.audio.open=true;
          if(b.reason&&b.reason.value!==row.reason){
            b.reason.value=row.reason;renderBank(scene,b);
          }
          return b.nodes.get(row.id)?.li;
        });
      }
    }
    if(!results.childElementCount)results.textContent=library?'没有匹配的话术':'正在读取话术…';
    results.scrollTop=0;
  }
  search.oninput=showMatches;
  search.onkeydown=e=>{
    if(!e.isComposing&&e.key==='Enter'){
      e.preventDefault();results.querySelector('button')?.click();
    }
  };
  function buttons(){
    const ready=base()?library?.canClone&&chosen():library?.canGenerate&&el('Style').value.trim();
    el('Generate').disabled=busy||!!job||!ready||!el('Text').value.trim();
    el('Model').disabled=busy||!library;el('Gender').disabled=busy||!!job||!library;
    el('PickReference').disabled=busy||!library?.canClone;
    el('RefText').disabled=busy;
    el('DesignFields').hidden=base();el('BaseFields').hidden=!base();
    el('Generate').textContent=action==='generate'?'正在本机生成…':'生成试听稿';
    el('Import').disabled=busy||!library;
    el('Export').disabled=busy||!library?.draft;
    for(const b of banks.values()){
      b.import.disabled=busy||!library;
      b.append.disabled=b.target.disabled=busy||!library?.draft;
    }
    el('Auto').disabled=!library;
  }
  function render(){
    buttons();if(!library)return;player.update(library);
    const femaleOption=el('Gender').querySelector('option[value="female"]');
    if(femaleOption)femaleOption.textContent='女声 · '+(library.references?.female?.name||'参考录音');
    const ref=chosen();
    showAudio(el('RefSlot'),base()&&ref?{clip:ref.id,text:ref.name}:null,true);
    showAudio(el('DraftSlot'),library.draft);
    el('RefName').textContent=ref?ref.name+' · '+ref.seconds.toFixed(1)+' 秒'+(ref.seconds<5?'（偏短）':''):'尚未上传参考 WAV';
    el('Engine').textContent=(base()?library.canClone:library.canGenerate)?(warmState||'本机 Qwen3 · 离线生成'):'本机未安装所选的生成引擎。已有语音可直接播放，也可导入其他电脑生成的 WAV。';
    el('Draft').hidden=!library.draft;el('DraftText').textContent=library.draft?.text||'';
    for(const [scene,b] of banks)renderBank(scene,b);
    showMatches();
  }
  function renderBank(scene,b){
    const all=library.scenes[scene].rows,reason=b.reason?.value;
    if(b.archive)b.archive.hidden=all.length===0;
    b.refreshTitle?.();
    b.groupView?.(all);
    const rows=reason?rules.rowsForReason(all,reason):all;
    const category=rules.reasonLabels[reason],list=b.rows;
    b.count.textContent=all.length+' 条';
    if(scene==='intro'&&all.some(r=>r.groupMode==='variants')){
      const scripts=new Set(all.map(r=>r.groupMode==='variants'?r.groupId:r.id));
      b.count.textContent=scripts.size+' 段 · '+all.length+' 条录音';
    }
    if(category){
      b.count.textContent=all.length+' 条 · 本类 '+rows.length+' 条';
      b.target.textContent=names[scene]+' · '+category;
    }
    if(scene==='intro'&&b.syncKey!==JSON.stringify(library.topicPending||[])){
      b.syncKey=JSON.stringify(library.topicPending||[]);b.sync?.remove();
      if(library.topicPending?.length){
        const box=b.sync=document.createElement('details'),head=document.createElement('summary');
        head.textContent='可补充话术 · '+library.topicPending.length+' 组';box.append(head);
        const note=document.createElement('p');note.textContent='旧库缺项可能是你删过的，只勾选想新增的。默认男声 B，同时补女声 A 请先选 .2cat 文件。';box.append(note);
        const file=document.createElement('input');file.type='file';file.accept='.2cat';box.append(file);
        const inputs=library.topicPending.map(t=>{
          const label=document.createElement('label'),c=document.createElement('input');
          label.style.display='block';c.type='checkbox';c.value=t.id;label.append(c,document.createTextNode(t.text));box.append(label);return c;
        });
        const button=document.createElement('button');button.type='button';button.textContent='仅添加勾选项';
        button.onclick=()=>work('edit',async()=>{
          const ids=inputs.filter(c=>c.checked).map(c=>c.value),f=file.files[0];
          if(!ids.length)throw Error('请先勾选话术');
          if(f&&f.size>64000000)throw Error('文件过大');
          return api.editVoice({scene,op:'topicImport',ids,privateData:f?JSON.parse(await f.text()):null});
        },'已补充所选话术。');
        box.append(button);list.before(box);
      }
    }
    const keep=new Set(rows.map(r=>r.id));
    for(const [id,n] of b.nodes)if(!keep.has(id)){clearAudio(n.slot);n.li.remove();b.nodes.delete(id)}
    if(!rows.length){
      if(!b.empty){b.empty=document.createElement('li');list.append(b.empty)}
      b.empty.textContent=category?'「'+category+'」暂无录音。':'这个场景还没有录音。';return;
    }
    b.empty?.remove();b.empty=null;
    rows.forEach((r,i)=>{
      let n=b.nodes.get(r.id);
      if(!n){
        const li=document.createElement('li'),p=document.createElement('p'),slot=document.createElement('div'),actions=document.createElement('div');
        actions.className='voice-actions';slot.dataset.playerRow=r.id;
        const replace=document.createElement('button'),remove=document.createElement('button'),keyword=document.createElement('button');
        replace.type=remove.type=keyword.type='button';replace.textContent='用试听稿替换';remove.textContent='删除';keyword.dataset.keywordButton='';
        actions.append(replace,keyword,remove);li.append(p,slot,actions);
        const editor=b.archive?null:window.VoiceKeywordEditor.mount({parent:li,button:keyword,save:rule=>saveRule(scene,r.id,'commentRule',rule)});
        if(b.archive){replace.remove();keyword.remove()}
        let topics;
        if(scene==='intro'){
          const button=document.createElement('button');actions.insertBefore(button,remove);
          topics=window.VoiceKeywordEditor.mountTopics({parent:li,button,save:link=>saveRule(scene,r.id,'topicLink',link)});
        }
        n={li,p,slot,replace,remove,keyword,editor,topics};b.nodes.set(r.id,n);
      }
      if(list.children[i]!==n.li)list.insertBefore(n.li,list.children[i]||null);
      const tag=r.groupMode==='variants'?(r.voiceGender==='female'?'女声':'男声'):r.groupOrder;
      n.p.textContent=(i+1)+'. '+(r.groupTitle?'【'+r.groupTitle+' · '+tag+'】':'')+r.text;showAudio(n.slot,r);
      n.replace.disabled=busy||!library.draft;n.remove.disabled=busy;
      n.keyword.disabled=busy;n.editor?.update(r);
      n.topics?.update(r,busy);
      n.replace.onclick=()=>confirmEdit(n.replace,'用当前试听稿替换第 '+(i+1)+' 条？',
        ()=>edit(scene,{op:'replace',row:r.id,draft:library.draft.clip,reason:r.reason},'已替换，顺序不变。'));
      n.remove.onclick=()=>confirmEdit(n.remove,'删除第 '+(i+1)+' 条录音？',()=>edit(scene,{op:'remove',row:r.id},'已删除。'));
    });
  }
  async function work(kind,call,msg){
    if(busy)return;busy=true;action=kind;note(kind==='generate'?'正在合成，请稍等。成功后可试听再入库。':'');render();
    try{const next=await call();if(next?.cancelled){note('已取消生成，上一条试听稿保留。')}else if(next){library=next;note(msg)}return next}catch(e){note('操作失败：'+e.message)}
    finally{busy=false;action='';render()}
  }
  const edit=(scene,payload,msg)=>work('edit',()=>api.editVoice({scene,...payload}),msg);
  async function saveRule(scene,row,op,value){
    if(busy)return false;busy=true;note('');render();
    try{library=await api.editVoice({scene,op,row,[op]:value});return true}
    finally{busy=false;render()}
  }
  const previewInput=()=>({...(base()
    ?{engine:'base',refText:el('RefText').value,reference:chosen()?.id}
    :{engine:'design',style:el('Style').value}),text:el('Text').value,cleanAudio:el('Clean').checked});
  window.getVoicePreviewInput=previewInput;
  el('Generate').onclick=window.ButtonLoading.wrap(()=>
    work('generate',()=>api.generateVoice(previewInput()),'新试听稿已就绪，尚未加入任何场景。'));
  el('Import').onclick=window.ButtonLoading.wrap(()=>work('import',()=>api.importVoice(),'录音已导入试听区。'));
  el('Export').onclick=window.ButtonLoading.wrap(async()=>{
    if(busy||!library?.draft)return;
    busy=true;render();
    try{const name=await api.exportVoice(library.draft.clip);if(name)note('已导出：'+name)}
    catch(e){note('导出失败：'+e.message)}
    finally{busy=false;render()}
  });
  let announcedRoom='';
  function announceRoom(){const room=player.auto&&library?player.room:'';
    if(room!==announcedRoom){announcedRoom=room;progress?.reset();api.boardVoice({type:'room',room})}}
  function setAuto(on){
    el('Auto').checked=on;
    if(player.auto===on){if(on)warm(true);return}
    player.setAuto(on);announceRoom();if(player.auto)warm(true);else api.endLiveVoices();
    note(player.auto?(player.room?'自动播报已开启。':'已开启，等待直播间进入采集状态。'):'自动播报已关闭。')};
  el('Auto').onchange=()=>setAuto(el('Auto').checked);
  window.enableLiveVoice=current=>{
    if(library)setAuto(true);
    else void libraryReady.then(()=>{if(library&&current())setAuto(true)});
  };
  function sync(s){player.live(rules.livePlaybackRoom(s,player.room));announceRoom()}
  api.onLiveStatus(s=>{statusEpoch++;sync(s)});
  api.getLiveStatus().then(s=>{if(!statusEpoch)sync(s)}).catch(()=>{});
  api.onVoiceCue(({scene,room,...event})=>player.cue(scene,room,event));
  api.onQuoteClock?.(data=>player.quotePhase(data));
  api.onLiveComment?.(event=>player.comment(event));
  if(progress)api.onQuoteBoard?.(({current})=>{
    if(current?.id>0&&progress.jobs.get(current.id)?.stage==='等待估价')progress.change({id:current.id,stage:'估价中'});
  });
  const timer=setInterval(()=>{player.tick();if(job)drawJob();if(progress&&!progressCard.hidden)progress.draw()},1000);
  window.addEventListener('pagehide',()=>{clearInterval(timer);player.setAuto(false);announceRoom();for(const slot of widgets.keys())clearAudio(slot);observer.disconnect();api.endLiveVoices()},{once:true});
  buttons();const libraryReady=api.getVoices().then(state=>{if(!state?.scenes)return;library=state;
    // An explicitly imported script revision replaces an older local template override once.
    // Subsequent edits in this window remain authoritative until another approved import.
    if(state.quoteTemplatesRevision&&state.quoteTemplatesRevision!==prefs.quoteTemplatesRevision&&state.quoteTemplates?.length){
      prefs.templates=rules.quoteTemplates(state.quoteTemplates).slice();prefs.quoteTemplatesRevision=state.quoteTemplatesRevision;save();
      const ed=panel.querySelector('[data-bank=quote] textarea');if(ed)ed.value=prefs.templates.join('\n');
    }
    if(!prefs.templates&&state.quoteTemplates?.length){const ed=panel.querySelector('[data-bank=quote] textarea');if(ed)ed.value=currentTemplates().join('\n')}
    el('RefText').value=chosen()?.refText||'';
    render();warmSelected()}).catch(e=>note('语音库读取失败：'+e.message));
})();
