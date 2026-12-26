'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),dist=path.join(root,'dist'),t=path.join(dist,'win-tools'),w=path.join(dist,'windows-work'),program=path.join(w,'program');
process.umask(0o077);
const online=!process.argv.includes('--offline'),compact=process.argv.includes('--compact');
if(compact&&!online)throw Error('--compact and --offline are mutually exclusive');
const setup=path.join(dist,'2CatPrice-Setup-'+require('../../package.json').version+'-win-x64'+(online?'-Online':'')+(compact?'-Compact':'')+'.exe');
const nsh=path.join(w,compact?'remove-files-compact.nsh':online?'remove-files-online.nsh':'remove-files.nsh'),personal=path.join(w,'defaults/first-run');
const scratch=compact?fs.mkdtempSync(path.join(w,'compact-build-')):null;
const buildTarget=compact?path.join(scratch,path.basename(setup)):setup;
try{
const {defines,verify}=require('./installer-tools.cjs').prepareInstaller(program,online,compact&&path.join(scratch,'seed.zip'));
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
execFileSync(process.env.MAKENSIS||path.join(nsis,'bin/makensis'),['-V3','-INPUTCHARSET','UTF8','-DRELEASE_VERSION='+require('../../package.json').version,'-DSETUP='+buildTarget,'-DREMOVE_LIST='+nsh,'-DPROGRAM='+program,'-DPERSONAL='+personal,...defines,'-DICON='+path.join(root,'build/icon.ico'),path.join(__dirname,'setup.nsi')],{stdio:'inherit',env:{...process.env,NSISDIR:process.env.NSISDIR||path.join(nsis,'share/nsis')}});
verify(buildTarget,personal);
if(compact)fs.renameSync(buildTarget,setup);
}finally{
  if(scratch)fs.rmSync(scratch,{recursive:true,force:true});
}
const hash=crypto.createHash('sha256');const stream=fs.createReadStream(setup);
stream.on('data',v=>hash.update(v));stream.on('end',()=>{fs.writeFileSync(setup+'.sha256',hash.digest('hex')+'  '+path.basename(setup)+'\n');console.log(setup,fs.statSync(setup).size,'bytes');});
