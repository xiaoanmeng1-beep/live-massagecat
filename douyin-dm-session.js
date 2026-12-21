'use strict';
const fs=require('node:fs'),path=require('node:path');
class DMSessionVault {
  constructor(directory,crypto){this.file=path.join(directory,'douyin-dm','session.bin');this.crypto=crypto;this.memory=null;}
  available(){return !!this.crypto?.isEncryptionAvailable()&&this.crypto?.getSelectedStorageBackend?.()!=='basic_text';}
  save(session){
    this.memory=session;if(!this.available())return false;
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    const temp=this.file+'.tmp';fs.writeFileSync(temp,this.crypto.encryptString(JSON.stringify(session)),{mode:0o600});fs.renameSync(temp,this.file);
    return true;
  }
  load(){
    if(this.memory)return this.memory;if(!this.available())return null;
    try{return this.memory=JSON.parse(this.crypto.decryptString(fs.readFileSync(this.file)));}catch{return null;}
  }
}
module.exports={DMSessionVault};
