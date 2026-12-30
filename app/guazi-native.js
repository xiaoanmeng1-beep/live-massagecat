'use strict';
const {makeTitleGuard}=require('./catalog-identity');

// The two providers use unrelated numeric IDs. Never put a Guazi car_id
// in Che300's models table, even temporarily or inside a cached quote.
const nativeKey=/^gz-([1-9]\d{0,14})-([1-9]\d{0,14})-([1-9]\d{0,14})$/;
const isNative=id=>nativeKey.test(String(id));

function nativeRows(brand,family,data,siblings=[]){
  const consistent=makeTitleGuard(family,siblings);
  const rows=[];
  for(const group of data?.cheXingList||[]){
    const year=String(group.displayName).trim().match(/^((?:19|20)\d\d)\s*款$/u)?.[1];
    if(!year||String(group.fieldValue)==='-1'||
        /^\d{4}$/.test(String(group.fieldValue))&&String(group.fieldValue)!==year)continue;
    for(const item of group.filterValue||[]){
      const id='gz-'+brand.id+'-'+family.id+'-'+item.fieldValue;
      const raw=String(item.displayName||'').trim();
      if(!isNative(id)||!raw||raw.length>240||!consistent(raw)||/^\d{4}款/u.test(raw)&&!raw.startsWith(year+'款'))continue;
      const trim=raw.replace(/^\d{4}款\s*/u,'');
      const name=year+'款 '+(trim.startsWith(family.name)?'':family.name+' ')+trim;
      // Guazi lists model years, not registration ranges. Do not fabricate
      // neighbouring model years to resolve a mismatched registration.
      rows.push({id,name,year,minRegistrationYear:year,maxRegistrationYear:year});
    }
  }
  return rows;
}

// Validate the whole cached hierarchy again at quote time. The key alone
// (e.g. from a restored card) never establishes a brand, trim or price.
function nativeSource(db,input){
  const parts=nativeKey.exec(String(input.modelId));
  if(!parts)return;
  const [,brandId,seriesId,carId]=parts;
  const read=db.prepare("SELECT payload FROM provider_catalog WHERE provider='guazi' AND scope=?");
  const data=scope=>{try{return JSON.parse(read.get(scope)?.payload||'null');}catch{return null;}};
  const brand=Object.values(data('brands')?.filterValue?.common||{}).flat().find(b=>String(b.id)===brandId);
  const families=data('series:'+brandId)?.filterValue?.tagList||[];
  const family=families.find(s=>String(s.id)===seriesId);
  const city=db.prepare('SELECT name FROM cities WHERE province_id=? AND id=?').get(String(input.provinceId),String(input.cityId));
  if(!brand?.name||!family?.name||!city)return;
  const rows=nativeRows(brand,family,data('models:'+seriesId),families).filter(m=>m.id===input.modelId);
  if(rows.length!==1||input.requiredModelYear&&+input.requiredModelYear!==+rows[0].year||
      Number(String(input.registration).slice(0,4))<+rows[0].year)return;
  return {...rows[0],category:'guazi',brandId,seriesId,carId,brandName:brand.name,seriesName:family.name,
    cityName:city.name,imageUrl:family.icon||''};
}

module.exports={isNative,nativeRows,nativeSource};
