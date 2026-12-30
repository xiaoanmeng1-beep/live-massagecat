'use strict';

const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\s·•\-()]/gu,'');
const makerPrefix=/^(?:上汽通用|上汽|一汽|东风|广汽|长安|北京|华晨|国产|进口)/u;
function catalogBrand(brands,raw){
  const key=norm(raw).replace(/^进口|进口$/gu,'').replace(/^(?:宝马)?bmw$/u,'宝马');
  const exact=brands.find(b=>norm(b)===key);
  if(exact)return exact;
  const unbranded=key.replace(/汽车$/u,'');
  if(unbranded.length>=2&&brands.includes(unbranded))return unbranded;
  const base=key.replace(makerPrefix,'');
  const shortName=brands.find(b=>norm(b)===base);
  if(shortName)return shortName;
  const short=base.replace(/汽车$/u,'');
  const choices=brands.filter(b=>norm(b).replace(makerPrefix,'').replace(/汽车$/u,'')===short);
  return short.length>=2&&choices.length===1?choices[0]:null;
}
function withMake(brand,name){
  if(name.startsWith(brand))return name;
  // Avoid repeating shared words: 东风风光 + 风光580, 长安欧尚 + 欧尚X5.
  for(let n=Math.min(brand.length-1,name.length-1);n>=2;n--){
    if(brand.endsWith(name.slice(0,n)))return brand.slice(0,-n)+name;
  }
  return brand+name;
}
function labels(name,brand){
  const [title,...aliases]=name.split(/[[\]、,，]/u).filter(Boolean);
  const names=new Set([name,title,...aliases]);
  // The platform adds the import marker to some series even when that
  // is their only name. Use the catalogue to validate the short spelling.
  if(/[（(]进口[）)]$/u.test(title))names.add(title.replace(/[（(]进口[）)]$/u,'').trim());
  // Some catalogues include the old numeric family before the spoken
  // name (e.g. "马自达3 昂克赛拉"). Never split short badge suffixes.
  const tail=title.match(/\s+([\p{Script=Han}]{2,})$/u)?.[1];
  if(tail)names.add(tail);
  for(const item of [...names]){
    if(item.startsWith(brand))names.add(item.slice(brand.length).trim());
    else{
      names.add(withMake(brand,item));
      // Two independent fields can produce “广汽传祺” + “传祺M8”.
      names.add(brand+item);
    }
  }
  names.delete('');
  return names;
}

// A letter suffix may be part of the official family, or it may be an
// independent word on a trim. A trim ending in “R-Line” is not the word “R”.
function editionOnModel(name,edition){
  const tokens=String(name).normalize('NFKC').toLowerCase().split(/[\s()（）/]+/u);
  return tokens.some((t,i)=>t===edition&&tokens[i+1]!=='line' || t===edition+'系列' || t===edition+'版' ||
    /^[a-z]+$/u.test(edition)&&t.startsWith(edition)&&/^\p{Script=Han}/u.test(t.slice(edition.length)));
}

// Only join an additional word if it occurs in the viewer's spelling AND
// in this catalogue. Don't infer e.g. GTI because a model merely supplied it.
function editionFamilies({catalog,names,models,spelling,target,brand}){
  const make=norm(brand);
  const bare=s=>s.replace(/进口$/u,'').replace(/^(国产|进口)/u,'');
  const clean=s=>bare(s.startsWith(make)?s.slice(make.length):s);
  const source=clean(spelling),label=clean(target);
  const out=new Map();
  const tail=source.match(/^([\p{Script=Han}]{1,10})([a-z]{1,5})$/u);
  if(!tail)return out;
  const [,prefix,edition]=tail;
  for(const name of catalog){
    if(/进口/u.test(target)&&!/进口/u.test(name))continue;
    if(!names.get(name).some(word=>{
      const base=clean(word);
      return base.length>=2 && base.startsWith(prefix) &&
        (label===base+edition || label===base);
    }))continue;
    if(models(name).some(row=>editionOnModel(row.name,edition)))out.set(name,edition);
  }
  return out;
}

// Recover an edition inside a colloquial “make + edition” span. Only an
// independently delimited catalogue token can narrow the selected models.
function namedEdition(source,families,models){
  const tail=source.match(/[\p{Script=Han}]{2,10}$/u)?.[0];
  if(!tail)return;
  const labels=new Set();
  for(const name of families){
    if(norm(name).includes(tail))return;
    for(const row of models(name)){
      for(const token of row.name.matchAll(/(?:^|\s)([\p{Script=Han}]{2,6}?)系列(?=\s|$)/gu))
        if(tail.endsWith(token[1])&&!name.includes(token[1]))labels.add(token[1]);
    }
  }
  if(labels.size===1)return [...labels][0];
}

// Lookup by the same full catalogue labels as the local join. A substring
// search here could turn PLUS into PRO, a domestic model into an import,
// or a request for one family into a background scan of the entire make.
function directoryFamilies(rows,{brand,series,names,origin}){
  const wanted=names.length?names:[series];
  const matches=rows.filter(r=>{
    if(!/^[1-9]\d{0,14}$/.test(String(r?.id))||!r.name)return false;
    if(origin&&/进口/.test(r.name)!==(origin==='进口'))return false;
    const words=[...labels(r.name,brand)].map(norm);
    return wanted.some(n=>{
      if(names.length&&/进口/.test(n)!==/进口/.test(r.name))return false;
      if(/进口/.test(n)&&!/进口/.test(r.name))return false;
      return words.includes(norm(n))||words.includes(norm(n.split('[')[0]));
    });
  });
  const exact=matches.filter(row=>wanted.some(n=>norm(row.name.split('[')[0])===norm(n.split('[')[0])));
  const distinct=new Map((!names.length&&exact.length?exact:matches).map(row=>[String(row.id),row]));
  return distinct.size<=2?[...distinct.values()]:[];
}

// A slow dropdown can still contain rows from the preceding selection.
// Compare entire known names (Model 3 vs Model Y, 大狗 vs 大狗 PLUS), not
// the first word. A bare trim alone, common in Guazi, is not a contradiction.
function makeTitleGuard(family,series){
  const clean=name=>String(name||'').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
  const label=item=>clean(item?.name).split('[')[0].trim();
  const expected=label(family);
  const others=[...new Set(series.map(label))].filter(name=>name&&name!==expected);
  return raw=>{
    const title=clean(raw).replace(/^\d{4}\s*款\s*/u,'').replace(/^改款\s+/u,'');
    const starts=name=>title===name||title.startsWith(name+' ');
    const own=starts(expected);
    return !!title&&!others.some(name=>(!own||name.length>expected.length)&&starts(name));
  };
}

module.exports={norm,makerPrefix,catalogBrand,withMake,labels,editionFamilies,namedEdition,editionOnModel,directoryFamilies,makeTitleGuard};
