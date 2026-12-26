"""Resident protocol smoke. Optional --gpu [--gpu-compat] [--female DB] [--pair].
Read-only inputs. Measure whole WAV latency, never play or save the audio.
"""
import argparse,array,base64,io,json,pathlib,sqlite3,subprocess,time,wave
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('engine',type=pathlib.Path,help='valuation-voice.exe')
parser.add_argument('models',type=pathlib.Path,help='directory containing both GGUFs')
parser.add_argument('seed',type=pathlib.Path,help='read-only voice source database')
parser.add_argument('--gpu',action='store_true')
parser.add_argument('--gpu-compat',action='store_true')
parser.add_argument('--female',type=pathlib.Path)
parser.add_argument('--pair',action='store_true',help='submit two jobs together on one model and verify a real shared decode step')
args=parser.parse_args()
engine,models,seed=args.engine.resolve(),args.models.resolve(),args.seed.resolve()
def source(file):
    db=sqlite3.connect(file.resolve().as_uri()+'?mode=ro',uri=True)
    try:
        row=db.execute("select id,wav,ref_text from voice_source where slot=1").fetchone()
        if not row: raise RuntimeError('Missing voice source')
        return row
    finally: db.close()
male=source(seed)
jobs=[(male,'这台车，四万八。'),(male,'五万。')]
flags=[]
if args.gpu or args.gpu_compat:
    flags=['--gpu']+(['--gpu-compat'] if args.gpu_compat else [])
    line='小陈老板，这台朗逸，咱们收车大概在四万八到五万六左右。'
    jobs=[(male,'你好。')]+[(male,line)]*3
if args.female:
    female=source(args.female)
    assert male[0]!=female[0]
    jobs.extend([(female,'上牌年份和公里数，发在评论区就行。'),jobs[-1],(female,'我们这边报的是收车价。')])
if args.pair:
    jobs=[(male,'小陈老板，这台朗逸，咱们收车大概在四万八到五万六左右。'),
          (female if args.female else male,'你好，老板。')]
p=subprocess.Popen([str(engine),*flags,*(['--batch=2'] if args.pair else [])],cwd=models,stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf-8')
try:
    seen=set()
    pending={}
    def submit(i,row,text):
        request={'engine':'base','id':str(i),'text':text,'refId':row[0],'refText':row[2],
                 'clean':True,'seed':42 if flags or args.pair else 41+i}
        hit=row[0] in seen
        if not hit:request['refWav']=base64.b64encode(row[1]).decode()
        pending[str(i)]=(row,hit,time.perf_counter(),{})
        p.stdin.write(json.dumps(request)+'\n');p.stdin.flush()
    if args.pair:
        for i,(row,text) in enumerate(jobs):submit(i,row,text)
    for i,(row,text) in enumerate(jobs):
        if not args.pair:submit(i,row,text)
        while line:=p.stdout.readline():
            try:m=json.loads(line)
            except ValueError:continue
            rid=m.get('id')
            if rid not in pending:continue
            row,hit,begin,info=pending[rid]
            if m.get('error') or m.get('cancelled'):raise RuntimeError(m.get('error','cancelled'))
            if 'health' in m:info['health']=m['health']
            if 'backend' in m:info['backend']=m['backend']
            if not m.get('done'):continue
            pending.pop(rid)
            health,backend=info.get('health',{}),info.get('backend',{})
            buf=base64.b64decode(m['wav'],validate=True)
            elapsed=time.perf_counter()-begin
            seen.add(row[0])
            if args.pair:
                assert backend['batchLimit']==2 and health['peakBatch']==2,'no shared decode step'
            elif flags or args.female:
                assert health['referenceCacheHit']==int(hit) and set(m['refs'])==seen
            if flags:
                assert backend.get('device')=='CUDA0'
                expected=health['gpuCC']>=700 and not args.gpu_compat
                assert health['flashAttention']==int(expected) and backend.get('flashAttention') is expected
            with wave.open(io.BytesIO(buf),'rb') as wav:
                samples=array.array('h',wav.readframes(wav.getnframes()))
                assert wav.getframerate()==24000 and wav.getnchannels()==1 and max(map(abs,samples))>64
                duration=len(samples)/24000
                print(json.dumps(dict(run=int(rid),voice='male' if row is male else 'female',cached=bool(health.get('referenceCacheHit',hit)),
                    device=backend.get('device'),audioSec=round(duration,3),elapsedSec=round(elapsed,3),
                    rtf=round(elapsed/duration,3),**{k:health.get(k) for k in
                    ['gpuCC','flashAttention','batchLimit','peakBatch','graphReplays','referenceMs','prefillMs','talkerMs','predictorMs']})),flush=True)
            break
        else:raise RuntimeError('worker exited without audio, rc='+str(p.poll()))
finally:
    p.stdin.close()
    try:p.wait(timeout=5)
    except subprocess.TimeoutExpired:p.kill();p.wait()
