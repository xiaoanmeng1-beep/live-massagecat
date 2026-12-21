'use strict';
(function(root){
  const DEFAULT_HISTORY_CARD_COUNT=4;
  function validHistoryCardCount(value){
    return (typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&
      Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<Number.MAX_SAFE_INTEGER;
  }
  const api={DEFAULT_HISTORY_CARD_COUNT,validHistoryCardCount};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.BoardCardSettings=api;
})(globalThis);
