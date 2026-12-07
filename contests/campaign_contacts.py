"""Deduplicated campaign contacts backed by the original signup snapshots."""
import csv
from itertools import groupby
import json
import re

from validation import Invalid, phone

PROFILE_FIELDS = ('name', 'email', 'phone', 'organization', 'locale')


def contact_tables(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS campaign_contacts (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
            phone TEXT NOT NULL, organization TEXT NOT NULL, locale TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS campaign_contact_email ON campaign_contacts(email) WHERE email<>'';
        CREATE TABLE IF NOT EXISTS campaign_contact_phones (
            phone TEXT NOT NULL, contact_id INTEGER NOT NULL REFERENCES campaign_contacts(id),
            PRIMARY KEY(phone,contact_id));
        CREATE TABLE IF NOT EXISTS campaign_signup_contacts (
            signup_seq INTEGER PRIMARY KEY REFERENCES campaign_signups(seq),
            contact_id INTEGER NOT NULL REFERENCES campaign_contacts(id));
        CREATE INDEX IF NOT EXISTS campaign_signup_contacts_contact ON campaign_signup_contacts(contact_id,signup_seq);
        CREATE TABLE IF NOT EXISTS campaign_legacy_records (
            request_id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, raw TEXT,
            signup_seq INTEGER UNIQUE REFERENCES campaign_signups(seq),
            message_seq INTEGER UNIQUE REFERENCES campaign_messages(seq),
            ghost_synced INTEGER NOT NULL DEFAULT 0, ghost_attempted_at REAL NOT NULL DEFAULT 0,
            CHECK((signup_seq IS NULL) OR (message_seq IS NULL)),
            CHECK((raw IS NULL) = (signup_seq IS NULL AND message_seq IS NULL)));
        CREATE TABLE IF NOT EXISTS campaign_legacy_quality (
            id TEXT PRIMARY KEY, content_hash TEXT, status TEXT NOT NULL, reasons TEXT NOT NULL,
            suggestion TEXT, decision TEXT NOT NULL DEFAULT '', raw TEXT, source_type TEXT,
            site TEXT, kind TEXT, original_at REAL, message_key TEXT, counted INTEGER NOT NULL DEFAULT 0,
            duplicate_of TEXT);
        CREATE INDEX IF NOT EXISTS campaign_legacy_message_keys
            ON campaign_legacy_quality(site,message_key,original_at) WHERE duplicate_of IS NULL;
        CREATE TABLE IF NOT EXISTS campaign_legacy_bot_addresses (
            id TEXT PRIMARY KEY REFERENCES campaign_legacy_quality(id), email TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS campaign_legacy_bot_email ON campaign_legacy_bot_addresses(email);
        CREATE TABLE IF NOT EXISTS campaign_legacy_message_contacts (
            request_id TEXT PRIMARY KEY REFERENCES campaign_legacy_records(request_id),
            contact_id INTEGER NOT NULL REFERENCES campaign_contacts(id),
            message_seq INTEGER NOT NULL, site TEXT NOT NULL, data TEXT NOT NULL, created_at REAL NOT NULL);
        CREATE INDEX IF NOT EXISTS campaign_legacy_message_contact
            ON campaign_legacy_message_contacts(contact_id,message_seq);
        CREATE VIEW IF NOT EXISTS campaign_contact_evidence AS
            SELECT l.contact_id,s.seq,s.request_id,s.site,s.data,s.created_at,'signup' AS source,
                coalesce(q.status,'ok') AS quality,coalesce(q.decision,'') AS decision
            FROM campaign_signup_contacts l JOIN campaign_signups s ON s.seq=l.signup_seq
            LEFT JOIN campaign_legacy_quality q ON q.id=s.request_id
            UNION ALL
            SELECT l.contact_id,l.message_seq,l.request_id,l.site,l.data,l.created_at,'message',
                coalesce(q.status,'ok'),coalesce(q.decision,'')
            FROM campaign_legacy_message_contacts l
            LEFT JOIN campaign_legacy_quality q ON q.id=l.request_id;
        CREATE TRIGGER IF NOT EXISTS campaign_legacy_message_purge BEFORE DELETE ON campaign_messages
            BEGIN
                UPDATE campaign_legacy_records SET raw=NULL,message_seq=NULL WHERE message_seq=OLD.seq;
            END;
        CREATE TRIGGER IF NOT EXISTS campaign_legacy_message_quality_purge BEFORE DELETE ON campaign_messages
            BEGIN
                UPDATE campaign_legacy_quality SET raw=NULL WHERE id=OLD.request_id OR duplicate_of=OLD.request_id;
            END;
        CREATE TABLE IF NOT EXISTS legacy_ebook_requests (
            day TEXT NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, count INTEGER NOT NULL,
            PRIMARY KEY(day,book_id));
    ''')
    with db:
        db.execute('BEGIN IMMEDIATE')
        for row in db.execute('''SELECT seq,data FROM campaign_signups s WHERE NOT EXISTS
                (SELECT 1 FROM campaign_signup_contacts l WHERE l.signup_seq=s.seq) ORDER BY seq''').fetchall():
            contact_id, _, _, _ = merge_contact(db, json.loads(row['data']))
            link_signup(db, row['seq'], contact_id)


def phone_key(number):
    if number:
        try:
            return phone(number)
        except Invalid:
            pass
    return ''


def merge_contact(db, record):
    """Find by email first. A shared phone cannot unite different email addresses."""
    incoming = {key: record.get(key, '') for key in PROFILE_FIELDS}
    email, number = incoming['email'], phone_key(incoming['phone'])
    match = db.execute("SELECT * FROM campaign_contacts WHERE email=? AND email<>''", (email,)).fetchone()
    if not match and number:
        candidates = db.execute('''SELECT c.* FROM campaign_contact_phones p
            JOIN campaign_contacts c ON c.id=p.contact_id WHERE p.phone=? AND (?='' OR c.email='')
            ORDER BY c.email<>'' LIMIT 2''', (number, email)).fetchall()
        if len(candidates) == 1 or (candidates and not candidates[0]['email'] and candidates[1]['email']):
            match = candidates[0]
    if match:
        merged = {key: match[key] or incoming[key] for key in PROFILE_FIELDS}
        conflicts = [key for key in PROFILE_FIELDS if match[key] and incoming[key] and match[key] != incoming[key]]
        contact_id = match['id']
        if any(merged[key] != match[key] for key in PROFILE_FIELDS):
            db.execute('UPDATE campaign_contacts SET name=?,email=?,phone=?,organization=?,locale=? WHERE id=?',
                       (*merged.values(), contact_id))
    else:
        merged, conflicts = incoming, []
        contact_id = db.execute('INSERT INTO campaign_contacts(name,email,phone,organization,locale) VALUES(?,?,?,?,?)',
                                tuple(merged.values())).lastrowid
    if number:
        db.execute('INSERT OR IGNORE INTO campaign_contact_phones VALUES(?,?)', (number, contact_id))
    return contact_id, merged, match is None, conflicts


def link_signup(db, seq, contact_id):
    db.execute('INSERT INTO campaign_signup_contacts VALUES(?,?)', (seq, contact_id))


CSV_FIELDS = ('name', 'email', 'phone', 'phone_verified', 'organization', 'sites', 'locale',
              'email_opt_in', 'email_consent_at', 'email_consent_site', 'email_consent_version',
              'phone_opt_in', 'phone_consent_at', 'phone_consent_site', 'phone_consent_version',
              'legacy_opt_in', 'legacy_opt_in_dates', 'legacy_opt_in_sources',
              'consent_version', 'consent_at', 'first_seen', 'last_seen', 'source', 'legacy_quality',
              'legacy_bot_rows_discarded')


def csv_cell(value):
    if isinstance(value, bool):
        return str(value).lower()
    if value and (value[0] in '\t\r\n' or re.match(r'^[\s\ufeff]*[=+@＝＋－＠-]', value)):
        return "'" + value
    return value


def evidence_profile(snapshots):
    profile = dict.fromkeys(PROFILE_FIELDS, '')
    # Keep modern evidence ahead of legacy evidence. Use the incoming snapshot
    # so an excluded legacy row cannot supply fields to a different CSV row.
    for data in sorted(snapshots, key=lambda data: 'legacy' in data):
        incoming = data.get('legacy', {}).get('profile', data)
        for key in PROFILE_FIELDS:
            profile[key] = profile[key] or incoming.get(key, '')
    return profile


def discarded_bot_addresses(db):
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='campaign_legacy_bot_addresses'").fetchone():
        return {}
    return dict(db.execute('SELECT email,count(*) FROM campaign_legacy_bot_addresses GROUP BY email'))


def write_contacts(db, output, stamp, *, site=None, phone_only=False, include_suspect=False):
    """Export canonical profiles and consent from the immutable signup evidence."""
    output.write('\ufeff')
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    writer.writerow(CSV_FIELDS)
    discarded = discarded_bot_addresses(db)
    rows = db.execute("""SELECT * FROM campaign_contact_evidence
        WHERE decision<>'reject' AND (decision='approve' OR quality='ok' OR (? AND quality='suspect'))
        ORDER BY contact_id,created_at,seq""", (include_suspect,))
    count = 0
    for _, snapshots in groupby(rows, key=lambda row: row['contact_id']):
        snapshots = [(row, json.loads(row['data'])) for row in snapshots]
        sites = {row['site'] for row, _ in snapshots}
        if site is not None and site not in sites:
            continue
        profile = evidence_profile(data for _, data in snapshots)
        if phone_only and (profile['email'] or not profile['phone']):
            continue
        export = dict(profile, phone_verified=False, email_opt_in=False, phone_opt_in=False,
                      first_seen=stamp(snapshots[0][0]['created_at']), last_seen=stamp(snapshots[-1][0]['created_at']))
        sources, legacy_dates, legacy_sources = set(), set(), set()
        for row, data in snapshots:
            timestamp = stamp(row['created_at'])
            legacy = data.get('legacy')
            if legacy:
                sources.add('legacy:' + legacy['kind'])
                if legacy['optIn']:
                    legacy_sources.add(row['site'] + '/' + legacy['kind'] + '/' + legacy['optInSource'])
                    if legacy['optInAt']:
                        legacy_dates.add(legacy['optInAt'])
                continue
            sources.add('signup')
            version = data['consentVersion']
            export.update(consent_version=version, consent_at=timestamp)
            for channel in ('email', 'phone'):
                if profile[channel] and data[channel] == profile[channel]:
                    export.update({f'{channel}_opt_in': data[f'{channel}OptIn'],
                                   f'{channel}_consent_at': timestamp, f'{channel}_consent_site': row['site'],
                                   f'{channel}_consent_version': version})
        quality = ('suspect' if any(row['quality'] != 'ok' for row, _ in snapshots)
                   else 'ok' if any('legacy' in data for _, data in snapshots) else '')
        export.update(sites=', '.join(sorted(sites)), source=', '.join(sorted(sources)), legacy_quality=quality,
                      legacy_opt_in=bool(legacy_sources),
                      legacy_bot_rows_discarded=str(discarded.get(profile['email'], 0)),
                      legacy_opt_in_dates=', '.join(sorted(legacy_dates)), legacy_opt_in_sources=', '.join(sorted(legacy_sources)))
        writer.writerow(csv_cell(export.get(key, '')) for key in CSV_FIELDS)
        count += 1
    return count
