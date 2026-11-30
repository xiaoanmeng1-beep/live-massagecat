"""Host-equivalent protocol smoke: one real reference, two sequential requests, no WAV written."""
import base64,io,json,pathlib,sqlite3,subprocess,sys,wave,array
engine,models,seed=map(lambda x:pathlib.Path(x).resolve(),sys.argv[1:4])
with sqlite3.connect(seed.as_uri()+'?mode=ro',uri=True) as db:
    row=db.execute("select id,wav,ref_text from voice_source where slot=1").fetchone()
assert row
p=subprocess.Popen([str(engine)],cwd=models,stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf-8')
try:
    for i,text in enumerate(['这台车，四万八。','五万。']):
        args={'engine':'base','id':str(i),'text':text,'refId':row[0],'refText':row[2],'clean':True,'seed':41+i}
        if i==0:args['refWav']=base64.b64encode(row[1]).decode()
        p.stdin.write(json.dumps(args)+'\n');p.stdin.flush()
        while line:=p.stdout.readline():
            try:m=json.loads(line)
            except ValueError:continue
            if m.get('error') or m.get('cancelled'):raise RuntimeError(m)
            if not m.get('done'):continue
            assert m['id']==str(i);buf=base64.b64decode(m['wav'],validate=True)
            with wave.open(io.BytesIO(buf),'rb') as wav:
                samples=array.array('h',wav.readframes(wav.getnframes()))
                assert wav.getframerate()==24000 and wav.getnchannels()==1 and max(map(abs,samples))>64
                print('Reference supplied' if i==0 else 'Cached reference reused',': valid WAV,',round(len(samples)/24000,2),'seconds',flush=True)
            break
        else:raise RuntimeError('worker exited without audio, rc='+str(p.poll()))
finally:
    p.stdin.close()
    try:p.wait(timeout=5)
    except subprocess.TimeoutExpired:p.kill();p.wait()
