'use strict';
const {normalizePhone}=require('./app/account-identity');
function ensurePhoneColumn(db){
  if(!db.prepare('PRAGMA table_info(service_accounts)').all().some(c=>c.name==='phone'))
    db.exec("ALTER TABLE service_accounts ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
}
// Called only after the provider confirms this login; never guess hidden digits.
function saveVerifiedPhone(db,account,value){
  const phone=normalizePhone(value);if(!account||!phone)return false;
  const mask=phone.slice(0,3)+'****'+phone.slice(-4);
  if(!db.prepare('UPDATE service_accounts SET phone = ?, phone_mask = ? WHERE id = ?').run(phone,mask,account.id).changes)return false;
  account.phone=phone;account.phoneMask=mask;return true;
}
module.exports={ensurePhoneColumn,saveVerifiedPhone};
