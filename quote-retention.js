// Hierarchical ridge on log(target / guide price). Default = V2 midpoint;
// interval heads supply their feature projection and independent targets.
'use strict';
const vec=d=>new Float64Array(d),group=d=>({n:0,x:vec(d),y:0});
function addGroup(g,x,y,sign){
  g.n+=sign;g.y+=sign*y;
  for(let i=0;i<x.length;i++)g.x[i]+=sign*x[i];
}
const compact=x=>[...x.slice(0,12),...x.slice(36,48)];
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);

// Eliminate the series and make intercepts analytically; the remaining
// positive-definite system is independent of the number of model IDs.
function subtract(A,b,g,den){
  const D=b.length;
  for(let i=0;i<D;i++){
    const k=g.x[i]/den;b[i]-=k*g.y;
    for(let j=0;j<=i;j++)A[i*D+j]-=k*g.x[j];
  }
}
function solve(A,b){
  const D=b.length;
  for(let i=0;i<D;i++)for(let j=0;j<=i;j++){
    let n=A[i*D+j];for(let k=0;k<j;k++)n-=A[i*D+k]*A[j*D+k];
    A[i*D+j]=i===j?Math.sqrt(n):n/A[j*D+j];
  }
  for(let i=0;i<D;i++){for(let j=0;j<i;j++)b[i]-=A[i*D+j]*b[j];b[i]/=A[i*D+i]}
  for(let i=D-1;i>=0;i--){for(let j=i+1;j<D;j++)b[i]-=A[j*D+i]*b[j];b[i]/=A[i*D+i]}
  return b;
}
class RetentionShadow{
  constructor(project=compact,dimension=24){
    this.project=project;this.count=0;this.xx=new Float64Array(dimension*dimension);this.xy=vec(dimension);this.makes=new Map();this.beta=null;
  }
  add(features,make,series,target,sign=1){
    const D=this.xy.length,x=this.project(features),y=Math.log(target)-x[1]; // no guide: offset=0 and has-guide feature=0
    for(let i=0;i<D;i++){const v=sign*x[i];this.xy[i]+=v*y;for(let j=0;j<=i;j++)this.xx[i*D+j]+=v*x[j]}
    if(make){
      let g=this.makes.get(make);if(!g)this.makes.set(make,g={...group(D),families:new Map()});
      addGroup(g,x,y,sign);
      if(series){
        let f=g.families.get(series);if(!f)g.families.set(series,f=group(D));
        addGroup(f,x,y,sign);if(!f.n)g.families.delete(series);
      }
      if(!g.n)this.makes.delete(make);
    }
    this.count+=sign;this.beta=null;
  }
  fit(){
    const D=this.xy.length,A=this.xx.slice(),b=this.xy.slice();
    for(let i=0;i<D;i++)A[i*D+i]+=i===0 ? 0.001 : 0.1;
    for(const g of this.makes.values()){
      const h={n:g.n,x:g.x.slice(),y:g.y};
      for(const f of g.families.values()){
        const den=8+f.n,k=f.n/den;subtract(A,b,f,den);
        h.n-=k*f.n;h.y-=k*f.y;for(let i=0;i<D;i++)h.x[i]-=k*f.x[i];
      }
      g.adjusted=h;subtract(A,b,h,4+h.n);
    }
    this.beta=solve(A,b);
  }
  predict(features,make,series){
    if(this.count<30)return null;if(!this.beta)this.fit();
    const x=this.project(features),g=this.makes.get(make),h=g?.adjusted,f=g?.families.get(series);
    const bm=h?(h.y-dot(h.x,this.beta))/(4+h.n):0;
    const fs=f?(f.y-dot(f.x,this.beta)-f.n*bm)/(8+f.n):0;
    return Math.exp(Math.max(-5,Math.min(8,x[1]+dot(x,this.beta)+bm+fs)));
  }
}
module.exports={RetentionShadow,compact};
