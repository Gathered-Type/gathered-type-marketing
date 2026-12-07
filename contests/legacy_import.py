"""Staff-only campaign import, contact export and optional Ghost reconciliation."""
from __future__ import annotations

from collections import Counter, defaultdict
from contextlib import ExitStack, closing, contextmanager
import csv
from dataclasses import dataclass
from datetime import datetime, timezone
from email import policy
from email.parser import HeaderParser
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
from tempfile import mkstemp
import time

from campaign_contacts import (contact_tables, csv_cell, evidence_profile, link_signup, merge_contact,
                               phone_key, write_contacts)
from campaigns import bind_reporting_zone, counted, day, language_label, reporting_zone, stamp
from installation import INSTALLATION, LEGACY_IMPORT
from validation import Invalid, campaign_email, campaign_text
from legacy_quality import (BOT_ADDRESS, BOT_BURST, BOT_SUBMISSION, automated_address, bot_signals,
                            classify, domain_statuses, volume_signals)

KINDS = ('ebook-request', 'coloring-pages-request', 'order', 'devotional-signup', 'contact-message')
TABLE_MAP = {name: tuple(mapping) for name, mapping in LEGACY_IMPORT.get('tables', {}).items()}
GMAIL_PROJECTS = LEGACY_IMPORT.get('gmailProjects', {})
CONTACT_SUBJECT = re.compile(r'^(?:new contact from |contact from |website [^:\r\n]{1,40} form\s*:)', re.I)
MAIL_SUBJECT = re.compile(r'^\w+ mail$', re.I)
BODY_LABEL = re.compile(r'^\s*(first name|last name|surname|name|email|phone|mobile)\s*:\s*(.*)$', re.I)
BODY_MESSAGE = re.compile(r'^\s*message(?: [\w-]{1,24})?\s*:\s*(.*)$', re.I)
MESSAGE_ID = re.compile(r'<[^<>\s@]+@[^<>\s@]+>')
DYNAMO_TYPES = {'S', 'N', 'BOOL', 'NULL', 'M', 'L', 'SS', 'NS', 'B', 'BS'}
PROFILE_LIMIT = 191
GHOST_INTERVAL = 1.0


class LegacyImportError(ValueError):
    """A record or command error with a fixed, contact-data-free explanation."""


