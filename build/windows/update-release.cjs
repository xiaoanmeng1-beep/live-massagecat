'use strict';
// Build a public program-only payload, never from the private bootstrap installer.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dist=path.join(root,'dist'),work=path.join(dist,'windows-work');
const run=(cmd,args,env={})=>execFileSync(cmd,args,{cwd:root,stdio:'inherit',env:{...process.env,...env}});
run(process.execPath,[path.join(__dirname,'build-voice.cjs')]);
run(process.execPath,[path.join(__dirname,'stage.cjs'),'--update-only']);
const sourcePkg=process.env.RELEASE_REF?JSON.parse(execFileSync('git',['show',process.env.RELEASE_REF+':package.json'],{cwd:root,encoding:'utf8'})):require('../../package.json');
const program=path.join(work,'update-program'),v=sourcePkg.version,setup=path.join(dist,'2CatPrice-Update-'+v+'-win-x64.exe');
const asar=require('@electron/asar'),entries=asar.listPackage(path.join(program,'resources/app.asar'));
if(entries.some(x=>/(\.sqlite($|-)|installed-defaults\.js|feishu-alerts\.json|screen\.json|^[\\/]data[\\/])/i.test(x))||
  fs.existsSync(path.join(program,'resources/defaults'))||fs.existsSync(path.join(program,'data')))throw Error('公开更新包混入本机数据');
require('./check-release.cjs')(path.join(program,'resources/app.asar'));
const groups=fs.readdirSync(program).filter(x=>x!=='resources').concat(fs.readdirSync(path.join(program,'resources')).map(x=>'resources\\'+x));
if(groups.some(x=>!/^[a-zA-Z0-9_.\\-]+$/.test(x)))throw Error('更新包路径不受支持');
const list=path.join(work,'update-moves.nsh');
// Stage on the same volume. Move only package-owned items; preserve resources/defaults and data.
const install=[],undo=[];
groups.forEach((rel,i)=>{
  const target='$INSTDIR\\'+rel,old='$Work\\old\\'+i,source='$Work\\new\\'+rel;
  const glob=fs.statSync(path.join(program,...rel.split('\\'))).isDirectory()?'\\*.*':'';
  install.push('  IfFileExists "'+target+glob+'" 0 update_new_'+i,'  ClearErrors','  Rename "'+target+'" "'+old+'"','  IfErrors rollback',
    'update_new_'+i+':','  StrCpy $Touched '+(i+1),'  ClearErrors','  Rename "'+source+'" "'+target+'"','  IfErrors rollback');
  undo.unshift('  ${If} $Touched >= '+(i+1),'    IfFileExists "'+source+glob+'" +4 0','    ClearErrors','    Rename "'+target+'" "'+source+'"','    IfErrors rollbackFailed',
    '    IfFileExists "'+old+glob+'" 0 +4','    ClearErrors','    Rename "'+old+'" "'+target+'"','    IfErrors rollbackFailed','  ${EndIf}');
});
fs.writeFileSync(list,'\ufeff!macro ApplyChanges\n'+install.join('\n')+'\n!macroend\n!macro UndoChanges\n'+undo.join('\n')+'\n!macroend\n');
const nsis=path.join(dist,'win-tools/makensis/3.13');
const {defines,verify}=require('./installer-tools.cjs').prepareInstaller(program,true);
run(process.env.MAKENSIS||path.join(nsis,'bin/makensis'),['-V2','-INPUTCHARSET','UTF8','-DVERSION='+v,'-DSETUP='+setup,
  '-DPROGRAM='+program,'-DICON='+path.join(root,'build/icon.ico'),'-DMOVES='+list,...defines,path.join(__dirname,'update.nsi')],
  {NSISDIR:process.env.NSISDIR||path.join(nsis,'share/nsis')});
verify(setup);
(async()=>{const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(setup))h.update(b);
fs.writeFileSync(setup+'.sha256',h.digest('hex')+'  '+path.basename(setup)+'\n');console.log('更新包：',setup);})().catch(e=>{console.error(e);process.exitCode=1;});
