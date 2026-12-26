"""Cross-build static integrity check: NSIS CRC and every staged payload's decompressed digest."""
import argparse, hashlib, json, lzma, mmap, pathlib, struct, zlib
args=argparse.ArgumentParser()
args.add_argument('exe',type=pathlib.Path)
args.add_argument('stage',type=pathlib.Path)
args.add_argument('fetcher',nargs='?',type=pathlib.Path)
args.add_argument('personal',nargs='?',type=pathlib.Path)
args.add_argument('--online',action='store_true')
args.add_argument('--compact-seed',type=pathlib.Path)
opt=args.parse_args()
exe,stage=opt.exe,opt.stage
def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        while b:=f.read(512*1024):h.update(b)
    return h.hexdigest()
want={digest(p):str(p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()}
fetch=pathlib.Path(__file__).parent/'fetch'
forbidden={f['sha256']:f['name'] for f in json.loads((fetch/'models.json').read_text())['files']}
if opt.online:
    assert opt.fetcher, 'Online installer must embed a downloader'
    for f in json.loads((fetch/'cuda.json').read_text())['files']:
        expected=pathlib.Path('resources/voice-win/cuda')/f['name']
        assert want.pop(f['sha256'],None)==str(expected), 'Wrong staged runtime: '+f['name']
        forbidden[f['sha256']]=f['name']
if opt.fetcher: want[digest(opt.fetcher)]='model-fetch.exe'
if opt.compact_seed:
    assert opt.online and opt.personal, 'Compact resources belong only in personal online Setup'
    original='resources/defaults/catalog-seed.sqlite'
    old_sha=digest(stage/original)
    assert want.pop(old_sha,None)==original
    forbidden[old_sha]='uncompressed catalog seed'
    want[digest(opt.compact_seed)]='seed.zip'
    want[digest(pathlib.Path(__file__).with_name('restore-seed.py'))]='restore-seed.py'
if opt.personal:
    for name in ('reply-knowledge.json','doubao-app-settings.json','female-source.sqlite'):
        want[digest(opt.personal/name)]=name
with exe.open('rb') as f, mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ) as m:
    assert m[:2]==b'MZ'
    head=m.find(b'\xef\xbe\xad\xdeNullsoftInst')-4
    assert head>0 and head+struct.unpack_from('<I',m,head+24)[0]==len(m)
    assert zlib.crc32(memoryview(m)[512:-4])==struct.unpack_from('<I',m,len(m)-4)[0]
    pos=head+28
    present=set()
    while pos<len(m)-4:
        n,=struct.unpack_from('<I',m,pos);pos+=4;compressed=n>>31;n &=0x7fffffff
        assert pos+n<=len(m)-4
        z=None
        if compressed and opt.online:
            # NSIS non-solid LZMA1: one five-byte filter header per compressed block.
            assert n>5 and m[pos:pos+5]==struct.pack('<BI',0x5d,32<<20)
            z=lzma.LZMADecompressor(format=lzma.FORMAT_RAW,filters=[
                {'id':lzma.FILTER_LZMA1,'dict_size':32<<20,'lc':3,'lp':0,'pb':2}])
            pos+=5;n-=5
        elif compressed:
            z=zlib.decompressobj(-15)
        h=hashlib.sha256()
        for at in range(pos,pos+n,128*1024):
            b=m[at:min(pos+n,at+128*1024)]
            if z and opt.online:
                h.update(z.decompress(b,max_length=4<<20))
                while not z.eof and not z.needs_input:
                    h.update(z.decompress(b'',max_length=4<<20))
            else:
                h.update(z.decompress(b) if z else b)
        if z:
            if not opt.online: h.update(z.flush())
            assert z.eof and not z.unused_data
        sha=h.hexdigest()
        present.add(sha)
        assert sha not in forbidden, 'Unexpected embedded download: '+forbidden[sha]
        want.pop(sha,None);pos+=n
    assert pos==len(m)-4
assert not want, str(list(want.values()))
if not opt.compact_seed:
    assert digest(pathlib.Path(__file__).with_name('restore-seed.py')) not in present, 'Unexpected personal seed helper'
print('Verified NSIS CRC and all expected embedded payloads.')
