"""Personal Setup only. Build fresh SQLite files, never copy the live DB, its free pages or browser sessions."""
import json
import pathlib
import re
import sqlite3
import sys


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def select_keys(data, keys):
    return {k: data[k] for k in keys.split() if k in data}


def put_json(path, value):
    temp = path.with_suffix('.building')
    temp.write_text(dump(value), encoding='utf-8')
    temp.chmod(0o600)
    temp.replace(path)


def new_database(source, target):
    temp = target.with_suffix('.building')
    if temp.exists():
        temp.unlink()
    con = sqlite3.connect(temp.as_uri(), uri=True)
    temp.chmod(0o600)
    con.execute('attach database ? as src', (source.as_uri() + '?mode=ro',))
    con.execute('BEGIN')
    return con, temp


def copy_table(con, table, where=''):
    # Table names and conditions are fixed in this build script.
    schema = con.execute("select sql from src.sqlite_master where type='table' and name=?", (table,)).fetchone()
    if not schema:
        raise RuntimeError('缺表: ' + table)
    con.execute(schema[0])
    con.execute('insert into main.' + table + ' select * from src.' + table + where)
    indices = con.execute("select sql from src.sqlite_master where type='index' and sql is not null and tbl_name=?", (table,))
    for (index,) in indices.fetchall():
        con.execute(index)


def checked_close(con):
    if con.execute('pragma main.quick_check').fetchone() != ('ok',):
        raise RuntimeError('安装数据库校验失败')
    con.commit()
    con.close()


def export_accounts(con):
    # An opaque account ID identifies a local slot, not a valid web session.
    # Keep labels, numbers and login history so the slots can be re-verified.
    # Never migrate encrypted logins, usage counters or transient cooldowns.
    con.execute("""CREATE TABLE service_accounts (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, partition TEXT NOT NULL UNIQUE,
        request_count INTEGER NOT NULL DEFAULT 0, total_requests INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 0, cooldown_until INTEGER NOT NULL DEFAULT 0,
        phone_mask TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
        ever_authenticated INTEGER NOT NULL DEFAULT 0)""")
    con.execute("""insert into main.service_accounts(id,label,partition,phone_mask,phone,active,ever_authenticated)
        select id,label,partition,phone_mask,phone,active,ever_authenticated from src.service_accounts order by rowid""")
    row = con.execute("select value from src.app_settings where key='guazi.accounts.v1'").fetchone()
    guazi = []
    if row:
        for item in json.loads(row[0]):
            slot = select_keys(item, 'id label phone active everAuthenticated')
            if not re.fullmatch(r'[a-f0-9-]{36}', slot['id']):
                raise ValueError('瓜子账号编号格式异常')
            slot['requests'] = 0
            guazi.append(slot)
        con.execute("insert into main.app_settings values ('guazi.accounts.v1',?)", (dump(guazi),))
    return len(guazi)


def export_quotes(con):
    # Store valuation facts. Do not carry a provider request URL, raw
    # response or an unknown future field into the portable database.
    con.execute('CREATE TABLE quotes(cache_key TEXT PRIMARY KEY,payload TEXT NOT NULL,fetched_at INTEGER NOT NULL)')
    for key, value, at in con.execute('select cache_key,payload,fetched_at from src.quotes'):
        if not re.fullmatch(r'(?:guazi:(?:dealer|private):)?\d+:\d+:\d+:\d{4}-\d{1,2}:\d+(?:\.\d+)?', key):
            continue
        orig = json.loads(value)
        item = select_keys(orig, 'ok provider cached fetchedAt quoteBasis modelRuleVersion priceRuleVersion')
        prices = select_keys(orig.get('prices') or {}, 'excellent good normal')
        item['prices'] = {k: select_keys(v, 'low high') for k, v in prices.items() if isinstance(v, dict)}
        for field, keys in [('vehicle', 'name imageUrl imageData'),
                            ('providerModel', 'id name year seriesId order score imageUrl'),
                            ('requestParams', 'carId roadHaul cityId tagId')]:
            if isinstance(orig.get(field), dict):
                item[field] = select_keys(orig[field], keys)
        con.execute('insert into main.quotes values(?,?,?)', (key, dump(item), at))


def export_first_run(data, target):
    target.mkdir(parents=True, exist_ok=True)
    load = lambda name: json.loads((data / name).read_text(encoding='utf-8'))
    # Preserve user prompts, not this Mac's executable path, conversation or profile.
    doubao = select_keys(load('doubao-app-settings.json'), 'initialPrompt requestTemplate')
    knowledge = select_keys(load('reply-knowledge.json'), 'revision rows damageRulesUpdated')
    knowledge['rows'] = [select_keys(r, 'id name keywords content') for r in knowledge['rows']]
    put_json(target / 'doubao-app-settings.json', doubao)
    put_json(target / 'reply-knowledge.json', knowledge)
    female = target / 'female-source.sqlite'
    con, temp = new_database(data / 'voice-library' / female.name, female)
    copy_table(con, 'voice_source', ' where slot=1')
    if not con.execute('select 1 from main.voice_source where length(wav)>44').fetchone():
        raise RuntimeError('缺少女声源')
    checked_close(con)
    temp.replace(female)
    return len(knowledge['rows'])


def build(src, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    db, temp = new_database(src, dest)
    tables = ('metadata brands series models provinces cities vehicle_photos provider_catalog '
              'catalog_photo_links shared_vehicle_photo_links voice_source voice_scene_audio voice_catalog '
              'shadow_samples shadow_retention_v2 shadow_interval_v3 shadow_comparables_v4 app_settings').split()
    filters = {
        'metadata': " where key='regions' or key='verified-catalog-additions' or key like 'brands:%' or key like 'series:%' or key like 'models:%'",
        'app_settings': """ where key in ('quote.provider','shadow.regression.v1','live.quoteIntervalSeconds',
            'live.historyCardCount','live.idleCachedQuotes.v1','voice.windowsBatchLimit','shadow.portable.backfillSince')"""
    }
    for table in tables:
        copy_table(db, table, filters.get(table, ''))
    guazi = export_accounts(db)
    export_quotes(db)
    catalog = json.loads(db.execute('select json from main.voice_catalog where slot=1').fetchone()[0])
    catalog['draft'] = None
    db.execute('update main.voice_catalog set json=? where slot=1', (dump(catalog),))
    rows = [r for scene in catalog['scenes'].values() for r in scene['rows']]
    if not all(db.execute('select 1 from main.voice_scene_audio where clip=? and length(wav)>44',
                          (r['clip'],)).fetchone() for r in rows):
        raise RuntimeError('话术引用的录音不完整')
    counts = {t: db.execute('select count(*) from main.' + t).fetchone()[0]
              for t in tables + ['service_accounts', 'quotes']}
    counts.update(guazi=guazi, scripts=len(rows), keywordRows=sum(bool(r.get('commentRule')) for r in rows))
    checked_close(db)
    counts['knowledge'] = export_first_run(src.parent, dest.parent / 'first-run')
    temp.replace(dest)
    print(dump(counts))


if __name__ == '__main__':
    build(*(pathlib.Path(arg).resolve() for arg in sys.argv[1:3]))
