'use strict';
(()=>{
  function mount({parent,button,save}){
    let row,box;
    const create=(tag,text,props={})=>Object.assign(document.createElement(tag),text==null?props:{textContent:text,...props});
    function open(){
      if(box){box.remove();box=null;button.setAttribute('aria-expanded','false');return}
      const rule=row.commentRule||{};
      box=create('div',null,{className:'voice-keyword-editor'});box.dataset.keywordEditor='';
      const label=create('label','评论关键词'),input=create('textarea',null,{rows:2,value:(rule.keywords||[]).join('\n'),placeholder:'例如：能收吗，上门，怎么联系'});
      input.dataset.keywords='';input.title='包含任意一个即触发，换行或逗号分隔';label.append(input);
      const toggleLabel=create('label',null,{className:'voice-keyword-toggle'}),toggle=create('input',null,{type:'checkbox',checked:rule.readName===true});toggle.dataset.readName='';
      toggleLabel.append(toggle,document.createTextNode('先读昵称'));
      const custom=create('div',null,{className:'voice-keyword-custom'});
      const gender=create('select');gender.setAttribute('aria-label','昵称声源');
      gender.add(new Option('男声','male'));gender.add(new Option('女声','female'));gender.value=rule.gender||row.voiceGender||'male';gender.dataset.replyGender='';
      const voiceLabel=create('label','昵称声源');voiceLabel.append(gender);custom.append(voiceLabel);
      const sync=()=>{custom.hidden=!toggle.checked};toggle.onchange=sync;sync();
      const saveButton=create('button','保存',{type:'button'}),cancel=create('button','取消',{type:'button'}),error=create('small');error.setAttribute('role','status');error.dataset.ruleError='';
      saveButton.dataset.saveRule='';cancel.onclick=open;
      saveButton.onclick=window.ButtonLoading.wrap(async()=>{
        let config;try{config=window.VoiceKeywords.configure({keywords:input.value,readName:toggle.checked,gender:gender.value,exact:exact.checked})}catch(e){error.textContent=e.message;return}
        saveButton.disabled=cancel.disabled=true;
        try{if(await save(config)){if(box)open()}else error.textContent='保存失败，请重试'}
        catch(e){error.textContent=e.message}finally{saveButton.disabled=cancel.disabled=false}
      });
      const exactLabel=create('label',null,{className:'voice-keyword-toggle'}),exact=create('input',null,{type:'checkbox',checked:!!rule.exact});
      exactLabel.append(exact,document.createTextNode('仅整句匹配'));
      const footer=create('div',null,{className:'voice-actions'});footer.append(saveButton,cancel);
      box.append(label,exactLabel,toggleLabel,custom,footer,error);parent.append(box);button.setAttribute('aria-expanded','true');input.focus();
    }
    button.onclick=open;button.setAttribute('aria-expanded','false');
    return {update(next){row=next;const n=row.commentRule?.keywords?.length||0;button.textContent=n?'关键词 · '+n:'关键词'}};
  }
  function mountTopics({parent,button,save}){
    let row,box;
    const make=(tag,props)=>Object.assign(document.createElement(tag),props);
    const toggle=(name,label,checked)=>{
      const el=make('label'),input=make('input',{type:'checkbox',value:name,checked});
      el.append(input,document.createTextNode(label));return el;
    };
    function open(){
      if(box){box.remove();box=null;button.setAttribute('aria-expanded','false');return}
      const link=row.topicLink;
      box=make('div',{className:'voice-keyword-editor voice-topic-editor'});
      const list=make('div',{className:'voice-topic-list'});
      for(const [key,text] of Object.entries(window.LiveTopics.labels)){
        list.append(toggle(key,text,!!link?.topics?.includes(key)));
      }
      const rotate=toggle('rotate','同时参与日常暖场轮播',link?.rotate!==false);
      const actions=make('div',{className:'voice-actions'});
      const apply=make('button',{type:'button',textContent:'保存'}),cancel=make('button',{type:'button',textContent:'取消'});
      const error=make('small');error.setAttribute('role','status');
      apply.dataset.saveTopics='';cancel.onclick=open;
      apply.onclick=window.ButtonLoading.wrap(async()=>{
        try{
          const topics=[...list.querySelectorAll('input:checked')].map(i=>i.value);
          const config=window.LiveTopics.configure({topics,rotate:rotate.firstChild.checked});
          apply.disabled=cancel.disabled=true;
          if(await save(config)){if(box)open()}else error.textContent='保存失败，请重试';
        }catch(e){error.textContent=e.message}
        finally{apply.disabled=cancel.disabled=false}
      });
      actions.append(apply,cancel,error);
      box.append(make('strong',{textContent:'关联场景'}),list,rotate,actions);
      parent.append(box);button.setAttribute('aria-expanded','true');
    }
    button.type='button';button.dataset.topicButton='';button.onclick=open;button.setAttribute('aria-expanded','false');
    return {update(next,busy){
      row=next;button.disabled=busy;
      const items=row.topicLink?.topics||[];
      button.textContent=items.length?'接话·'+items.length:'关联';
      button.title=items.length?items.map(k=>window.LiveTopics.labels[k]).join('、')+
        (row.topicLink.rotate?'（也轮播）':'（只接话）'):'关联场景';
    }};
  }
  window.VoiceKeywordEditor={mount,mountTopics};
})();
