'use strict';

const {DataStore}=require('../data-store');
const {makeParser}=require('../live-parser');
const {catalogBrand,directoryFamilies,makeTitleGuard}=require('./catalog-identity');

// Share the dropdown reads, never a viewer's parse, correction or price.
// The normal refresh* paths replace whole subtrees; a live lookup must not.
class LiveCatalogLookup {
  constructor({store,dropdown,guazi,timeoutMs=15000,now=Date.now}){
    Object.assign(this,{store,dropdown,guazi,timeoutMs,now});
    this.reads=new Map();
  }
  read(method,...args){
    const key=[method,...args].join(':');
    const cached=this.reads.get(key);
    if(cached&&cached.expires>this.now())return cached.result;
    const result=Promise.resolve().then(()=>this.dropdown[method](...args)).then(items=>{
      if(!Array.isArray(items)||!items.length)throw Error('EMPTY_CATALOG');
      return items;
    }).catch(e=>{
      if(this.reads.get(key)?.result===result)this.reads.delete(key);
      throw e;
    });
    if(this.reads.size>=64)this.reads.delete(this.reads.keys().next().value);
    this.reads.set(key,{result,expires:this.now()+5*60000});
    return result;
  }
  async che300(request,current){
    // Read only the requested make. For a known family keep its original
    // category, even if several categories carry the same make.
    let target;
    for(const category of ['passenger','energy','commercial']){
      const brands=this.store.getBrands(category).filter(b=>b.name===request.brand);
      if(brands.length!==1)continue;
      const brand=brands[0];
      const known=directoryFamilies(this.store.getSeries(category,brand.id),request);
      if(known.length){target={category,brand};break}
      target??={category,brand};
    }
    if(!target){
      const brands=await this.read('brands','passenger');
      const name=catalogBrand(brands.map(b=>b.name),request.brand);
      const found=brands.filter(b=>b.name===name);
      if(found.length!==1)return [];
      target={category:'passenger',brand:found[0]};
    }
    const {brand,category}=target;
    if(!current()||!/^[1-9]\d{0,14}$/.test(String(brand.id)))return [];
    const list=await this.read('series',category,brand.id);
    const families=directoryFamilies(list,request);
    const result=[];
    for(const family of families){
      if(!current())return [];
      const items=await this.read('models',category,brand.id,family.id);
      const consistent=makeTitleGuard(family,[...list,...this.store.getSeries(category,brand.id)]);
      const models=items.filter(item=>consistent(item?.name));
      if(!models.length)throw Error('WRONG_CATALOG');
      result.push({brand,category,family,models});
    }
    return result;
  }
  async lookup(request,{current,confirm,text=''}){
    const state={added:0};
    const read=async action=>{
      let timer,expired=false;
      try {
        const limit=new Promise(resolve=>{
          timer=setTimeout(()=>{expired=true;state.timedOut=true;resolve([])},this.timeoutMs);
        });
        return await Promise.race([action(()=>!expired&&current()),limit]);
      }catch{
        state.error=true;
        return [];
      }finally{clearTimeout(timer)}
    };
    const rows=await read(active=>this.che300(request,active));
    if(!current())return state;
    for(const {category,brand,family,models} of rows)
      state.added+=this.store.addCatalogFamily(category,brand,family,models);
    if(rows.length){
      state.che300=true;
      if(confirm())return state;
    }
    const service=this.guazi?.();
    if(!service||!current())return state;
    const regions=this.store.getRegions();
    const cities=regions.flatMap(p=>p.cities).filter(c=>c.name.length>1&&text.includes(c.name)&&
      !request.brand.includes(c.name)&&!request.series.includes(c.name));
    const city=cities.length===1?cities[0].name:'';
    const foreign=await read(active=>service.lookupFamilies({...request,city},active));
    if(!current()||!foreign.length)return state;
    // The native list is already persisted in Guazi's provider_catalog.
    // Project it for the same parser, never copy foreign IDs to models.
    const temp=new DataStore(':memory:');
    try {
      const {brand}=foreign[0],category='passenger';
      temp.replaceRegions(regions);
      temp.replaceBrands(category,[{id:String(brand.id),name:brand.name,initial:'#'}]);
      temp.replaceSeries(category,String(brand.id),foreign.map(({family})=>({id:String(family.id),name:family.name})));
      for(const {family,models} of foreign)temp.replaceModels(category,String(brand.id),String(family.id),models);
      state.guazi=true;
      confirm(temp.db,makeParser(temp.db,{strictQuotes:true}));
    }finally{temp.db.close()}
    return state;
  }
}

module.exports={LiveCatalogLookup};
