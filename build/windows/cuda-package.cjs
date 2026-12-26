'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),tools=path.join(root,'dist/win-tools'),out=path.join(tools,'cuda-package');
fs.mkdirSync(out,{recursive:true});
fs.copyFileSync(path.join(tools,'obj-cuda/voice-cuda.dll'),path.join(out,'voice-cuda.dll'));
const cuda=process.env.CUDA_PATH;
if(!cuda)throw Error('CUDA_PATH missing');
for(const name of ['cublas64_12.dll','cublasLt64_12.dll'])fs.copyFileSync(path.join(cuda,'bin',name),path.join(out,name));
// CUDA redistributable license accompanies only the runtime libraries used here.
const license=['CUDA-EULA.txt','EULA.txt','EULA'].map(n=>path.join(cuda,n)).find(fs.existsSync);
if(!license)throw Error('CUDA redistribution license missing');
fs.copyFileSync(license,path.join(out,'CUDA-EULA.txt'));
// Validate imports and reject accidentally dynamic MSVC/OpenMP dependencies.
const imports=execFileSync('dumpbin',['/dependents',path.join(out,'voice-cuda.dll')],{encoding:'utf8'});
if(/VCRUNTIME|MSVCP\d|VCOMP|libomp|cudart64/i.test(imports))throw Error('Unbundled runtime dependency: '+imports);
// Hosted Windows runner has no GPU. Loading and enumerating must still work;
// no driver is a detected condition, not a missing DLL or a silent CPU backend.
const smoke=`import ctypes,os,sys
directory=os.path.abspath(sys.argv[1])
with os.add_dll_directory(directory):
 dll=ctypes.CDLL(os.path.join(directory,'voice-cuda.dll'))
 run=dll.tc_voice_main
 run.argtypes=[ctypes.c_int,ctypes.POINTER(ctypes.c_char_p)]
 run.restype=ctypes.c_int
 args=(ctypes.c_char_p*3)(b'valuation-voice',b'--gpu-info',None)
 sys.exit(run(2,args))
`;
const probe=JSON.parse(execFileSync('python',['-c',smoke,out],{encoding:'utf8',timeout:30000}));
if(!Array.isArray(probe.devices))throw Error('Windows CUDA enumeration smoke failed');
const files=fs.readdirSync(out).filter(n=>n!=='manifest.json').map(name=>({name,size:fs.statSync(path.join(out,name)).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex')}));
const commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({schema:1,commit,cuda:'12.8.1',architectures:['61','70','75','75-ptx','86'],files},null,2));
console.log(imports);console.log('CUDA artifact packaged; GPU synthesis still requires a real GPU.');
