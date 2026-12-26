'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const option=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i<0?fallback:process.argv[i+1];};
const platform=option('platform',process.platform),arch=option('arch',process.arch);
const os={darwin:'darwin',win32:'windows',linux:'linux'}[platform],goarch={arm64:'arm64',x64:'amd64'}[arch];
if(!os||!goarch)throw Error('Unsupported notifier target');
const source=option('source',path.join(root,'integrations/douyin-im'));
const output=option('out',path.join(root,'app/douyin-im',platform+'-'+arch,'notifier'+(platform==='win32'?'.exe':'')));
if(!fs.existsSync(path.join(source,"go.mod"))&&fs.existsSync(output)){console.log("Using bundled notifier",platform,arch);process.exit(0)}
fs.mkdirSync(path.dirname(output),{recursive:true});
execFileSync(process.env.GO_BINARY||'go',['build','-trimpath','-ldflags=-s -w','-o',output,'.'],{cwd:source,stdio:'inherit',env:{...process.env,GO111MODULE:'on',GOOS:os,GOARCH:goarch,CGO_ENABLED:'0'}});
console.log('Built Douyin notifier:',platform,arch);