class GmailImportError(LegacyImportError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass
class LegacyRecord:
    request_id: str
    content_hash: str
    raw: str
    profile: dict
    name_fields: tuple[str, str, str]
    metadata: dict
    timestamp: float | None
    message: str
    invalid_email: bool
    free_text: str
    source_type: str
    source_reasons: tuple


@dataclass
class ImportRow:
    file: int
    line: int
    raw_line: bytes
    source: str
    site: str | None
    kind: str | None
    record: LegacyRecord | None
    reasons: dict
    explanation: str = ''
    suggestion: str | None = None

    @property
    def quality(self):
        return 'invalid' if 'invalid' in self.reasons.values() else 'suspect' if self.reasons else 'ok'

    @property
    def review_id(self):
        if self.record:
            return self.record.request_id
        return 'legacy-reject-' + hashlib.sha256(self.raw_line.rstrip(b'\r\n')).hexdigest()


def json_value(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(json_value(value).encode()).hexdigest()


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise LegacyImportError('duplicate JSON key')
    return result


def invalid_constant(_):
    raise LegacyImportError('non-finite JSON number')


def is_attribute(value):
    return isinstance(value, dict) and len(value) == 1 and next(iter(value)) in DYNAMO_TYPES


def attribute(value):
    if not is_attribute(value):
        raise LegacyImportError('invalid DynamoDB attribute')
    kind, data = next(iter(value.items()))
    if kind == 'NULL' and data is True:
        return None
    if (kind in ('S', 'B') and isinstance(data, str)) or (kind == 'BOOL' and type(data) is bool):
        return data
    if kind == 'N' and isinstance(data, str):
        number = json.loads(data, parse_constant=invalid_constant)
        if type(number) in (int, float):
            return number
    if kind == 'M' and isinstance(data, dict):
        return {key: attribute(value) for key, value in data.items()}
    if kind == 'L' and isinstance(data, list):
        return [attribute(item) for item in data]
    if kind in ('SS', 'NS', 'BS') and isinstance(data, list):
        return [attribute({kind[0]: item}) for item in data]
    raise LegacyImportError('invalid DynamoDB attribute')


def decoded_record(raw, *, envelope=False):
    if not isinstance(raw, dict):
        raise LegacyImportError('expected a JSON object')
    item = raw.get('item') if envelope else raw.get('Item', raw)
    if not isinstance(item, dict):
        raise LegacyImportError('expected an Item object')
    if item and all(is_attribute(value) for value in item.values()):
        return {key: attribute(value) for key, value in item.items()}
    return item


def key_name(key):
    return re.sub(r'[^a-z0-9]', '', key.lower())


def pick(fields, *keys):
    return next((fields[key] for key in keys if fields.get(key) not in (None, '')), None)


def clean(value, maximum=PROFILE_LIMIT, *, multiline=False):
    if value is None:
        return ''
    return campaign_text(value, maximum, multiline=multiline)


def timestamp(value):
    if value is None:
        return None
    try:
        if type(value) in (int, float) or (isinstance(value, str) and re.fullmatch(r'-?[0-9]+(?:\.[0-9]+)?', value.strip())):
            seconds = float(value)
            if abs(seconds) >= 100_000_000_000:
                seconds /= 1000
            parsed = datetime.fromtimestamp(seconds, timezone.utc)
        elif isinstance(value, str):
            parsed = datetime.fromisoformat(value.strip().replace('Z', '+00:00'))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=reporting_zone())
        else:
            raise ValueError
        seconds = parsed.timestamp()
        day(seconds)
        stamp(seconds)
        return seconds
    except (ValueError, OverflowError, OSError):
        raise LegacyImportError('invalid original timestamp') from None


def affirmative(value):
    return value is True or (type(value) in (str, int) and str(value).strip().lower() in ('true', 'yes', '1', 'on'))


def mailbox(value):
    if not isinstance(value, str) or '\n' in value or '\r' in value or not value.strip():
        return '', ''
    parsed = HeaderParser(policy=policy.default).parsestr('Reply-To: ' + value)['Reply-To']
    if parsed.defects or len(parsed.addresses) != 1 or any(g.display_name for g in parsed.groups):
        return '', ''
    address, = parsed.addresses
    return address.display_name, address.addr_spec


def gmail_fields(raw, site):
    headers = raw.get('headers')
    bodies = raw.get('bodies')
    if not isinstance(headers, dict) or not isinstance(bodies, list):
        raise GmailImportError('gmail_envelope', 'invalid Gmail envelope')
    headers = {key.lower(): value for key, value in headers.items()}
    subject = clean(headers.get('subject'), 2000)
    message_id = clean(headers.get('message-id'), 1024)
    if not MESSAGE_ID.fullmatch(message_id):
        raise GmailImportError('gmail_message_id', 'missing or invalid Gmail message ID')
    if (re.match(r'^\s*(re|fwd?|aw|sv)\s*:|^(?:delivery status notification|undeliver(?:able|ed)|automatic reply)',
                 subject, re.I) or headers.get('in-reply-to') or
            headers.get('references') or str(headers.get('auto-submitted', 'no')).lower() != 'no' or
            automated_address(mailbox(headers.get('from'))[1])):
        raise GmailImportError('gmail_automated_or_reply', 'staff reply or automated Gmail sender')
    contact_subject = CONTACT_SUBJECT.match(subject)
    inline_subject = site in LEGACY_IMPORT.get('inlineSubjectSites', ()) and MAIL_SUBJECT.fullmatch(subject)
    if not (contact_subject or inline_subject):
        if re.match(r'^new .{0,60}order(?: of |$)', subject, re.I):
            raise GmailImportError('gmail_order_notification', 'Gmail order notification')
        if re.search(r'\bdownload\b', subject, re.I):
            raise GmailImportError('gmail_download_notification', 'Gmail download notification')
        raise GmailImportError('gmail_not_contact_form', 'Gmail subject is not a visitor contact form')
    texts = [b['text'] for b in bodies if isinstance(b, dict) and b.get('mimeType') == 'text/plain'
             and isinstance(b.get('text'), str) and b['text'].strip()]
    if len(texts) != 1:
        raise GmailImportError('gmail_contact_body', 'Gmail contact form needs one plain-text body')

    # Some SES templates put literal BR tags inside text/plain.
    lines = re.sub(r'<br\s*/?>', '\n', texts[0], flags=re.I).strip().splitlines()
    first = lines[0].strip()
    fields = {}
    if first.lower().startswith('message from '):
        fields['name'] = first[len('message from '):].strip()
        lines = lines[1:]
    elif first.lower().startswith('new message from ') and contact_subject:
        lines = lines[1:]
    elif not (contact_subject and re.match(r'^name\s*:', first, re.I)):
        raise GmailImportError('gmail_contact_body', 'unrecognized Gmail contact body layout')
    for index, line in enumerate(lines):
        if not line.strip() or re.fullmatch(r'[=-]{3,}', line.strip()):
            continue
        if match := BODY_MESSAGE.fullmatch(line):
            fields['message'] = '\n'.join([match[1], *lines[index + 1:]]).strip()
            break
        match = BODY_LABEL.fullmatch(line)
        if not match or match[1].lower() in fields:
            raise GmailImportError('gmail_contact_body', 'unrecognized Gmail contact body layout')
        fields[match[1].lower()] = match[2].strip()
    if not fields.get('message'):
        raise GmailImportError('gmail_empty_message', 'Gmail contact form has no message text')
    display, reply = mailbox(headers.get('reply-to'))
    body_email = fields.get('email', '')
    own_addresses = {mailbox(headers.get(key))[1].lower() for key in ('from', 'to')}
    if (reply and reply.lower() in own_addresses) or (body_email and body_email.lower() in own_addresses):
        raise GmailImportError('gmail_self_address', 'Gmail contact form identifies its own sender or recipient')
    source_reasons = []
    if reply and body_email and reply.lower() != body_email.lower():
        source_reasons.append('gmail_sender_mismatch')
    if headers.get('reply-to'):
        try:
            campaign_email(reply, required=True)
        except Invalid:
            if body_email:
                reply = ''
                source_reasons.append('gmail_reply_to_format')
    if not raw.get('receivedAt'):
        raise GmailImportError('gmail_received_at', 'Gmail contact form needs receivedAt')
    return dict(id=message_id, createdAt=raw['receivedAt'], email=reply or body_email,
                firstname=fields.get('first name', ''), lastname=fields.get('surname', fields.get('last name', '')),
                name=fields.get('name', '') or (display if not fields.get('first name') else ''),
                phone=fields.get('phone', fields.get('mobile', '')), message=fields['message']), tuple(source_reasons)


def profile_text(value):
    if isinstance(value, str):
        value = re.sub(r'[\r\n\t]+', ' ', value.strip())
    return clean(value)


def parse_record(raw, site, kind, source_type, source, *, column_map=None):
    source_reasons = ()
    if source_type == 'gmail':
        item, source_reasons = gmail_fields(raw, site)
    elif source_type == 'csv':
        item = {column_map.get(key, key): value for key, value in raw.items()}
    else:
        item = decoded_record(raw, envelope=source_type == 'table')
    fields = {}
    for key, value in item.items():
        name = key_name(key)
        if source_type == 'csv' and not name:
            continue
        if name in fields and fields[name] != value:
            raise LegacyImportError('ambiguous field spelling')
        fields[name] = value
    content_hash = digest(item)
    # Mail copies may differ in receipt time and envelope metadata.
    if source_type == 'gmail':
        content_hash = digest({key: value for key, value in item.items() if key != 'createdAt'})
    legacy_id = pick(fields, 'id', 'recordid', 'legacyid', 'messageid')
    if type(legacy_id) in (int, float):
        legacy_id = str(legacy_id)
    legacy_id = clean(legacy_id, 1024)
    organization_value = pick(fields, 'churchorg', 'churchorganization', 'churchorganisation', 'organization',
                              'organisation', 'church', 'organizationname', 'organisationname')
    organization = profile_text(organization_value)
    if kind == 'coloring-pages-request' and not legacy_id and organization_value and fields.get('date') is not None:
        # Preserve the original whitespace in legacy composite keys.
        legacy_id = json_value([organization_value, fields['date']])
    identity = [site, kind, 'id' if legacy_id else 'hash', legacy_id or content_hash]
    if source_type == 'gmail':
        identity = ['gmail-message-id', legacy_id.casefold()]
    elif source_type == 'table' and not (legacy_id and kind != 'coloring-pages-request'):
        identity.insert(0, source)
    request_id = 'legacy-' + digest(identity)
    original = timestamp(pick(fields, 'createdat', 'date', 'timestamp', 'sentat', 'receivedat', 'submittedat', 'created'))
    if kind == 'ebook-request' and original is None:
        raise LegacyImportError('ebook request needs an original timestamp')

    name_value = pick(fields, 'fullname', 'name', 'sendername')
    name_fields = (name_value,) if name_value else (fields.get('firstname'), fields.get('lastname'))
    name = ' '.join(part for value in name_fields if (part := profile_text(value)))
    if any(isinstance(value, str) and re.search(r'[\r\n\t]', value.strip())
           for value in (*name_fields, organization_value)):
        source_reasons += ('profile_control_whitespace',)
    number = pick(fields, 'phone', 'mobile', 'phonenumber', 'mobilenumber', 'telephone', 'tel')
    if type(number) is int:
        number = str(number)
    if number is not None and not isinstance(number, str):
        raise LegacyImportError('expected a phone string')
    number = number if number and number.strip() else ''
    number.encode('utf-8')  # Reject lone surrogates before attempting a SQLite write.
    number = phone_key(number) or number
    invalid_email = False
    try:
        email_value = pick(fields, 'email', 'youremail', 'emailaddress', 'replyto', 'senderemail')
        email = campaign_email(email_value.strip() if isinstance(email_value, str) else email_value or '')
    except Invalid:
        email, invalid_email = '', True
    locale = clean(pick(fields, 'locale', 'messagelanguage', 'language', 'lang'), 64).lower().replace('_', '-')
    locale = {'khmer': 'km', 'kh': 'km', 'english': 'en'}.get(locale, locale)
    profile = dict(name=name, email=email, phone=number, organization=organization, locale=locale)
    message = ''
    if kind == 'contact-message':
        message = clean(pick(fields, 'message', 'body', 'text', 'messagetext'), 100_000, multiline=True)
        if not message:
            raise LegacyImportError('contact message needs text')
    free_text = message or '\n'.join(value for key in ('message', 'intendeduse', 'notes', 'comments')
                                        if isinstance(value := fields.get(key), str))
    only_signup = fields.get('onlysignup')
    if kind == 'order' and affirmative(only_signup):
        raise LegacyImportError('devotional signup supplied as an order')
    opt_in_source = None
    if kind == 'devotional-signup':
        if not email or (only_signup is not None and not affirmative(only_signup)):
            raise LegacyImportError('devotional signup needs an email and affirmative evidence')
        opt_in_source = 'devotional-signup'
    if kind == 'order' and email:
        for flag in ('emailupdates', 'emailupdatesoptin', 'emailoptin', 'ordersubscribe'):
            if affirmative(fields.get(flag)):
                opt_in_source = flag
                break
    opt_in_at = None
    if opt_in_source:
        opt_in_at = timestamp(pick(fields, 'emailoptinat', 'emailupdatesat', 'optinat', 'subscribedat'))
        if opt_in_at is None:
            opt_in_at = original
    metadata = dict(site=site, kind=kind, recordId=legacy_id or None,
                    originalTimestamp=stamp(original) if original is not None else None,
                    optIn=bool(opt_in_source), optInSource=opt_in_source,
                    optInAt=stamp(opt_in_at) if opt_in_at is not None else None)
    if kind == 'order':
        metadata['order'] = {key: fields[field] for key, field in (
            ('quantity', 'quantity'), ('sponsorship', 'sponsorship'), ('sponsorshipAmount', 'sponsorshipamount'),
            ('message', 'message'), ('intendedUse', 'intendeduse')) if field in fields}
    quality_names = tuple(value.strip() if isinstance(value, str) else ''
                          for value in (name_value, fields.get('firstname'), fields.get('lastname')))
    return LegacyRecord(request_id, content_hash, json_value(raw), profile, quality_names, metadata, original,
                        message, invalid_email, free_text, source_type, source_reasons)


@contextmanager
def database(path, mode='ro'):
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=' + mode, uri=True, timeout=15)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        yield db


@contextmanager
def private_output(path, *, replace=False):
    """Publish only a complete file, with owner-only permissions."""
    path = private_path(path)
    if not replace and os.path.lexists(path):
        raise LegacyImportError('choose a new backup or export file path')
    fd, temporary = mkstemp(prefix=f'.{INSTALLATION["namespace"]}-', dir=path.parent)
    os.close(fd)
    temporary = Path(temporary)
    try:
        yield temporary
        if replace:
            temporary.replace(path)
        else:
            os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def backup_database(db, path):
    with private_output(path) as temporary:
        with closing(sqlite3.connect(temporary)) as backup:
            db.backup(backup)
            if backup.execute('PRAGMA journal_mode=DELETE').fetchone()[0] != 'delete':
                raise LegacyImportError('SQLite backup could not be stored as a standalone file')
            if backup.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise LegacyImportError('SQLite backup failed its integrity check')


def ebook_book(campaign):
    books = {(asset['bookId'], asset['title']) for asset in campaign['assets'].values() if counted(asset)}
    if len(books) != 1:
        raise LegacyImportError('select a source campaign with exactly one companion-owned ebook edition')
    return books.pop()


def legacy_labels(record, campaign):
    labels = [campaign['label'], 'legacy-import']
    if label := language_label(record.profile['locale']):
        labels.append(label)
    if record.metadata['optIn']:
        labels.append('legacy-opt-in')
    return labels


def link_message_contact(db, record, contact_id, message_seq, campaign, created):
    # The contact profile has independent retention from the original mail body.
    evidence = dict(**record.profile, labels=legacy_labels(record, campaign),
                    legacy={'kind': 'contact-message', 'optIn': False, 'profile': record.profile})
    db.execute('INSERT INTO campaign_legacy_message_contacts VALUES(?,?,?,?,?,?)',
               (record.request_id, contact_id, message_seq, campaign['site'], json_value(evidence), created))


def persist_record(db, record, campaign, now):
    site, kind = campaign['site'], record.metadata['kind']
    created = now if record.timestamp is None else record.timestamp
    contact_id, profile, new, conflicts = merge_contact(db, record.profile)
    labels = legacy_labels(record, campaign)
    metadata = record.metadata | {'conflicts': conflicts, 'profile': record.profile}
    signup_seq = message_seq = None
    if kind == 'contact-message':
        data = dict(**record.profile, message=record.message, phoneVerified=False, legacy=metadata, labels=labels)
        message_seq = db.execute('''INSERT INTO campaign_messages(site,request_id,fingerprint,data,created_at)
            VALUES(?,?,?,?,?)''', (site, record.request_id, record.content_hash, json_value(data), created)).lastrowid
    else:
        data = dict(**profile, phoneVerified=False, emailOptIn=False, phoneOptIn=False, consentVersion='',
                    downloadLead=False, labels=labels, legacy=metadata)
        signup_seq = db.execute('''INSERT INTO campaign_signups(site,request_id,fingerprint,data,created_at,email_delivery)
            VALUES(?,?,?,?,?,'not_requested')''',
                                (site, record.request_id, record.content_hash, json_value(data), created)).lastrowid
        link_signup(db, signup_seq, contact_id)
    db.execute('''INSERT INTO campaign_legacy_records(request_id,content_hash,raw,signup_seq,message_seq)
        VALUES(?,?,?,?,?)''', (record.request_id, record.content_hash, record.raw, signup_seq, message_seq))
    if message_seq:
        link_message_contact(db, record, contact_id, message_seq, campaign, created)
    return 'new_contacts' if new else 'merged', conflicts


def parse_row(raw_line, file, line, campaign, kind, registry):
    source, site, source_type = 'flat', campaign['site'] if campaign else None, 'flat'
    reason = 'source_format'
    try:
        raw = json.loads(raw_line.decode('utf-8-sig'), object_pairs_hook=unique_keys, parse_constant=invalid_constant)
        if isinstance(raw, dict) and ('table' in raw or 'item' in raw):
            source_type, source = 'table', 'unknown-table'
            table = raw.get('table')
            reason = 'unknown_table'
            if not isinstance(table, str) or table not in TABLE_MAP:
                raise LegacyImportError('unknown DynamoDB table')
            source = table
            mapped_site, mapped_kind = TABLE_MAP[table]
        elif isinstance(raw, dict) and ('project' in raw or 'headers' in raw or 'bodies' in raw):
            source_type, source = 'gmail', 'gmail'
            project = raw.get('project')
            reason = 'unknown_gmail_project'
            if not isinstance(project, str) or project not in GMAIL_PROJECTS:
                raise LegacyImportError('unknown Gmail project')
            mapped_site, mapped_kind = GMAIL_PROJECTS[project], 'contact-message'
        else:
            mapped_site, mapped_kind = site, kind
        reason = 'source_route'
        if mapped_site is None:
            raise LegacyImportError('flat input requires --site and --kind')
        if campaign and (mapped_site, mapped_kind) != (site, kind):
            raise LegacyImportError('source does not match --site and --kind')
        if registry is not None and mapped_site not in registry:
            raise LegacyImportError('source is absent from the campaign registry')
        site, kind = mapped_site, mapped_kind
        reason = 'gmail_non_visitor' if source_type == 'gmail' else 'field_format'
        record = parse_record(raw, site, kind, source_type, source)
        return ImportRow(file, line, raw_line, source, site, kind, record, {})
    except (LegacyImportError, Invalid, ValueError, RecursionError) as error:
        if isinstance(error, GmailImportError):
            reason = error.code
        explanation = str(error) if isinstance(error, LegacyImportError) else 'invalid JSON or field value'
        return ImportRow(file, line, raw_line, source, site, kind, None, {reason: 'invalid'}, explanation)


def read_csv_rows(path, file, campaign, kind, column_map):
    site = campaign['site']
    try:
        with path.open(encoding='utf-8-sig', newline='') as stream:
            reader = csv.reader(stream, strict=True)
            header = [value.strip() for value in next(reader, [])]
            mapped = [key_name(column_map.get(key, key)) for key in header]
            named = [key for key in mapped if key]
            if (not header or not all(header) or len(header) != len(set(header)) or len(named) != len(set(named))
                    or column_map.keys() - set(header)):
                raise LegacyImportError('CSV needs distinct column headers matching --column-map')
            while True:
                line = reader.line_num + 1
                cells = next(reader, None)
                if cells is None:
                    break
                if not cells:
                    continue
                raw = dict(zip(header, cells)) if len(cells) == len(header) else {'header': header, 'cells': cells}
                raw_line = json_value(raw).encode()
                try:
                    if len(cells) != len(header):
                        raise LegacyImportError('CSV row has the wrong number of columns')
                    record = parse_record(raw, site, kind, 'csv', 'csv', column_map=column_map)
                except (LegacyImportError, Invalid, ValueError) as error:
                    explanation = str(error) if isinstance(error, LegacyImportError) else 'invalid CSV field value'
                    yield ImportRow(file, line, raw_line, 'csv', site, kind, None, {'field_format': 'invalid'}, explanation)
                else:
                    yield ImportRow(file, line, raw_line, 'csv', site, kind, record, {})
    except (UnicodeError, csv.Error):
        raise LegacyImportError('CSV must be valid UTF-8 with well-formed quoting') from None


def message_key(record):
    # Do not infer that two different messages from the same visitor are duplicates.
    if not (record.message and record.profile['email'] and record.timestamp is not None):
        return None
    text = ' '.join(record.message.casefold().split())
    return digest([record.profile['email'], text])


def duplicate_message(db, row, key, decision):
    if not key:
        return None
    other = 'table' if row.record.source_type == 'gmail' else 'gmail'
    date = row.record.timestamp
    return db.execute('''SELECT id FROM campaign_legacy_quality q
        JOIN campaign_legacy_records r ON r.request_id=q.id
        WHERE q.site=? AND q.message_key=? AND q.original_at BETWEEN ? AND ?
        AND (q.source_type=? OR (?='gmail' AND q.source_type='flat'))
        AND q.duplicate_of IS NULL AND q.decision<>'reject' AND (q.status<>'invalid' OR q.decision='approve')
        AND (? OR q.status='ok' OR q.decision='approve')
        ORDER BY abs(q.original_at-?),q.id LIMIT 1''',
                      (row.site, key, date - 86400, date + 86400, other, row.record.source_type,
                       row.quality != 'ok' and decision != 'approve', date)).fetchone()


def update_ledger(db, row, book, before, after):
    if not book or before == after:
        return
    values = (day(row.record.timestamp).isoformat(), *book)
    if after:
        db.execute('''INSERT INTO legacy_ebook_requests VALUES(?,?,?,1)
            ON CONFLICT(day,book_id) DO UPDATE SET count=count+1''', values)
    else:
        db.execute('UPDATE legacy_ebook_requests SET count=count-1 WHERE day=? AND book_id=?', (values[0], values[1]))
        db.execute('DELETE FROM legacy_ebook_requests WHERE day=? AND book_id=? AND count=0', (values[0], values[1]))


def withdraw_bot_record(db, seen):
    """Reverse an approval while retaining the source in the private quality archive."""
    identifier = seen['request_id']
    contact = db.execute('SELECT contact_id FROM campaign_contact_evidence WHERE request_id=?',
                         (identifier,)).fetchone()
    if seen['signup_seq']:
        db.execute('DELETE FROM campaign_signup_contacts WHERE signup_seq=?', (seen['signup_seq'],))
    else:
        db.execute('DELETE FROM campaign_legacy_message_contacts WHERE request_id=?', (identifier,))
    # Keep the tombstone of a message already purged by retention.
    if seen['raw'] is not None:
        db.execute('UPDATE campaign_legacy_quality SET duplicate_of=NULL WHERE duplicate_of=?', (identifier,))
        db.execute('DELETE FROM campaign_legacy_records WHERE request_id=?', (identifier,))
        if seen['signup_seq']:
            db.execute('DELETE FROM campaign_signups WHERE seq=?', (seen['signup_seq'],))
        elif seen['message_seq']:
            db.execute('DELETE FROM campaign_messages WHERE seq=?', (seen['message_seq'],))
    if contact:
        contact_id = contact['contact_id']
        snapshots = [json.loads(row['data']) for row in db.execute(
            'SELECT data FROM campaign_contact_evidence WHERE contact_id=? ORDER BY created_at,seq', (contact_id,))]
        db.execute('DELETE FROM campaign_contact_phones WHERE contact_id=?', (contact_id,))
        if snapshots:
            profile = evidence_profile(snapshots)
            db.execute('UPDATE campaign_contacts SET name=?,email=?,phone=?,organization=?,locale=? WHERE id=?',
                       (*profile.values(), contact_id))
            numbers = {phone_key(data.get('legacy', {}).get('profile', data).get('phone')) for data in snapshots}
            db.executemany('INSERT INTO campaign_contact_phones VALUES(?,?)',
                           [(number, contact_id) for number in numbers if number])
        else:
            db.execute('DELETE FROM campaign_contacts WHERE id=?', (contact_id,))


def approvable(row):
    # An operator can correct a bot classification, but needs corrected source data
    # when any other hard validation rule also failed.
    return all(reason == BOT_SUBMISSION or level != 'invalid' for reason, level in row.reasons.items())


def store_row(db, row, campaigns, books, reviews, ledger_quality, check_domains, now):
    record = row.record
    identifier = row.review_id
    with db:
        db.execute('BEGIN IMMEDIATE')
        previous = db.execute('SELECT * FROM campaign_legacy_quality WHERE id=?', (identifier,)).fetchone()
        seen = db.execute('SELECT * FROM campaign_legacy_records WHERE request_id=?', (identifier,)).fetchone()
        if seen and record and record.source_type == 'gmail' and seen['content_hash'] != record.content_hash:
            return identifier, 'duplicates', [], previous['decision'] if previous else '', False
        if record and (seen or previous):
            original_hash = (seen or previous)['content_hash']
            if original_hash != record.content_hash and record.source_type != 'gmail':
                row.reasons['legacy_id'] = 'invalid'
                row.explanation = 'legacy ID already exists with different content'
                identifier = 'legacy-conflict-' + digest([identifier, record.content_hash])
                saved = db.execute('SELECT decision FROM campaign_legacy_quality WHERE id=?', (identifier,)).fetchone()
                previous, seen = None, None
                decision = reviews.get(identifier, saved['decision'] if saved else '')
            else:
                decision = reviews.get(identifier, previous['decision'] if previous else '')
        else:
            decision = reviews.get(identifier, '')
        if decision == 'reset':
            decision = ''
        if previous:
            for reason, level in json.loads(previous['reasons']).items():
                if (reason == 'domain_unresolvable' and not check_domains) or reason in (
                        'generated_burst', 'repeated_message', 'address_burst', 'domain_burst',
                        BOT_SUBMISSION, BOT_ADDRESS, BOT_BURST):
                    row.reasons.setdefault(reason, level)
        accepted = decision != 'reject' and (row.quality != 'invalid' or (decision == 'approve' and approvable(row)))
        key = message_key(record) if record and accepted else None
        duplicate_of = previous['duplicate_of'] if previous else None
        if accepted and not seen:
            if duplicate_of and (row.quality == 'ok' or decision == 'approve'):
                # Reconsider a clean copy that was previously deduplicated against suspect evidence.
                target = db.execute('''SELECT r.message_seq,q.status,q.decision FROM campaign_legacy_records r
                    JOIN campaign_legacy_quality q ON q.id=r.request_id WHERE r.request_id=?''',
                                    (duplicate_of,)).fetchone()
                if target and target['message_seq'] and (target['decision'] == 'reject' or
                        (target['status'] != 'ok' and target['decision'] != 'approve')):
                    duplicate_of = None
            if not duplicate_of and (match := duplicate_message(db, row, key, decision)):
                duplicate_of = match['id']
        book = books.get(row.site) if row.kind == 'ebook-request' and record and 'legacy_id' not in row.reasons else None
        counted_before = bool(previous['counted']) if previous else bool(seen and book)
        counted_after = bool(book and accepted and not duplicate_of and
                             (row.quality == 'ok' or decision == 'approve' or ledger_quality == 'suspect'))
        update_ledger(db, row, book, counted_before, counted_after)
        result, conflicts = 'rejected', []
        if not accepted and seen and BOT_SUBMISSION in row.reasons:
            withdraw_bot_record(db, seen)
            if seen['raw'] is not None:
                seen = None
        if accepted:
            if seen or duplicate_of:
                result = 'duplicates'
                if seen and seen['message_seq'] and not db.execute(
                        'SELECT 1 FROM campaign_legacy_message_contacts WHERE request_id=?', (identifier,)).fetchone():
                    contact_id, _, _, conflicts = merge_contact(db, record.profile)
                    (created,) = db.execute('SELECT created_at FROM campaign_messages WHERE seq=?',
                                            (seen['message_seq'],)).fetchone()
                    link_message_contact(db, record, contact_id, seen['message_seq'], campaigns[row.site], created)
            else:
                result, conflicts = persist_record(db, record, campaigns[row.site], now)
        duplicate = db.execute('SELECT message_seq FROM campaign_legacy_records WHERE request_id=?',
                               (duplicate_of,)).fetchone() if duplicate_of else None
        purged = duplicate and not duplicate['message_seq']
        raw = None if seen or purged or result in ('new_contacts', 'merged') else (
            record.raw if record else row.raw_line.decode('utf-8', 'backslashreplace').rstrip('\r\n'))
        db.execute('''INSERT INTO campaign_legacy_quality
            (id,content_hash,status,reasons,suggestion,decision,raw,source_type,site,kind,original_at,message_key,counted,duplicate_of)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET status=excluded.status,reasons=excluded.reasons,suggestion=excluded.suggestion,
            decision=excluded.decision,raw=excluded.raw,message_key=coalesce(excluded.message_key,message_key),
            counted=excluded.counted,duplicate_of=excluded.duplicate_of''',
                   (identifier, record.content_hash if record else None, row.quality, json_value(row.reasons),
                    row.suggestion, decision, raw, record.source_type if record else None, row.site, row.kind,
                    record.timestamp if record else None, key, counted_after, duplicate_of))
        if BOT_SUBMISSION in row.reasons and record and record.profile['email']:
            if accepted:
                db.execute('DELETE FROM campaign_legacy_bot_addresses WHERE id=?', (identifier,))
            else:
                db.execute('INSERT OR IGNORE INTO campaign_legacy_bot_addresses VALUES(?,?)',
                           (identifier, record.profile['email']))
    return identifier, result, conflicts, decision, counted_after


SUMMARY_FIELDS = ('read', 'mapped', 'imported', 'rejected', 'new_contacts', 'merged', 'duplicates', 'messages',
                  'message_duplicates', 'conflicts', 'email', 'phone_only', 'organization', 'legacy_opt_in',
                  'invalid_email', 'unnormalized_phone', 'ok', 'suspect', 'invalid', 'ledger_requests',
                  'ledger_excluded', 'ledger_duplicates')


class ImportSummary:
    def __init__(self):
        self.counts = Counter(dict.fromkeys(SUMMARY_FIELDS, 0))
        self.reasons = Counter()
        self.conflicts = Counter()
        self.ledger_reasons = Counter()
        self.ledger_ids = set()

    def add(self, row, identifier, result, conflicts, decision, counted):
        counts = self.counts
        counts['read'] += 1
        counts[row.quality] += 1
        self.reasons.update(row.reasons.keys())
        if row.kind == 'ebook-request':
            if identifier in self.ledger_ids:
                counts['ledger_duplicates'] += 1
            else:
                self.ledger_ids.add(identifier)
                counts['ledger_requests' if counted else 'ledger_excluded'] += 1
                if not counted:
                    reasons = [key for key, level in row.reasons.items() if level == row.quality]
                    self.ledger_reasons.update(['operator_rejected'] if decision == 'reject' else reasons)
        counts['conflicts'] += bool(conflicts or 'legacy_id' in row.reasons)
        self.conflicts.update(conflicts or (['legacy_id'] if 'legacy_id' in row.reasons else []))
        counts[result] += 1
        if result == 'rejected':
            return
        counts['mapped'] += 1
        imported = result in ('new_contacts', 'merged')
        counts['imported'] += imported
        counts['messages'] += imported and row.kind == 'contact-message'
        counts['message_duplicates'] += result == 'duplicates' and row.kind == 'contact-message'
        record = row.record
        email, number = record.profile['email'], record.profile['phone']
        counts['email'] += bool(email)
        counts['phone_only'] += bool(number and not email)
        counts['organization'] += bool(record.profile['organization'])
        counts['legacy_opt_in'] += record.metadata['optIn']
        counts['invalid_email'] += record.invalid_email
        counts['unnormalized_phone'] += bool(number and not phone_key(number))

    def json(self):
        return dict(self.counts, reasons=dict(self.reasons), conflict_fields=dict(self.conflicts),
                    ledger_exclusion_reasons=dict(self.ledger_reasons))


def load_reviews(path):
    if path is None:
        return {}
    with private_path(path).open(encoding='utf-8') as stream:
        try:
            decisions = {}
            for line in stream:
                review = json.loads(line, object_pairs_hook=unique_keys)
                if not isinstance(review, dict) or set(review) != {'id', 'decision'}:
                    raise ValueError
                identifier, decision = review['id'], review['decision']
                if not isinstance(identifier, str) or not re.fullmatch(r'legacy-(?:(?:reject|conflict)-)?[0-9a-f]{64}', identifier):
                    raise ValueError
                if identifier in decisions or decision not in ('approve', 'reject', 'reset'):
                    raise ValueError
                decisions[identifier] = decision
            return decisions
        except ValueError:
            raise LegacyImportError('invalid review file; supply unique IDs and approve, reject or reset decisions') from None


def validate_reviews(db, rows, reviews, check_domains):
    if not reviews:
        return
    originals = {}
    matched = set()
    for row in rows:
        identifier = row.review_id
        record = row.record
        previous = db.execute('SELECT content_hash,reasons FROM campaign_legacy_quality WHERE id=?',
                              (identifier,)).fetchone()
        if record and record.source_type != 'gmail':
            seen = db.execute('SELECT content_hash FROM campaign_legacy_records WHERE request_id=?',
                              (identifier,)).fetchone()
            existing = seen or previous
            original = originals.setdefault(identifier, existing['content_hash'] if existing else record.content_hash)
            if record.content_hash != original:
                identifier = 'legacy-conflict-' + digest([identifier, record.content_hash])
        if identifier in reviews:
            matched.add(identifier)
            old_dns_failure = previous and 'domain_unresolvable' in json.loads(previous['reasons'])
            if reviews[identifier] == 'approve' and (identifier != row.review_id or not approvable(row)
                                                      or (old_dns_failure and not check_domains)):
                raise LegacyImportError('invalid records cannot be approved; correct the source and review again')
    if matched != reviews.keys():
        raise LegacyImportError('review IDs must be present in these inputs')


def require_clean_legacy_import(db, rows):
    bot_ids = {row.review_id for row in rows if BOT_SUBMISSION in row.reasons}
    if not bot_ids:
        return
    for row in db.execute('''SELECT r.request_id, q.reasons FROM campaign_legacy_records r
                          LEFT JOIN campaign_legacy_quality q ON q.id=r.request_id'''):
        if row['request_id'] in bot_ids and BOT_SUBMISSION not in json.loads(row['reasons'] or '{}'):
            raise LegacyImportError('previous rules merged bot records; restore a pre-import database before replaying')


def import_rows(db, rows, rejects, review, campaigns, books, reviews, ledger_quality, check_domains, now):
    summary = ImportSummary()
    by_table = defaultdict(ImportSummary)
    by_file = [ImportSummary() for _ in rejects]
    review_rows = []
    bots_by_month = Counter()
    bot_addresses, other_addresses = set(), set()
    writer = csv.writer(review, quoting=csv.QUOTE_ALL)
    writer.writerow(('id', 'file', 'line', 'site', 'kind', 'table', 'period', 'original_at', 'quality',
                     'primary_reason', 'reasons', 'suggested_domain', 'decision', 'name', 'email',
                     'phone', 'organization', 'text'))
    for row in rows:
        identifier, result, conflicts, decision, counted = store_row(
            db, row, campaigns, books, reviews, ledger_quality, check_domains, now)
        record = row.record
        original = record.timestamp if record else None
        period = day(original).isoformat()[:7] if original is not None else 'undated'
        email = record.profile['email'] if record else ''
        if BOT_SUBMISSION in row.reasons and result == 'rejected':
            bots_by_month[period] += 1
            if email:
                bot_addresses.add(email)
        elif email:
            other_addresses.add(email)
        if result == 'rejected':
            rejects[row.file].write(json_value(dict(id=identifier, line=row.line, quality=row.quality,
                reasons=list(row.reasons), reason=row.explanation or ('rejected by operator' if decision == 'reject'
                                                                     else ', '.join(row.reasons)),
                raw=row.raw_line.decode('utf-8', 'backslashreplace').rstrip('\r\n'))) + '\n')
        if row.quality != 'ok' or decision:
            p = record.profile if record else {}
            primary = (BOT_SUBMISSION if BOT_SUBMISSION in row.reasons else
                       min((reason for reason, level in row.reasons.items() if level == row.quality),
                           default='operator_' + decision))
            values = (identifier, row.file + 1, row.line, row.site, row.kind, row.source, period,
                stamp(original) if original is not None else None, row.quality, primary, json_value(sorted(row.reasons)),
                row.suggestion, decision, p.get('name'), p.get('email'), p.get('phone'), p.get('organization'),
                record.free_text if record else '')
            review_rows.append(((primary, period, row.file, row.line), values))
        summary.add(row, identifier, result, conflicts, decision, counted)
        by_file[row.file].add(row, identifier, result, conflicts, decision, counted)
        if row.source not in ('gmail', 'flat', 'csv'):
            by_table[row.source].add(row, identifier, result, conflicts, decision, counted)
    for _, entry in sorted(review_rows, key=lambda entry: entry[0]):
        writer.writerow(csv_cell(str(value or '')) for value in entry)
    return dict(summary.json(), files=[file.json() for file in by_file],
                bot_submissions_by_month=dict(sorted(bots_by_month.items())),
                bot_only_addresses=len(bot_addresses - other_addresses),
                by_table={source: table.json() for source, table in sorted(by_table.items())})


def private_path(path):
    # In the image these modules live directly in /app, separate from /data.
    app = Path(__file__).resolve().parent
    checkout = app.parent if (app.parent / '.git').exists() else app
    path = Path(path).absolute()
    if path.resolve().is_relative_to(checkout):
        raise LegacyImportError('staff data files must be outside the checkout')
    return path


def run_import(path, input_file, campaign=None, kind=None, *, registry=None, apply=False, backup=None, now=None,
               check_domains=False, domain_cache=None, resolver=None, review=None, ledger_quality='ok', column_map=None):
    if (campaign is None) != (kind is None) or (kind is not None and (
            kind not in KINDS or (kind == 'devotional-signup' and campaign['site'] not in LEGACY_IMPORT.get('devotionalSites', ())))):
        raise LegacyImportError('invalid record kind for this source')
    if apply and backup is None:
        raise LegacyImportError('a new --backup path is required with --apply')
    files = input_file if isinstance(input_file, (list, tuple)) else [input_file]
    sources = [private_path(file).resolve(strict=True) for file in files]
    if any(not source.is_file() for source in sources) or len(set(sources)) != len(sources):
        raise LegacyImportError('inputs must be distinct regular files')
    campaigns = registry if registry is not None else {campaign['site']: campaign}
    if ledger_quality not in ('ok', 'suspect'):
        raise LegacyImportError('invalid ledger quality')
    csv_sources = {source for source in sources if source.suffix.lower() == '.csv'}
    if csv_sources and kind not in ('order', 'devotional-signup'):
        raise LegacyImportError('CSV needs --site and --kind order or devotional-signup')
    if column_map is not None and not csv_sources:
        raise LegacyImportError('--column-map requires a CSV input')
    review_path = sources[0].with_name(sources[0].name + '.review.csv')
    reject_paths = [source.with_name(source.name + '.rejects.jsonl') for source in sources]
    cache = private_path(domain_cache or sources[0].with_name(sources[0].name + '.domains.json')) if check_domains else None
    paths = [*sources, review_path, *reject_paths, path, *(p for p in (cache, backup, review, column_map) if p is not None)]
    if len({Path(p).resolve() for p in paths}) != len(paths):
        raise LegacyImportError('database, inputs and output paths must be distinct')
    columns = {}
    if column_map is not None:
        try:
            columns = json.loads(private_path(column_map).read_text(encoding='utf-8-sig'), object_pairs_hook=unique_keys)
        except ValueError:
            raise LegacyImportError('--column-map needs a JSON object of CSV headers to field names') from None
        if not isinstance(columns, dict) or any(not key or not isinstance(value, str) or not key_name(value)
                                                for key, value in columns.items()):
            raise LegacyImportError('--column-map needs a JSON object of CSV headers to field names')
    books = {}
    rows = []
    for file, source in enumerate(sources):
        if source in csv_sources:
            rows.extend(read_csv_rows(source, file, campaign, kind, columns))
        else:
            with source.open('rb') as stream:
                rows.extend(parse_row(raw, file, line, campaign, kind, registry) for line, raw in enumerate(stream, 1))
    for row in rows:
        if row.record and row.kind == 'ebook-request' and row.site not in books:
            books[row.site] = ebook_book(campaigns[row.site])
    if kind == 'ebook-request':
        ebook_book(campaign)
    reviews = load_reviews(review)
    domain_counts = dict(distinct=0, unresolvable=0, inconclusive=0)
    domains = {}
    records = [row.record for row in rows if row.record]
    domain_counts['distinct'] = len({r.profile['email'].partition('@')[2] for r in records if r.profile['email']})
    if check_domains:
        try:
            domains, cached = domain_statuses(records, cache, resolver)
        except ValueError as error:
            if str(error) == 'Domain checking requires dig':
                raise LegacyImportError(str(error)) from None
            raise LegacyImportError('could not read the domain cache') from None
        with private_output(cache, replace=True) as temporary:
            temporary.write_text(json_value(cached) + '\n', encoding='utf-8')
        for status in ('unresolvable', 'inconclusive'):
            domain_counts[status] = sum(value == status for value in domains.values())
    unique = {}
    for row in rows:
        if row.record:
            row.reasons, row.suggestion = classify(row.record, domains)
            row.reasons.update((reason, 'suspect') for reason in row.record.source_reasons)
            unique.setdefault(row.review_id, row)
    bot_bursts = bot_signals(unique.values())
    largest = volume_signals(unique.values())
    now = time.time() if now is None else now
    with ExitStack() as stack:
        db = stack.enter_context(database(path, 'rw' if apply else 'ro'))
        if apply:
            backup_database(db, backup)
        else:
            copy = stack.enter_context(closing(sqlite3.connect(':memory:')))
            db.backup(copy)
            copy.row_factory = sqlite3.Row
            copy.execute('PRAGMA foreign_keys=ON')
            db = copy
        contact_tables(db)
        try:
            with db:
                db.execute('BEGIN IMMEDIATE')
                bind_reporting_zone(db)
        except ValueError as error:
            raise LegacyImportError(str(error)) from error
        require_clean_legacy_import(db, rows)
        validate_reviews(db, rows, reviews, check_domains)
        outputs = []
        for rejects in reject_paths:
            temporary = stack.enter_context(private_output(rejects, replace=True))
            outputs.append(stack.enter_context(temporary.open('w', encoding='utf-8')))
        temporary = stack.enter_context(private_output(review_path, replace=True))
        review_stream = stack.enter_context(temporary.open('w', encoding='utf-8', newline=''))
        result = import_rows(db, rows, outputs, review_stream, campaigns, books, reviews, ledger_quality, check_domains, now)
    return dict(mode='apply' if apply else 'dry-run', site=campaign['site'] if campaign else None, kind=kind,
                domain_check=check_domains, domains=domain_counts, largest_suspect_cluster=largest,
                download_bot_bursts=bot_bursts, ledger_quality=ledger_quality, **result)


def run_export(path, output, *, site=None, phone_only=False, include_suspect=False):
    with database(path) as db, private_output(output) as temporary, temporary.open('w', encoding='utf-8', newline='') as csv:
        return write_contacts(db, csv, stamp, site=site, phone_only=phone_only, include_suspect=include_suspect)


@contextmanager
def ghost_lock(path):
    lock = Path(path).resolve().with_suffix('.legacy-ghost.lock')
    with lock.open('a') as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise LegacyImportError('another legacy Ghost sync is running') from None
        yield


def sync_ghost(path, ghost, backup, limit, *, pause=time.sleep, clock=time.time):
    """Checkpoint successful contacts and re-read Ghost before any retry."""
    if backup is None or limit < 1:
        raise LegacyImportError('Ghost sync requires a new --backup path and a positive limit')
    counts = Counter(dict.fromkeys(('synced', 'deferred', 'failed'), 0))
    with ghost_lock(path), database(path, 'rw') as db:
        backup_database(db, backup)
        pending = """SELECT e.contact_id,max(r.ghost_attempted_at) AS tried
            FROM campaign_contact_evidence e JOIN campaign_legacy_records r ON r.request_id=e.request_id
            WHERE r.ghost_synced=0 AND e.decision<>'reject' AND (e.quality='ok' OR e.decision='approve')
            AND EXISTS (SELECT 1 FROM campaign_contact_evidence p WHERE p.contact_id=e.contact_id
                AND p.decision<>'reject' AND (p.quality='ok' OR p.decision='approve')
                AND coalesce(json_extract(p.data,'$.legacy.profile.email'),json_extract(p.data,'$.email'))<>'')
            GROUP BY e.contact_id"""
        contacts = db.execute(pending + ' ORDER BY tried,e.contact_id LIMIT ?', (limit,)).fetchall()
        for index, row in enumerate(contacts):
            if index:
                pause(GHOST_INTERVAL)
            contact_id = row['contact_id']
            with db:
                db.execute('BEGIN IMMEDIATE')
                evidence = db.execute('''SELECT e.data,r.request_id FROM campaign_contact_evidence e
                    LEFT JOIN campaign_legacy_records r ON r.request_id=e.request_id
                    WHERE e.contact_id=? AND e.decision<>'reject' AND (e.quality='ok' OR e.decision='approve')
                    ORDER BY e.created_at,e.seq''', (contact_id,)).fetchall()
                snapshots = [(json.loads(source['data']), source['request_id']) for source in evidence]
                contact = evidence_profile(data for data, _ in snapshots)
                legacy = [(data, identifier) for data, identifier in snapshots if identifier]
                if not (contact['email'] and legacy):
                    continue
                confirming = db.execute('''SELECT 1 FROM campaign_signup_contacts l
                    JOIN campaign_member_outbox o ON o.signup_seq=l.signup_seq
                    JOIN campaign_signups s ON s.seq=l.signup_seq
                    WHERE l.contact_id=? AND json_extract(s.data,'$.email')=? AND
                    (o.create_after>? OR s.email_delivery='pending') LIMIT 1''',
                                        (contact_id, contact['email'], clock())).fetchone()
                db.executemany('UPDATE campaign_legacy_records SET ghost_attempted_at=? WHERE request_id=?',
                               [(clock(), identifier) for _, identifier in legacy])
            labels = dict.fromkeys(label for data, _ in legacy for label in data['labels'])
            for data, _ in legacy:
                if label := language_label(data['legacy'].get('profile', data).get('locale', '')):
                    labels[label] = None
            try:
                synced = ghost.remember_campaign(contact | {'labels': list(labels)}, allow_create=not confirming,
                                                 legacy=True)
            except Exception:
                counts['failed'] += 1
                continue
            if not synced:
                counts['deferred'] += 1
                continue
            with db:
                db.executemany('UPDATE campaign_legacy_records SET ghost_synced=1 WHERE request_id=?',
                               [(identifier,) for _, identifier in legacy])
            counts['synced'] += 1
        counts['pending'] = db.execute('SELECT count(*) FROM (' + pending + ')').fetchone()[0]
    return dict(counts)
