"""Cross-build static integrity check: NSIS CRC and every staged payload's decompressed digest."""
import hashlib, mmap, pathlib, struct, sys, zlib
exe,stage=map(pathlib.Path,sys.argv[1:3])
def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        while b:=f.read(512*1024):h.update(b)
    return h.hexdigest()
want={digest(p):str(p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()}
if len(sys.argv)>3: want[digest(pathlib.Path(sys.argv[3]))]='model-fetch.exe'
with exe.open('rb') as f, mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ) as m:
    assert m[:2]==b'MZ'
    head=m.find(b'\xef\xbe\xad\xdeNullsoftInst')-4
    assert head>0 and head+struct.unpack_from('<I',m,head+24)[0]==len(m)
    assert zlib.crc32(memoryview(m)[512:-4])==struct.unpack_from('<I',m,len(m)-4)[0]
    pos=head+28
    while pos<len(m)-4:
        n,=struct.unpack_from('<I',m,pos);pos+=4;z=zlib.decompressobj(-15) if n>>31 else None;n &=0x7fffffff
        assert pos+n<=len(m)-4
        h=hashlib.sha256()
        for at in range(pos,pos+n,256*1024):
            b=m[at:min(pos+n,at+256*1024)]
            h.update(z.decompress(b) if z else b)
        if z: h.update(z.flush());assert z.eof
        want.pop(h.hexdigest(),None);pos+=n
assert not want, str(list(want.values()))
print('Verified NSIS CRC and all expected embedded payloads.')
