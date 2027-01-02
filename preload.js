const { contextBridge, ipcRenderer } = require('electron');

ipcRenderer.on('health:ping',()=>ipcRenderer.send('health:pong'));

if (process.platform === 'win32' && process.isMainFrame) {
  window.addEventListener('DOMContentLoaded', () => {
    const controls = document.getElementById('windowsTitlebarControls');
    if (!controls) return;
    const toggle = controls.querySelector('[data-window-action="toggle-maximize"]');
    const frame = document.createElement('div');
    frame.id = 'windowsResizeFrame';
    frame.setAttribute('aria-hidden', 'true');
    for (const side of ['n','ne','e','se','s','sw','w','nw']) {
      const handle = document.createElement('div');
      handle.dataset.side = side;
      frame.append(handle);
    }
    document.body.append(frame);
    // Capture keeps the drag alive even if the pointer leaves the window.
    // Main computes the bounds from the system cursor; no window API is
    // exposed on window.desktop or to the board's web content.
    let pointer = null, raf = 0;
    const finish = phase => {
      if (pointer === null) return;
      pointer = null;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ipcRenderer.send('titlebar:resize', phase);
    };
    frame.addEventListener('pointerdown', e => {
      const side = e.target.dataset.side;
      if (!side || !e.isTrusted || e.button !== 0 || !e.isPrimary || pointer !== null) return;
      e.preventDefault();
      e.target.setPointerCapture(e.pointerId);
      pointer = e.pointerId;
      ipcRenderer.send('titlebar:resize', 'start', side);
    });
    frame.addEventListener('pointermove', e => {
      if (e.pointerId !== pointer || raf) return;
      if (!(e.buttons & 1)) return finish('cancel');
      raf = requestAnimationFrame(() => {
        raf = 0;
        ipcRenderer.send('titlebar:resize', 'move');
      });
    });
    for (const type of ['pointerup','pointercancel','lostpointercapture']) {
      frame.addEventListener(type, e => {
        if (e.pointerId === pointer) finish(type === 'pointerup' ? 'end' : 'cancel');
      });
    }
    window.addEventListener('blur', () => finish('cancel'));
    ipcRenderer.on('titlebar:maximized', (_event, maximized, fullscreen) => {
      frame.hidden = !!(maximized || fullscreen);
      if (frame.hidden) finish('cancel');
      toggle.dataset.maximized = String(maximized);
      toggle.title = maximized ? '还原' : '最大化';
      toggle.setAttribute('aria-label', toggle.title);
    });
    for (const button of controls.querySelectorAll('button')) {
      button.addEventListener('click', () => ipcRenderer.send('titlebar:action', button.dataset.windowAction));
    }
    controls.parentElement.removeAttribute('aria-hidden');
    controls.hidden = false;
  }, { once: true });
}

