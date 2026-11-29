'use strict';

// Only the already-committed reference panel is read here. Distances use
// car attributes; the primary key is for removal/tie-breaking, not a feature.
const MAX_NEIGHBORS=8, HALF_YEAR_MS=180*86400000;
const square=n=>n*n;
function identity(key){
  const m=/^(?:che300|guazi:(?:dealer|private)):([^:]+:[^:]+:(\d+):[^:]+:[^:]+):\d+$/.exec(key);
  return {id:m?.[2],input:m?.[1]};
}
const familyKey=(make,series)=>make&&series?JSON.stringify([make,series]):null;
function bump(counts,key,delta){
  if(!key)return;
  const n=(counts.get(key)||0)+delta;
  if(n)counts.set(key,n);else counts.delete(key);
}
function distance(x,y,make,series,r){
  const sameMake=make&&make===r.make,sameFamily=sameMake&&series&&series===r.series;
  let d=sameFamily ? 0 : sameMake ? 0.6 : 1.2;
  // x[1] = log guide, x[3] = age / 10, x[5] = log1p(mileage) / 4,
  // x[10] = displacement / 5. Missing guide isn't a price of zero.
  d+=x[2]&&y[2]?square((x[1]-y[1])/.45):x[2]!==y[2]?3:1;
  d+=square((x[3]-y[3])/.25)+square((x[5]-y[5])/.2);
  d+=3*(x[8]!==y[8])+2*(x[9]!==y[9]);
  d+=x[10]&&y[10]?square((x[10]-y[10])/.16):.3*(x[10]!==y[10]);
  for(let i=36;i<48;i++)if(x[i]!==y[i])d+=i<40 ? 0.08 : 0.15;
  return d;
}
class ComparableQuotes{
  constructor(){this.rows=new Map();this.models=new Map();this.families=new Map()}
  remember(key,x,make,series,lo,hi,at){
    this.forget(key);
    const id=identity(key).id,family=familyKey(make,series);
    this.rows.set(key,{key,x,make,series,id,family,lo,hi,at});
    bump(this.models,id,1);bump(this.families,family,1);
  }
  forget(key){
    const r=this.rows.get(key);if(!r)return;
    this.rows.delete(key);bump(this.models,r.id,-1);bump(this.families,r.family,-1);
  }
  nearest(x,make,series,at){
    const best=[];
    for(const row of this.rows.values()){
      const w=Math.pow(2,-Math.max(0,at-row.at)/HALF_YEAR_MS)/square(1+distance(x,row.x,make,series,row));
      if(!w)continue;
      let i=best.length-1;
      const better=n=>w>n.w||w===n.w&&(row.at>n.row.at||row.at===n.row.at&&row.key<n.row.key);
      if(best.length===MAX_NEIGHBORS&&!better(best[i]))continue;
      while(i>=0&&better(best[i]))i--;
      best.splice(i+1,0,{row,w});if(best.length>MAX_NEIGHBORS)best.pop();
    }
    return best;
  }
  predict(interval,x,make,series,at,base=interval.predict(x,make,series)){
    if(!base)return null;
    // Compare actual vs model on each neighbour's OWN inputs before applying
    // its correction to the target. Do not treat a similar car's raw price
    // as the target's price. A unit prior shrinks remote/sparse evidence.
    let lo=0,hi=0,total=1;
    for(const {row:r,w} of this.nearest(x,make,series,at)){
      const ref=interval.predict(r.x,r.make,r.series);
      lo+=w*Math.log(r.lo/ref.low);hi+=w*Math.log(r.hi/ref.high);total+=w;
    }
    const a=base.low*Math.exp(lo/total),b=base.high*Math.exp(hi/total);
    return {low:Math.min(a,b),high:Math.max(a,b),mid:(a+b)/2,shadow:true};
  }
}
module.exports={ComparableQuotes,identity,familyKey};
