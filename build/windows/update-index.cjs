'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {blockMap,parseMap}=require('../../windows-blockmap');

// Index the *finished* public Update, never the personal Setup or its assets.
async function writeIndex(file){
  const name=path.basename(file);
  if(!/^2CatPrice-Update-\d+\.\d+\.\d+-win-x64\.exe$/.test(name))throw Error('只为 Windows 程序更新包生成增量索引');
  const m=await blockMap(file);
  const buf=Buffer.from(JSON.stringify(m)+'\n');
  parseMap(buf,{size:m.size,hash:m.sha256});
  await fs.writeFile(file+'.blockmap',buf,{flush:true});
  await fs.writeFile(file+'.sha256',m.sha256+'  '+name+'\n',{flush:true});
  return m;
}

async function verifyIndex(file,offer){
  const m=await blockMap(file);
  if(offer.size!==m.size||offer.hash!==m.sha256)throw Error('本机与 GitHub 更新包不一致');
  const buf=await fs.readFile(file+'.blockmap');
  if(!buf.equals(Buffer.from(JSON.stringify(m)+'\n')))throw Error('增量索引与本机更新包不匹配');
  return buf;
}
module.exports={writeIndex,verifyIndex};