contextBridge.exposeInMainWorld('desktop', {
  audioDriver:['darwin','win32'].includes(process.platform)?{
    platform:process.platform,
    status:()=>ipcRenderer.invoke('audio-driver:status'),
    setup:()=>ipcRenderer.invoke('audio-driver:setup')
  }:null,
  doubao:{status:()=>ipcRenderer.invoke('doubao:status'),open:input=>ipcRenderer.invoke('doubao:open',input),
    live:enabled=>ipcRenderer.invoke('doubao:live',enabled),
    knowledge:()=>ipcRenderer.invoke('doubao:knowledge'),editKnowledge:input=>ipcRenderer.invoke('doubao:editKnowledge',input),
    ask:input=>ipcRenderer.invoke('doubao:ask',input),close:()=>ipcRenderer.invoke('doubao:close'),
    choose:()=>ipcRenderer.invoke('doubao:choose'),conversations:()=>ipcRenderer.invoke('doubao:conversations'),
    select:input=>ipcRenderer.invoke('doubao:select',input),acknowledge:()=>ipcRenderer.invoke('doubao:acknowledge'),
    configure:input=>ipcRenderer.invoke('doubao:configure',input),create:()=>ipcRenderer.invoke('doubao:create'),
    styles:()=>ipcRenderer.invoke('doubao:styles')},
  douyinDM:{state:()=>ipcRenderer.invoke('douyin-dm:state'),open:()=>ipcRenderer.invoke('douyin-dm:open'),
    verify:()=>ipcRenderer.invoke('douyin-dm:verify'),save:value=>ipcRenderer.invoke('douyin-dm:settings',value),
    onState:cb=>ipcRenderer.on('douyin-dm:state',(_event,value)=>cb(value))},
  rightDialog:{onShow:cb=>ipcRenderer.on('right-dialog:show',(_event,data)=>cb(data)),reply:(id,response)=>ipcRenderer.send('right-dialog:reply',{id,response})},
  winUpdate:process.platform==='win32'?{
    state:()=>ipcRenderer.invoke('win-update:state'),check:()=>ipcRenderer.invoke('win-update:check'),
    download:()=>ipcRenderer.invoke('win-update:download'),install:()=>ipcRenderer.invoke('win-update:install'),
    skip:()=>ipcRenderer.invoke('win-update:skip'),onState:cb=>ipcRenderer.on('win-update:state',(_e,s)=>cb(s))
  }:null,
  getVoiceChannels: ()=>ipcRenderer.invoke('voice:channels'),
  getVoiceCompute: ()=>ipcRenderer.invoke('voice:compute'),
  selectVoiceGpuEngine: choice=>ipcRenderer.invoke('voice:gpu-engine',choice),
  testVoiceSpeed: profile=>ipcRenderer.invoke('voice:speed-test',profile),
  cancelVoiceSpeed: ()=>ipcRenderer.invoke('voice:speed-cancel'),
  onVoiceSpeedProgress: cb=>ipcRenderer.on('voice:speed-progress',(_event,status)=>cb(status)),
  onVoiceCompute: cb=>ipcRenderer.on('voice:compute-changed',(_event,status)=>cb(status)),
  setVoiceChannels: count=>ipcRenderer.invoke('voice:set-channels',count),
  onVoiceChannels: cb=>ipcRenderer.on('voice:channels-changed',(_event,status)=>cb(status)),
  warmVoice: p=>ipcRenderer.invoke('voice:warm',p),
  boardVoice: p=>ipcRenderer.send('live:board-voice',p),
  liveReplyContext: p=>ipcRenderer.invoke('live:reply-context',p),
  liveAnswered: p=>ipcRenderer.send('live:answered',p),
  makeLiveVoice: p=>ipcRenderer.invoke('voice:make-live',p),
  traceLiveQuote: p=>ipcRenderer.invoke('voice:quote-trace',p),
  traceLiveStock: p=>ipcRenderer.invoke('voice:stock-trace',p),
  traceViewerReply: p=>ipcRenderer.invoke('voice:viewer-trace',p),
  dropLiveVoice: id=>ipcRenderer.invoke('voice:drop-live',id),
  yieldWaitingReply: ids=>ipcRenderer.invoke('voice:yield-waiting-reply',ids),
  endLiveVoices: ()=>ipcRenderer.invoke('voice:end-live'),
  getVoices: () => ipcRenderer.invoke('voice:get'),
  onMaleVoiceUpdated: cb=>ipcRenderer.on('voice:male-updated',(_event,changes)=>cb(changes)),
  generateVoice: p => ipcRenderer.invoke('voice:generate',p),
  cancelVoice: id => ipcRenderer.invoke('voice:cancel',id),
  getVoiceProgress: () => ipcRenderer.invoke('voice:progress-get'),
  onVoiceProgress: cb => ipcRenderer.on('voice:progress',(_event,p)=>cb(p)),
  saveVoiceRefText: (id,text) => ipcRenderer.invoke('voice:reference-text',{id,text}),
  chooseVoiceReference: slot => ipcRenderer.invoke('voice:reference',slot),
  voiceReferenceAudio: id => ipcRenderer.invoke('voice:reference-audio',id),
  editVoice: p => ipcRenderer.invoke('voice:edit',p),
  previewReply: p => ipcRenderer.invoke('voice:preview-reply',p),
  saveReply: p => ipcRenderer.invoke('voice:save-reply',p),
  clearReplyPreview: session => ipcRenderer.invoke('voice:clear-reply',session),
  importVoice: (scene,reason) => ipcRenderer.invoke('voice:import',scene?{scene,reason}:undefined),
  exportVoice: clip => ipcRenderer.invoke('voice:export',clip),
  voiceAudio: id => ipcRenderer.invoke('voice:audio',id),
  onVoiceCue: cb => ipcRenderer.on('voice:cue',(_event,data)=>cb(data)),
  onQuoteClock: cb => ipcRenderer.on('voice:quote-clock',(_event,data)=>cb(data)),
  getQuotePool: () => ipcRenderer.invoke('quote:pool'),
  onQuotePool: cb => ipcRenderer.on('quote:pool',(_event,state)=>cb(state)),
  getGuaziAccounts: () => ipcRenderer.invoke('guazi:accounts'),
  addGuaziAccount: () => ipcRenderer.invoke('guazi:add'),
  loginGuaziAccount: id => ipcRenderer.invoke('guazi:login',id),
  refreshGuaziAccount: id => ipcRenderer.invoke('guazi:refresh',id),
  selectGuaziAccount: id => ipcRenderer.invoke('guazi:select',id),
  deleteGuaziAccount: id => ipcRenderer.invoke('guazi:remove',id),
  onGuaziAccounts: cb => ipcRenderer.on('guazi:accounts',(_event,accounts)=>cb(accounts)),
  setGuaziLoginBounds: bounds => ipcRenderer.send('guazi-login:bounds',bounds),
  closeGuaziLogin: () => ipcRenderer.send('guazi-login:close'),
  retryGuaziLogin: () => ipcRenderer.invoke('guazi-login:retry'),
  onGuaziLoginState: cb => ipcRenderer.on('guazi-login:state',(_event,state)=>cb(state)),
  onGuaziLoginFormState: cb => ipcRenderer.on('guazi-login:form-state',(_event,state)=>cb(state)),
  openChe300Login: (targetUrl) => ipcRenderer.invoke('che300:open-login', targetUrl),
  getChe300SessionState: () => ipcRenderer.invoke('che300:session-state'),
  getAccounts: () => ipcRenderer.invoke('che300:accounts'),
  refreshAccount: (id) => ipcRenderer.invoke('che300:refresh-account', id),
  addAccount: () => ipcRenderer.invoke('che300:add-account'),
  deleteAccount: (id) => ipcRenderer.invoke('che300:delete-account', id),
  loginAccount: (id) => ipcRenderer.invoke('che300:login-account', id),
  setLoginPanelBounds: (bounds) => ipcRenderer.send('login-panel:bounds', bounds),
  closeLoginPanel: () => ipcRenderer.send('login-panel:close'),
  retryLoginPanel: () => ipcRenderer.invoke('login-panel:retry'),
  onLoginPanelState: (callback) => ipcRenderer.on('login-panel:state', (_event, state) => callback(state)),
  onLoginFormState: (callback) => ipcRenderer.on('login-panel:form-state', (_event, state) => callback(state)),
  selectAccount: (id) => ipcRenderer.invoke('che300:select-account', id),
  onAccounts: (callback) => ipcRenderer.on('che300:accounts', (_event, accounts) => callback(accounts)),
  getBrands: (category) => ipcRenderer.invoke('catalog:brands', category),
  getRegions: () => ipcRenderer.invoke('catalog:regions'),
  getSeries: (category, brandId) => ipcRenderer.invoke('catalog:series', { category, brandId }),
  searchSeries: (category, keyword) => ipcRenderer.invoke('catalog:search-series', { category, keyword }),
  getModels: (category, brandId, seriesId) => ipcRenderer.invoke('catalog:models', { category, brandId, seriesId }),
  updateFullCatalog: () => ipcRenderer.invoke('catalog:update-all'),
  onFullCatalogProgress: (callback) => ipcRenderer.on('catalog:update-progress', (_event, progress) => callback(progress)),
  estimate: (input) => ipcRenderer.invoke('che300:estimate', input),
  cancelEstimate: () => ipcRenderer.send('che300:cancel-estimate'),
  onQuoteUpdated: (callback) => ipcRenderer.on('che300:quote-updated', (_event, payload) => callback(payload)),
  onVehiclePhotoUpdated: (callback) => ipcRenderer.on('vehicle:photo-updated', (_event, payload) => callback(payload)),
  onModelsUpdated: (callback) => ipcRenderer.on('catalog:models-updated', (_event, payload) => callback(payload)),
  getLogs: () => ipcRenderer.invoke('app:logs'),
  onLog: (callback) => ipcRenderer.on('app:log', (_event, entry) => callback(entry)),
  testCommentMatch: text => ipcRenderer.invoke('live:test-match', text),
  testCommentQuote: ticket => ipcRenderer.invoke('live:test-quote', ticket),
  getQuoteBoard: () => ipcRenderer.invoke('live:board'),
  avatarFailed: (id,eventId) => ipcRenderer.send('live:avatar-failed',{id,eventId}),
  getFeaturedPhoto: id => ipcRenderer.invoke('live:featured-photo', id),
  resumeQuotes: () => ipcRenderer.invoke('live:resume-quotes'),
  exportQuoteModel: () => ipcRenderer.invoke('quote-model:export'),
  importQuoteModel: () => ipcRenderer.invoke('quote-model:import'),
  getQuoteSettings: () => ipcRenderer.invoke('live:quote-settings'),
  getIdleQuoteSettings: () => ipcRenderer.invoke('live:idle-quote-settings'),
  setIdleQuoteSettings: settings => ipcRenderer.invoke('live:set-idle-quote-settings', settings),
  setQuoteInterval: seconds => ipcRenderer.invoke('live:set-quote-interval', seconds),
  setHistoryCardCount: count => ipcRenderer.invoke('live:set-history-card-count', count),
  onQuoteBoard: cb => ipcRenderer.on('live:board', (_event, snapshot) => cb(snapshot)),
  getLiveStatus: () => ipcRenderer.invoke('live:status'),
  captureAccount: {
    status:()=>ipcRenderer.invoke('capture:status'),
    login:()=>ipcRenderer.invoke('capture:login'),
    logout:()=>ipcRenderer.invoke('capture:logout'),
    onChange:cb=>ipcRenderer.on('capture:account',(_event,state)=>cb(state))
  },
  connectLiveBridge: () => ipcRenderer.invoke('live:connect'),
  checkLiveAccounts: () => ipcRenderer.invoke('live:check-accounts'),
  disconnectLiveBridge: () => ipcRenderer.invoke('live:disconnect'),
  setLiveRoom: (room) => ipcRenderer.invoke('live:set-room', room),
  getLiveComments: (limit) => ipcRenderer.invoke('live:comments', limit),
  getMatchFailures: before => ipcRenderer.invoke('live:failures-list', before),
  exportMatchFailures: () => ipcRenderer.invoke('live:failures-export'),
  clearMatchFailures: () => ipcRenderer.invoke('live:failures-clear'),
  onMatchFailuresChanged: cb => ipcRenderer.on('live:failures-changed', () => cb()),
  onLiveStatus: (callback) => ipcRenderer.on('live:status', (_event, state) => callback(state)),
  onLiveComment: (callback) => ipcRenderer.on('live:comment', (_event, comment) => callback(comment)),
  onLiveInteraction: callback => ipcRenderer.on('live:interaction', (_event, interaction) => callback(interaction)),
  onAuthState: (callback) => ipcRenderer.on('che300:auth-state', (_event, state) => callback(state)),
  onChe300WindowClosed: (callback) => {
    ipcRenderer.on('che300-window-closed', (_event, result) => callback(result));
  }
});
