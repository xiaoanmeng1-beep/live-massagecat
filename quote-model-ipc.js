'use strict';
const path=require('node:path'), fs=require('node:fs/promises'), {randomUUID}=require('node:crypto');
const {encode,activate,saveFile,readFile,extension}=require('./quote-model-file');
const filters=[{name:'估价学习模型',extensions:[extension]}];
function registerQuoteModelIpc(ipc,dialog,getWindow,m,directory){
  let busy=false;
  const bind=(name,fn)=>ipc.handle('quote-model:'+name,async event=>{
    const w=getWindow();
    if(!w||event.sender!==w.webContents||event.senderFrame!==w.webContents.mainFrame)throw Error('请在应用主窗口操作');
    if(busy)throw Error('正在处理估价模型文件');
    busy=true;
    try{return await fn(w);}finally{busy=false;}
  });
  bind('export',async w=>{
    const {canceled,filePath}=await dialog.showSaveDialog(w,{title:'导出当前估价模型',
      defaultPath:path.join(directory,'估价学习模型.qmodel'),filters});
    if(canceled||!filePath)return {canceled:true};
    const count=m.refs.rows.size,bytes=await encode(m);
    await saveFile(filePath,bytes);
    return {count,file:filePath};
  });
  bind('import',async w=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(w,{title:'选择要继续学习的估价模型',properties:['openFile'],filters});
    if(canceled||!filePaths?.length)return {canceled:true};
    const model=await readFile(filePaths[0]),count=model.refs.rows.size;
    const missing=[...m.refs.rows.keys()].reduce((n,k)=>n+Number(!model.refs.rows.has(k)),0);
    const {response}=await dialog.showMessageBox(w,{type:'question',title:'切换估价学习模型',message:'使用这份模型接着学？',
      detail:path.basename(filePaths[0])+'：'+count+' 条参照记录。本机有 '+missing+' 条记录不在文件里。切换前将备份本机已有模型；不会合并两份模型，也不会修改账号、图片和语音。',
      buttons:['取消','导入并接着学'],defaultId:0,cancelId:0,noLink:true});
    if(response!==1)return {canceled:true};
    // A live quote can finish while the disk write is pending. Never replace a
    // newer model with an incoming file unless its latest state is backed up.
    const prev=m.state;
    let backup=null;
    if(prev.count||m.refs.rows.size){
      const folder=path.join(directory,'model-backups');await fs.mkdir(folder,{recursive:true});
      backup=path.join(folder,'估价模型-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+'.qmodel');
      await saveFile(backup,await encode(m));
    }
    if(m.state!==prev)throw Error('备份期间有新的报价学入，本机模型已保留，请重试导入');
    activate(m,model);
    return {count,file:filePaths[0],backup};
  });
}
module.exports={registerQuoteModelIpc};
