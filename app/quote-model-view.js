'use strict';
(()=>{
  const exp=document.getElementById('quoteModelExport'), imp=document.getElementById('quoteModelImport');
  const msg=document.getElementById('quoteModelStatus');
  async function operate(importing){
    exp.disabled=imp.disabled=true;msg.textContent=importing?'请选择模型文件…':'请选择保存位置…';
    try{
      const r=importing?await window.desktop.importQuoteModel():await window.desktop.exportQuoteModel();
      msg.textContent=r.canceled?'已取消，本机模型未变。':
        (importing?'已切换，可继续学习':'已导出')+'（'+r.count+' 条参照记录）：'+r.file+(r.backup?'。原模型备份：'+r.backup:'');
    }catch(e){msg.textContent='操作失败：'+e.message;}
    finally{exp.disabled=imp.disabled=false;}
  }
  exp.onclick=window.ButtonLoading.wrap(()=>operate(false));imp.onclick=window.ButtonLoading.wrap(()=>operate(true));
})();
