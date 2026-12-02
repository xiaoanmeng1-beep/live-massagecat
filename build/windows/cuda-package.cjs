'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),tools=path.join(root,'dist/win-tools'),out=path.join(tools,'cuda-package');
fs.mkdirSync(out,{recursive:true});
fs.copyFileSync(path.join(tools,'obj-cuda/voice-cuda.dll'),path.join(out,'voice-cuda.dll'));
const cuda=process.env.CUDA_PATH;
if(!cuda)throw Error('CUDA_PATH missing');
for(const name of ['cublas64_12.dll','cublasLt64_12.dll'])fs.copyFileSync(path.join(cuda,'bin',name),path.join(out,name));
// CUDA redistributable license accompanies only the runtime libraries used here.
const license=['EULA.txt','EULA'].map(n=>path.join(cuda,n)).find(fs.existsSync);
if(!license)throw Error('CUDA redistribution license missing');
fs.copyFileSync(license,path.join(out,'CUDA-EULA.txt'));
// Validate imports and reject accidentally dynamic MSVC/OpenMP dependencies.
const imports=execFileSync('dumpbin',['/dependents',path.join(out,'voice-cuda.dll')],{encoding:'utf8'});
if(/VCRUNTIME|MSVCP\d|VCOMP|libomp|cudart64/i.test(imports))throw Error('Unbundled runtime dependency: '+imports);
const files=fs.readdirSync(out).filter(n=>n!=='manifest.json').map(name=>({name,size:fs.statSync(path.join(out,name)).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex')}));
const commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({schema:1,commit,cuda:'12.8.1',architectures:['61','75-ptx','86'],files},null,2));
console.log(imports);console.log('CUDA artifact packaged; GPU synthesis still requires a real GPU.');
