"""Personal install seed: create a NEW file, never clone the live database or its free pages."""
import sqlite3, pathlib, sys, json
src=pathlib.Path(sys.argv[1]).resolve(); dest=pathlib.Path(sys.argv[2]).resolve()
dest.parent.mkdir(parents=True,exist_ok=True)
tmp=dest.with_suffix('.building')
if tmp.exists(): tmp.unlink()
db=sqlite3.connect(tmp.as_uri(),uri=True);db.execute('attach database ? as src',(src.as_uri()+'?mode=ro',))
allowed='metadata brands series models provinces cities vehicle_photos provider_catalog catalog_photo_links shared_vehicle_photo_links voice_source voice_scene_audio voice_catalog shadow_samples shadow_retention_v2 shadow_interval_v3 shadow_comparables_v4 app_settings'.split()
db.execute('BEGIN')
counts={}
for table in allowed:
    schema=db.execute("select sql from src.sqlite_master where type='table' and name=?",(table,)).fetchone()
    if not schema: raise RuntimeError('缺表: '+table)
    db.execute(schema[0]);where=''
    if table=='metadata': where=" where key='regions' or key='verified-catalog-additions' or key like 'brands:%' or key like 'series:%' or key like 'models:%'"
    if table=='app_settings': where=" where key in ('quote.provider','shadow.regression.v1','live.quoteIntervalSeconds','voice.maxChannels','shadow.portable.backfillSince')"
    db.execute('insert into main.'+table+' select * from src.'+table+where)
    counts[table]=db.execute('select count(*) from main.'+table).fetchone()[0]
    for (index,) in db.execute("select sql from src.sqlite_master where type='index' and sql is not null and tbl_name=?",(table,)).fetchall(): db.execute(index)
catalog=json.loads(db.execute('select json from main.voice_catalog where slot=1').fetchone()[0]);catalog['draft']=None
db.execute('update main.voice_catalog set json=? where slot=1',(json.dumps(catalog,ensure_ascii=False),))
assert all(db.execute('select 1 from main.voice_scene_audio where clip=?',(r['clip'],)).fetchone() for scene in catalog['scenes'].values() for r in scene['rows'])
assert db.execute('pragma main.quick_check').fetchone()==('ok',)
db.commit();db.close();tmp.replace(dest);print(json.dumps(counts))
