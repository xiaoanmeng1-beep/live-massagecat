'use strict';
// Build hosts need Go; installed desktops only need the resulting binary.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const option=(key,value)=>{const i=process.argv.indexOf('--'+key);return i<0?value:process.argv[i+1];};
const platform=option('platform',process.platform),arch=option('arch',process.arch);
const GOOS={darwin:'darwin',win32:'windows',linux:'linux'}[platform],GOARCH={arm64:'arm64',x64:'amd64'}[arch];
if(!GOOS||!GOARCH)throw Error('Unsupported live collector target');
const source=path.resolve(option('source',path.join(root,'integrations/douyin-live')));
const output=path.resolve(option('out',path.join(root,'app/douyin-live',platform+'-'+arch,'collector'+(platform==='win32'?'.exe':''))));
const notices=path.join(path.dirname(output),'licenses.txt');
const optional=process.argv.includes('--if-needed');
if(optional&&fs.existsSync(output)&&fs.existsSync(notices)){
  const built=fs.statSync(output).mtimeMs;
  if(fs.readdirSync(source).filter(f=>/\.(go|sum|mod)$/.test(f)).every(f=>fs.statSync(path.join(source,f)).mtimeMs<=built)
     &&fs.statSync(__filename).mtimeMs<=built)process.exit(0);
}
const env={...process.env,GOOS,GOARCH,CGO_ENABLED:'0',GOWORK:'off',GO111MODULE:'on',
  GOTOOLCHAIN:process.env.GOTOOLCHAIN||'auto',GOSUMDB:process.env.GOSUMDB||'sum.golang.org'};
const go=(...args)=>execFileSync(process.env.GO_BINARY||'go',args,{cwd:source,env,encoding:'utf8',stdio:['ignore','pipe','inherit']});
try{
  fs.mkdirSync(path.dirname(output),{recursive:true});
  go('build','-mod=readonly','-trimpath','-buildvcs=false','-ldflags=-s -w','-o',output,'.');
  const modules=go('list','-mod=readonly','-deps','-f','{{with .Module}}{{if not .Main}}{{.Path}}@{{.Version}}\t{{.Dir}}{{end}}{{end}}','.').trim().split(/\r?\n/);
  const all=['Go runtime\t'+go('env','GOROOT').trim(),...new Set(modules.sort())].map(line=>{
    const [name,dir]=line.split('\t');
    const license=fs.readdirSync(dir).filter(f=>/^(?:LICENSE|COPYING|NOTICE)(?:\.(?:md|txt))?$/i.test(f));
    return [name,...license.map(f=>fs.readFileSync(path.join(dir,f),'utf8'))].join('\n');
  });
  fs.writeFileSync(notices,all.join('\n\n'));
  console.log('Built Douyin live collector:',platform,arch);
}catch(error){
  if(!optional)throw error;
  console.warn('未构建直连组件；本次开发运行沿用网页采集。');
}
