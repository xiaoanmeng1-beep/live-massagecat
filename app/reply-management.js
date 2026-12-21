'use strict';
(()=>{
  const api=window.desktop;
  const el=(tag,label,attrs={})=>{
    const node=document.createElement(tag);
    if(label!=null)node.textContent=label;
    return Object.assign(node,attrs);
  };
  const box=(cls='')=>el('div',null,{className:cls});
  function button(label,click,cls=''){
    const btn=el('button',label,{type:'button',className:cls});
    btn.onclick=()=>click(btn);return btn;
  }
  function field(form,title,value,rows,max,placeholder){
    const label=el('label',title),control=el(rows?'textarea':'input',null,{value,maxLength:max,placeholder});
    if(rows)control.rows=rows;
    control.setAttribute('aria-label',title);label.append(control);form.append(label);
    return control;
  }
  function option(parent,title,checked){
    const label=el('label',null,{className:'rm-check'}),toggle=el('input',null,{type:'checkbox',checked});
    label.append(toggle,title);parent.append(label);return toggle;
  }
  function list(root,kind){
    root.classList.add('reply-manage');
    const bar=box('rm-bar'),search=el('input',null,{type:'search',placeholder:'搜索关键词或内容'});
    search.setAttribute('aria-label','搜索'+kind);
    const add=button('＋ 添加'+kind,()=>controller.open(null),'rm-primary');
    const items=box('rm-list'),form=box('rm-form'),status=el('small','',{className:'rm-state'});
    status.setAttribute('role','status');
    root.append(bar,items,form,status);bar.append(search,add);form.hidden=true;
    let locked=false;
    const controller={
      form,items,search,status,add,
      enter(){
        status.textContent='';bar.hidden=items.hidden=true;form.hidden=false;form.replaceChildren();
      },
      close(message=''){
        form.replaceChildren();bar.hidden=items.hidden=false;form.hidden=true;
        status.textContent=message;controller.show();
      },
      async run(btn,fn){
        if(locked)return;
        try{
          await window.ButtonLoading.run(btn,async()=>{
            locked=true;root.setAttribute('aria-busy','true');root.inert=true;
            try{await fn()}finally{locked=false;root.inert=false;root.removeAttribute('aria-busy')}
          });
        }catch(e){status.textContent=e.message.replace(/^Error invoking remote method .+?: Error: /,'')}
      },
      draw(data){
        const query=search.value.trim().toLowerCase();
        items.replaceChildren();
        for(const x of data){
          if(query&&![x.title,x.text,x.terms].join(' ').toLowerCase().includes(query))continue;
          const card=box('rm-card'),header=box('rm-bar');
          header.append(el('strong',x.title),button('编辑',()=>controller.open(x.value)),
            button('删除',btn=>controller.run(btn,async()=>{
              if(await window.RightFeedback.confirm(x.confirm))await controller.remove(x.value);
            }),'rm-danger'));
          card.append(header,el('div',x.text,{className:'rm-copy'}));items.append(card);
        }
        if(!items.children.length)items.append(el('small',query?'没找到匹配内容':'暂无'+kind));
      }
    };
    search.oninput=()=>controller.show();
    return controller;
  }
  function knowledge(root){
    const view=list(root,'知识'),{form}=view;
    const count=document.getElementById('knowledgeCount');
    let state;
    view.show=()=>{
      if(!state)return;
      count.textContent=state.rows.length+' 条';
      view.draw(state.rows.map(row=>({value:row,title:row.name,terms:row.keywords.join(' '),text:row.content,confirm:'删除知识「'+row.name+'」？'})));
    };
    async function edit(data){
      state=await api.doubao.editKnowledge({...data,revision:state.revision});
      view.close(data.op==='remove'?'已删除':'已保存');
    }
    view.remove=row=>edit({op:'remove',id:row.id});
    view.open=row=>{
      view.enter();
      const name=field(form,'知识名称',row?.name||'',0,60,'例如：上门范围');
      const keywords=field(form,'相关关键词',row?.keywords.join('，')||'',2,2050,'例如：外地，省外，能来收吗');
      const content=field(form,'给豆包的资料',row?.content||'',4,600,'这件事实际怎么处理？');
      const actions=box('rm-bar');
      actions.append(button('保存',btn=>view.run(btn,()=>edit({id:row?.id,op:row?'update':'add',
        name:name.value,keywords:keywords.value,content:content.value})),'rm-primary'),button('取消',()=>view.close()));
      form.append(actions);name.focus();
    };
    async function load(){
      view.add.disabled=true;
      try{state=await api.doubao.knowledge();view.status.textContent='';view.add.disabled=false;view.show()}
      catch{view.status.textContent='知识库读取失败，原文件已保留。';view.items.replaceChildren(button('重试',load))}
    }
    load();
  }
  function replies(root,{showAudio,clearAudio,commit}){
    const view=list(root,'话术'),{form}=view;
    let saved,session,editor=[],groups=[];
    view.add.disabled=true;
    view.show=()=>view.draw(groups.map(group=>{
      const r=group[0],keys=r.commentRule?.keywords||[];
      return {value:group,title:(r.groupTitle||keys[0]||'未设关键词')+(r.commentRule?.exact?' · 整句':'')+(group.length>1?' · '+group.length+' 条':''),
        terms:keys.join(' '),text:group.map(row=>row.text).join(' / '),confirm:'删除「'+(r.groupTitle||keys[0]||r.text.slice(0,12))+'」的 '+group.length+' 条录音？'};
    }));
    const discard=()=>{
      editor.forEach(x=>clearAudio(x.slot));editor=[];
      if(session)api.clearReplyPreview(session).catch(()=>{});
      session=null;
    };
    const save=async data=>{
      const state=await api.saveReply(data);
      discard();commit(state);view.close(data.op==='remove'?'已删除':'已保存');
    };
    view.remove=base=>save({session:crypto.randomUUID(),op:'remove',base});
    view.open=group=>{
      const base=group||[],first=base[0],rule=first?.commentRule;
      session=crypto.randomUUID();view.enter();
      const keywords=field(form,'观众说',rule?.keywords.join('，')||'',2,2050,'多个关键词用逗号隔开');
      const opts=box('rm-bar'),voice=el('select');
      voice.add(new Option('女声','female'));voice.add(new Option('男声','male'));
      voice.value=first?.voiceGender||rule?.gender||'female';
      voice.setAttribute('aria-label','回复声音');opts.append(voice);
      const readName=option(opts,'先读昵称',rule?.readName??true),exact=option(opts,'仅整句',!!rule?.exact);
      const lines=box('rm-lines');form.append(opts,lines);
      const invalidate=x=>{x.clip=null;clearAudio(x.slot)};
      voice.onchange=()=>editor.forEach(invalidate);
      function add(row){
        const card=box('rm-line'),bar=box('rm-bar'),slot=box(),x={slot,id:row?.id,clip:row?.clip};
        const remove=button('移除',()=>{
          if(editor.length===1){view.status.textContent='至少保留一条回复';return}
          clearAudio(slot);editor=editor.filter(e=>e!==x);card.remove();
        },'rm-danger');
        bar.append(el('strong','主播回'),remove);card.append(bar);
        x.input=el('textarea',null,{rows:2,maxLength:300,value:row?.text||'',placeholder:'直接写要念的话，不用填昵称'});
        x.input.setAttribute('aria-label','回复话术');x.input.oninput=()=>invalidate(x);
        editor.push(x);card.append(x.input,slot);lines.append(card);
        if(row)showAudio(slot,row);return x;
      }
      if(base.length)base.forEach(add);else add();
      const data=()=>({session,op:'save',base,rule:{keywords:keywords.value,readName:readName.checked,gender:voice.value,exact:exact.checked},
        lines:editor.map(x=>({id:x.id,text:x.input.value,clip:x.clip}))});
      const actions=box('rm-bar');
      const generate=button('生成试听',btn=>view.run(btn,async()=>{
        view.status.textContent='正在生成修改过的回复…';
        const clips=await api.previewReply(data());
        clips.forEach((clip,i)=>{const x=editor[i];x.clip=clip;showAudio(x.slot,{clip,text:x.input.value})});
        view.status.textContent='可试听，保存后用于直播。';
      }));
      actions.append(generate,button('保存',btn=>view.run(btn,async()=>{
        const p=data();
        if(base.some(row=>!p.lines.some(line=>line.id===row.id))&&!await window.RightFeedback.confirm('保存并移除选中的旧回复？'))return;
        await save(p);
      }),'rm-primary'),button('取消',()=>{discard();view.close()}));
      form.append(button('＋ 添加另一条回复',()=>add().input.focus()),actions);
      keywords.focus();
    };
    window.addEventListener('pagehide',discard,{once:true});
    return rows=>{
      if(saved===rows)return;
      saved=rows;groups=window.VoiceKeywords.groups(rows).sort((a,b)=>Number(!!b[0].commentRule?.exact)-Number(!!a[0].commentRule?.exact));
      view.add.disabled=false;if(form.hidden)view.show();
    };
  }
  window.ReplyManagement={replies};
  const root=document.getElementById('knowledgeManager');
  if(root&&api?.doubao?.knowledge)knowledge(root);
})();

