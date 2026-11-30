'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),dist=path.join(root,'dist'),t=path.join(dist,'win-tools'),w=path.join(dist,'windows-work'),program=path.join(w,'program');
const setup=path.join(dist,'2CatPrice-Setup-'+require('../../package.json').version+'-win-x64.exe'),nsh=path.join(w,'remove-files.nsh');
const remove=[];
function list(dir=''){for(const file of fs.readdirSync(path.join(program,dir),{withFileTypes:true})){
 const rel=path.join(dir,file.name);
 if(/[\x00-\x1F"$]/.test(rel)||rel.split(path.sep)[0]==='data')throw Error('Unexpected installer path: '+rel);
 const win=rel.split(path.sep).join('\\');
 if(file.isDirectory()){list(rel);remove.push('RMDir "$INSTDIR\\'+win+'"');}
 else remove.push('Delete "$INSTDIR\\'+win+'"');
}}
list();fs.writeFileSync(nsh,'\ufeff'+remove.join('\r\n')+'\r\n');
const nsis=path.join(t,'makensis/3.13');
execFileSync(process.env.MAKENSIS||path.join(nsis,'bin/makensis'),['-V3','-INPUTCHARSET','UTF8','-DRELEASE_VERSION='+require('../../package.json').version,'-DSETUP='+setup,'-DREMOVE_LIST='+nsh,'-DPROGRAM='+program,'-DFETCHER='+path.join(t,'model-fetch.exe'),'-DICON='+path.join(root,'build/icon.ico'),path.join(__dirname,'setup.nsi')],{stdio:'inherit',env:{...process.env,NSISDIR:process.env.NSISDIR||path.join(nsis,'share/nsis')}});
const hash=crypto.createHash('sha256');const stream=fs.createReadStream(setup);
stream.on('data',v=>hash.update(v));stream.on('end',()=>{fs.writeFileSync(setup+'.sha256',hash.digest('hex')+'  '+path.basename(setup)+'\n');console.log(setup,fs.statSync(setup).size,'bytes');});
