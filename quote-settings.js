'use strict';

const DEFAULT_INTERVAL_SECONDS = 7;
const KEY = 'live.quoteIntervalSeconds';
const HISTORY_KEY = 'live.historyCardCount';
const {DEFAULT_HISTORY_CARD_COUNT,validHistoryCardCount}=require('./app/board-card-settings');

function validInterval(value) {
  return (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value))
    && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 3600;
}

function readQuoteInterval(store) {
  const value = store.getSetting(KEY, DEFAULT_INTERVAL_SECONDS);
  return validInterval(value) ? Number(value) : DEFAULT_INTERVAL_SECONDS;
}

function readHistoryCardCount(store) {
  const value=store.getSetting(HISTORY_KEY,DEFAULT_HISTORY_CARD_COUNT);
  return validHistoryCardCount(value)?Number(value):DEFAULT_HISTORY_CARD_COUNT;
}

function registerQuoteSettingsIpc(ipc, store, board) {
  ipc.handle('live:quote-settings', () => ({ intervalSeconds:board.holdMs / 1000, historyCardCount:board.historyCardCount }));
  ipc.handle('live:set-history-card-count', (_event,value) => {
    if(!validHistoryCardCount(value))return {ok:false,message:'请输入 0 或更大的整数张数'};
    const historyCardCount=Number(value);
    try {
      const saveCount=()=>store.setSetting(HISTORY_KEY,historyCardCount);
      // If widening reveals more completed quotes, persist them with the
      // setting. A restart before the next live quote must not lose them.
      const expanded=historyCardCount+1>board.historyCapacity?board.savedCards(historyCardCount):null;
      if(expanded?.length>board.historyCapacity){
        store.transaction(()=>{
          saveCount();
          require('./live-board-history').save(store,expanded);
        });
      }else saveCount();
      board.setHistoryCardCount(historyCardCount);
      return {ok:true,historyCardCount};
    } catch(error) {
      return {ok:false,message:'小卡片数量保存失败：'+error.message};
    }
  });
  ipc.handle('live:set-quote-interval', (_event, value) => {
    if (!validInterval(value)) return { ok:false, message:'请输入 1～3600 的整数秒数' };
    const intervalSeconds = Number(value);
    try {
      store.setSetting(KEY, intervalSeconds);
      board.setHoldMs(intervalSeconds * 1000);
      return { ok:true, intervalSeconds };
    } catch (error) {
      return { ok:false, message:'报价间隔保存失败：' + error.message };
    }
  });
}

module.exports = { readQuoteInterval, readHistoryCardCount, registerQuoteSettingsIpc };
