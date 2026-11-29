'use strict';
const {RetentionShadow,compact}=require('./quote-retention');

// Fixed before the chronological holdout. Available at prediction time; no
// prices, providers, vehicle IDs or vocabulary learned from the test period.
function intervalFeatures(features){
  const x=compact(features),age=x[3],price=x[2]?x[1]-Math.log(15):0;
  return [...x,Math.log1p(age*10),age*price,age*x[8],age*x[9],
    Math.max(0,age-.3),Math.max(0,age-.8),age*x[10]];
}
class IntervalShadow{
  constructor(){
    this.lower=new RetentionShadow(intervalFeatures,31);
    this.upper=new RetentionShadow(intervalFeatures,31);
    this.spreadSum=0;
  }
  add(x,make,series,low,high,sign=1){
    this.lower.add(x,make,series,low,sign);
    this.upper.add(x,make,series,high,sign);
    this.spreadSum+=sign*(high-low)/(high+low);
  }
  // V2 had no endpoints: for a fair comparator give its midpoint the
  // mean relative half-width of training quotes, never the current answer.
  baseline(mid){
    if(mid==null || !this.lower.count)return null;
    const spread=this.spreadSum/this.lower.count;
    return {low:mid*(1-spread),high:mid*(1+spread)};
  }
  predict(x,make,series){
    const a=this.lower.predict(x,make,series),b=this.upper.predict(x,make,series);
    if(a==null || b==null)return null;
    // An extrapolated pair can cross. Publish ordered prices, not a
    // negative width. Do not clip either endpoint to the teacher's quote.
    return {low:Math.min(a,b),high:Math.max(a,b),mid:(a+b)/2,shadow:true};
  }
}
module.exports={IntervalShadow};
