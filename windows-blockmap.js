'use strict';
// Shared by the release build and the Windows client. Blocks are cut on
// content, not on absolute offsets: inserting a few bytes near the beginning
// must not invalidate the rest of a 360 MB installer.
const fs=require('node:fs'),{createHash}=require('node:crypto');
const MIN=128*1024,MAX=512*1024,MARKER=Buffer.from([0x91,0xd6]);
const MAX_INDEX=2*1024*1024,SCHEMA='2cat-blocks-1';
const sha=b=>createHash('sha256').update(b).digest('hex');
const installerName=v=>'2CatPrice-Update-'+v+'-win-x64.exe';

async function blockMap(file){
  const hash=createHash('sha256'),blocks=[];
  let size=0,left=Buffer.alloc(0);
  for await(const part of fs.createReadStream(file,{highWaterMark:1024*1024})){
    size+=part.length;
    if(size>=2**31)throw Error('更新文件过大');
    hash.update(part);
    left=left.length?Buffer.concat([left,part]):part;
    while(left.length>=MAX){
      const i=left.subarray(0,MAX).indexOf(MARKER,MIN-MARKER.length);
      const n=i<0?MAX:i+MARKER.length;
      blocks.push([n,sha(left.subarray(0,n))]);
      left=left.subarray(n);
    }
  }
  // Also look for a boundary in the last partial window.
  while(left.length){
    const i=left.indexOf(MARKER,MIN-MARKER.length);
    const n=i<0?left.length:i+MARKER.length;
    blocks.push([n,sha(left.subarray(0,n))]);left=left.subarray(n);
  }
  return {format:SCHEMA,size,sha256:hash.digest('hex'),blocks};
}

// A public map is a hint, not a trust root. It contains no local paths, URLs
// or source offsets. Only the authenticated full-file digest permits install.
function parseMap(bytes,offer){
  if(bytes.length>MAX_INDEX)throw Error('增量索引过大');
  const m=JSON.parse(bytes.toString('utf8'));
  if(m?.format!==SCHEMA||m.size!==offer.size||m.sha256!==offer.hash||Object.keys(m).length!==4||
     !Array.isArray(m.blocks)||!m.blocks.length||m.blocks.length>Math.ceil(m.size/MIN))
    throw Error('增量索引与更新包不符');
  let sum=0;
  for(const [i,b] of m.blocks.entries()){
    if(!Array.isArray(b)||b.length!==2||!Number.isSafeInteger(b[0])||b[0]<1||b[0]>MAX||
       (i<m.blocks.length-1&&b[0]<MIN)||typeof b[1]!=='string'||!/^[a-f0-9]{64}$/.test(b[1]))
      throw Error('增量数据块无效');
    sum+=b[0];
  }
  if(sum!==m.size)throw Error('增量索引长度不符');
  return m;
}

// Ranges are half-open everywhere except on the wire. Local offsets come
// exclusively from the installer in the application's own update cache.
function reusableRanges(base,target){
  const index=new Map(),ranges=[];
  let offset=0;
  for(const [n,h] of base.blocks){
    if(!index.has(h))index.set(h,{n,offset});
    offset+=n;
  }
  let start=0;
  for(const [n,h] of target.blocks){
    const hit=index.get(h),prev=ranges.at(-1);
    if(hit?.n===n){
      if(prev&&prev.end===start&&prev.offset+(start-prev.start)===hit.offset)prev.end+=n;
      else ranges.push({start,end:start+n,offset:hit.offset});
    }
    start+=n;
  }
  return ranges;
}

// Saved downloads take precedence, including when a crash occurred while
// appending a local block to the contiguous .part file.
function plan(size,saved,reuse=[]){
  const pieces=[];
  let ri=0,at=0;
  function gap(to){
    while(at<to){
      while(ri<reuse.length&&reuse[ri].end<=at)ri++;
      const r=reuse[ri];
      if(!r||r.start>at){
        const end=Math.min(to,r?.start??to);
        pieces.push({start:at,end,kind:'net'});at=end;
      }else{
        const end=Math.min(to,r.end);
        pieces.push({start:at,end,kind:'local',offset:r.offset+at-r.start});at=end;
      }
    }
  }
  for(const s of saved){
    gap(s.start);
    pieces.push({...s,kind:'saved'});at=s.end;
  }
  gap(size);
  return pieces;
}

module.exports={blockMap,parseMap,reusableRanges,plan,installerName,MAX_INDEX};
