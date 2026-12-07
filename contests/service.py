"""Ghost landing-page contacts. No synthetic emails, passwords or implicit SMS verification."""
import argparse
import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from html import escape
from http.cookies import CookieError, SimpleCookie
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
from threading import Event, Thread
import time
from urllib.parse import urlparse, urlsplit, parse_qs, parse_qsl, quote
import urllib.error
import urllib.request
import uuid

from campaign_services import HTTP, CampaignProxy, EdgeCampaignProxy, Members, Turnstile
from installation import GENERATED, INSTALLATION
from localization import PACKS, supported_locale
from campaigns import Campaigns, EXPORT_PATH, PUBLIC_PATH, STAFF_FEEDS, export_key, language_label, load_registry
from legacy_import import KINDS, LegacyImportError, run_export, run_import, sync_ghost
from validation import EMAIL, SLUG, Invalid, campaign_text, phone, text

def contact(data):
    email = text(data.get('email', ''), 191).lower()
    if email and not EMAIL.fullmatch(email):
        raise Invalid('Enter a valid email address, or leave it blank.', code='email')
    p = phone(data['phone']) if data.get('phone') else ''
    if not p and not email:
        raise Invalid('A phone number or email address is required.')
    locale = data.get('locale', INSTALLATION['locale'])
    if not supported_locale(locale):
        raise Invalid('Choose English or Khmer.')
    return dict(name=text(data.get('name'), 191, True), phone=p, email=email,
                company=text(data.get('company', ''), 255), city=text(data.get('city', ''), 255), locale=locale)

def lead(data):
    """A download request: an email or a phone number, name optional."""
    email = text(data.get('email', ''), 191).lower()
    if email and not EMAIL.fullmatch(email):
        raise Invalid('Enter a valid email address.')
    p = phone(data['phone']) if data.get('phone') else ''
    if not p and not email:
        raise Invalid('An email address or phone number is required.')
    if not supported_locale(data.get('locale', INSTALLATION['locale'])):
        raise Invalid('Choose English or Khmer.')
    return dict(name=text(data.get('name', ''), 191), phone=p, email=email, locale=data.get('locale', INSTALLATION['locale']),
                wantsUpdates=data.get('wantsUpdates') is True, phoneVerified=False, emailVerified=False)

AUDIO = re.compile(r'\.(mp3|m4a|aac|ogg|oga|wav)(\?|#|$)|audio|listen|spotify\.com|soundcloud\.com', re.I)

def gated_items(lexical):
    """Links in members-only call-to-action cards. Ghost strips these cards from
    pages served to anonymous visitors, so the links never reach public HTML."""
    items = []
    for node in json.loads(lexical or '{}').get('root', {}).get('children', []):
        web = (node.get('visibility') or {}).get('web') or {}
        url = (node.get('buttonUrl') or '').strip()
        if node.get('type') != 'call-to-action' or web.get('nonMember') is not False or not url:
            continue
        if urlparse(url).scheme not in ('https', 'http'):
            continue
        plain = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', re.sub(r'</p>', '\n', node.get('textValue') or ''))).strip()
        title = re.split(r'\n', re.sub(r'</p>', '\n', node.get('textValue') or ''))[0]
        title = re.sub(r'<[^>]+>', '', title).strip() or plain[:120]
        kind = ('audio' if AUDIO.search(url) or re.search(r'សំឡេង|audio', plain, re.I)
                else 'pdf' if re.search(r'\.pdf(\?|#|$)|\bPDF\b', url + ' ' + title) else 'link')
        items.append(dict(kind=kind, title=title[:191], label=(node.get('buttonText') or '').strip()[:80], url=url))
    return items

class Ghost:
    """A minimal Ghost Admin API client using a custom integration's Admin key."""
    def __init__(self, origin, key, host, protocol="https"):
        self.origin, self.host = origin.rstrip('/'), host
        self.protocol = protocol
        self.key_id, secret = key.split(':')
        self.secret = bytes.fromhex(secret)
        self.cache = {}

    def jwt(self):
        def b64(data):
            return base64.urlsafe_b64encode(json.dumps(data, separators=(',', ':')).encode()).rstrip(b'=')
        now = int(time.time())
        body = b64({'alg': 'HS256', 'kid': self.key_id, 'typ': 'JWT'}) + b'.' + b64({'iat': now, 'exp': now + 300, 'aud': '/admin/'})
        sig = base64.urlsafe_b64encode(hmac.new(self.secret, body, hashlib.sha256).digest()).rstrip(b'=')
        return (body + b'.' + sig).decode()

    def request(self, method, path, data=None):
        req = urllib.request.Request(self.origin + '/ghost/api/admin/' + path, method=method,
                                     data=json.dumps(data).encode() if data is not None else None,
                                     headers={'Authorization': 'Ghost ' + self.jwt(), 'Accept-Version': 'v6.0',
                                              'Content-Type': 'application/json', 'Host': self.host,
                                              'X-Forwarded-Proto': self.protocol})
        with HTTP.open(req, timeout=8) as response:
            return json.loads(response.read() or b'{}')

    def published(self, slug):
        try:
            page = self.request('GET', 'pages/slug/' + slug + '/?fields=status')['pages'][0]
            return page.get('status') == 'published'
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return False
            raise

    def gated(self, slug):
        hit = self.cache.get(slug)
        if hit and hit[0] > time.time():
            return hit[1]
        try:
            page = self.request('GET', 'pages/slug/' + slug + '/?formats=lexical&fields=slug,status,lexical')['pages'][0]
        except urllib.error.HTTPError as error:
            if error.code == 404:
                raise Invalid('Not found.', 404)
            raise
        items = gated_items(page.get('lexical')) if page.get('status') == 'published' else []
        self.cache[slug] = (time.time() + 60, items)
        return items

    def remember_campaign(self, record, *, allow_create, legacy=False):
        """Fill empty staff fields and add labels, or create an unsubscribed lead."""
        email = record['email']
        where = quote("email:'" + email.replace("'", "\\'") + "'")
        found = self.request('GET', 'members/?limit=1&include=labels,metafields&filter=' + where)['members']
        custom = {key: record[key] for key in ('phone', 'organization') if record.get(key)}
        language = language_label(record.get('locale', ''))
        labels = list(dict.fromkeys([*record['labels'], language])) if language else record['labels']
        if found:
            member = found[0]
            if member['email'].lower() != email:
                raise ValueError('Ghost returned an unexpected member')
            existing = (member.get('metafields') or {}).get('custom', {})
            missing = {key: value for key, value in custom.items() if not existing.get(key)}
            update = {'metafields': {'custom': missing}} if missing else {}
            if legacy and record['name'] and not member.get('name'):
                update['name'] = record['name']
            previous = [label['name'] for label in member['labels']]
            additions = labels if legacy else [language] if language else []
            combined = list(dict.fromkeys([*previous, *additions]))
            if combined != previous:
                update['labels'] = [{'name': label} for label in combined]
            if update:
                self.request('PUT', 'members/' + member['id'] + '/', {'members': [update]})
        elif allow_create:
            member = dict(email=email, name=record['name'], labels=[{'name': label} for label in labels],
                          newsletters=[])
            if custom:
                member['metafields'] = {'custom': custom}
            if legacy:
                member['subscribed'] = False
            # Omitting Ghost's send_email option skips Admin API magic-link delivery.
            self.request('POST', 'members/', {'members': [member]})
        else:
            return False
        return True

    def remember(self, slug, d):
        """Create or label the Ghost member for an email lead. Never subscribes."""
        labels = ['landing-download', 'download-' + slug] + (['wants-updates'] if d['wantsUpdates'] else [])
        note = 'Phone (unverified): ' + d['phone'] if d['phone'] else ''
        found = self.request('GET', 'members/?limit=1&filter=' + quote("email:'" + d['email'].replace("'", "\\'") + "'"))['members']
        if found:
            m = found[0]
            names = [l['name'] for l in m.get('labels', [])]
            notes = m.get('note') or ''
            update = {'labels': [{'name': n} for n in dict.fromkeys(names + labels)]}
            if note and note not in notes:
                update['note'] = (notes + '\n' + note).strip()[:2000]
            self.request('PUT', 'members/' + m['id'] + '/', {'members': [update]})
        else:
            self.request('POST', 'members/', {'members': [{'email': d['email'], 'name': d['name'], 'note': note,
                                                            'labels': [{'name': n} for n in labels], 'newsletters': []}]})

    def match_member(self, email):
        # RSVP identity is self-reported. Read only: never change a subscription,
        # profile, or verification status based on a public form submission.
        if not email:
            return None
        found = self.request('GET', 'members/?limit=1&fields=id&filter=' + quote("email:'" + email.replace("'", "\\'") + "'"))['members']
        return found[0]['id'] if found else None

class Store:
    def __init__(self, path, key):
        if len(key) < 32:
            raise ValueError('CONNECTOR_KEY must contain at least 32 characters')
        self.path, self.key = path, key.encode()
        with self.db() as db:
            db.executescript('''
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS contests(slug TEXT PRIMARY KEY, data TEXT NOT NULL, version INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS entries(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                  contest TEXT NOT NULL REFERENCES contests(slug), phone TEXT NOT NULL, data TEXT NOT NULL,
                  created_at TEXT NOT NULL, UNIQUE(contest,phone));
                CREATE TABLE IF NOT EXISTS contacts(source_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS rates(key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS leads(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                  page TEXT NOT NULL, contact TEXT NOT NULL, data TEXT NOT NULL, ghost TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(page,contact));
                CREATE TABLE IF NOT EXISTS events(slug TEXT PRIMARY KEY, data TEXT NOT NULL, version INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS registrations(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                  event TEXT NOT NULL REFERENCES events(slug), data TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS registration_contacts(event TEXT NOT NULL REFERENCES events(slug),
                  kind TEXT NOT NULL, value TEXT NOT NULL, registration TEXT NOT NULL REFERENCES registrations(id),
                  UNIQUE(event,kind,value));
            ''')

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        try:
            with db:
                yield db
        finally:
            db.close()

    def contest(self, slug):
        with self.db() as db:
            row = db.execute('SELECT * FROM contests WHERE slug=?', (slug,)).fetchone()
        if not row:
            raise Invalid('Contest not found.', 404)
        return {**json.loads(row['data']), 'version': row['version']}

    def save_contest(self, data):
        slug = text(data.get('slug'), 63, True)
        if not SLUG.fullmatch(slug):
            raise Invalid('Use a lowercase page address.')
        rules = text(data.get('rulesUrl'), 500, True)
        if urlparse(rules).scheme != 'https' or not urlparse(rules).netloc:
            raise Invalid('Contest rules need an HTTPS URL.')
        starts, ends = [int(data.get(k, 0)) for k in ('startsAt', 'endsAt')]
        if not starts < ends:
            raise Invalid('The closing time must be after the opening time.')
        tz = text(data.get('timezone', 'UTC'), 80, True)
        try:
            ZoneInfo(tz)
        except (ZoneInfoNotFoundError, ValueError):
            raise Invalid('Choose a valid timezone.')
        d = dict(slug=slug, title=text(data.get('title'), 191, True), rulesUrl=rules,
                 startsAt=starts, endsAt=ends, timezone=tz, enabled=data.get('enabled') is True)
        if data.get('language') is not None:
            if not supported_locale(data['language']):
                raise Invalid(INSTALLATION['formLanguageError'])
            d['language'] = data['language']
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT version,data FROM contests WHERE slug=?', (slug,)).fetchone()
            if old and 'language' not in d and 'language' in json.loads(old['data']):
                d['language'] = json.loads(old['data'])['language']
            if data.get('version', 0) != (old['version'] if old else 0):
                raise Invalid('Contest changed. Refresh before saving.', 409)
            db.execute('INSERT INTO contests VALUES(?,?,1) ON CONFLICT(slug) DO UPDATE SET data=excluded.data,version=contests.version+1', (slug, json.dumps(d)))
        return self.contest(slug)

    def token(self, slug, purpose=''):
        body = slug + ':' + str(int(time.time()))
        return body + ':' + hmac.new(self.key, (purpose + body).encode(), hashlib.sha256).hexdigest()

    def check_token(self, slug, token, purpose=''):
        p = str(token).split(':')
        if len(p) != 3 or p[0] != slug or not p[1].isdigit():
            raise Invalid('Reload the form and try again.', 403, 'token')
        expected = hmac.new(self.key, (purpose + ':'.join(p[:2])).encode(), hashlib.sha256).hexdigest()
        age = int(time.time()) - int(p[1])
        if not hmac.compare_digest(p[2], expected) or not 1 <= age <= 900:
            raise Invalid('Reload the form and try again.', 403, 'token')

    def limit(self, db, network, now, maximum=30):
        db.execute('DELETE FROM rates WHERE expires<?', (now,))
        digest = hmac.new(self.key, network.encode(), hashlib.sha256).hexdigest()
        rate = db.execute('SELECT count FROM rates WHERE key=?', (digest,)).fetchone()
        if rate and rate['count'] >= maximum:
            raise Invalid('Too many attempts. Please try again later.', 429)
        db.execute('INSERT INTO rates VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=rates.count+1', (digest, now+3600))

    def download(self, slug, data, network, ghost):
        """Record a download request and return the page's gated links."""
        self.check_token(slug, data.get('token', ''), 'download:')
        if data.get('website'):
            return {'ok': True, 'items': []}
        d = lead(data)
        items = ghost.gated(slug)
        if not items:
            raise Invalid('Nothing to unlock on this page.', 404)
        now = int(time.time())
        stamp = datetime.now(timezone.utc).isoformat()
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            self.limit(db, network, now)
            key = d['email'] or d['phone']
            old = db.execute('SELECT data FROM leads WHERE page=? AND contact=?', (slug, key)).fetchone()
            if old:  # Keep what was given first; add newly supplied details.
                prior = json.loads(old['data'])
                d = {**d, **{k: v for k, v in prior.items() if v and k not in ('wantsUpdates',)}, 'wantsUpdates': prior.get('wantsUpdates') or d['wantsUpdates']}
            db.execute('INSERT INTO leads(id,page,contact,data,ghost,created_at,updated_at) VALUES(?,?,?,?,?,?,?) '
                       'ON CONFLICT(page,contact) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at',
                       (str(uuid.uuid4()), slug, key, json.dumps(d), 'pending' if d['email'] else 'not-applicable', stamp, stamp))
        if d['email']:
            # Best effort: the lead is already stored and is retried by status.
            try:
                ghost.remember(slug, d)
                state = 'member'
            except Exception:
                state = 'pending'
            with self.db() as db:
                db.execute('UPDATE leads SET ghost=? WHERE page=? AND contact=?', (state, slug, d['email']))
        return {'ok': True, 'items': items}

    def enter(self, slug, data, network):
        c = self.contest(slug)
        now = int(time.time())
        if not c['enabled'] or not c['startsAt'] <= now < c['endsAt']:
            raise Invalid('This contest is closed.', 409, 'closed')
        self.check_token(slug, data.get('token', ''))
        if data.get('website'):
            return {'ok': True}
        if data.get('rulesAccepted') is not True:
            raise Invalid('Accept the contest rules to enter.', code='rules')
        if 'rulesVersion' in data and data['rulesVersion'] != c['version']:
            raise Invalid('Contest details changed. Read the current rules and accept them again.', 409, 'rules_changed')
        d = contact(data)
        if not d['phone']:
            raise Invalid('A phone number is required for this contest.', code='phone')
        d.update(phoneVerified=False, rulesUrl=c['rulesUrl'], rulesVersion=c['version'])
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            self.limit(db, network, now)
            db.execute('INSERT INTO entries(id,contest,phone,data,created_at) VALUES(?,?,?,?,?) ON CONFLICT(contest,phone) DO NOTHING',
                       (str(uuid.uuid4()), slug, d['phone'], json.dumps(d), datetime.now(timezone.utc).isoformat()))
        # Duplicate entries do not disclose or overwrite the original entrant.
        return {'ok': True}

    def save_contact(self, source_id, data):
        if not re.fullmatch(r'[0-9a-f-]{36}', source_id):
            raise Invalid('Invalid source contact ID.')
        d = contact(data)
        with self.db() as db:
            db.execute('INSERT INTO contacts VALUES(?,?,?) ON CONFLICT(source_id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at',
                       (source_id, json.dumps(d), datetime.now(timezone.utc).isoformat()))
        return {'ok': True}

    def event(self, slug):
        with self.db() as db:
            row = db.execute('SELECT * FROM events WHERE slug=?', (slug,)).fetchone()
            count = db.execute('SELECT count(*) FROM registrations WHERE event=?', (slug,)).fetchone()[0]
        if not row:
            raise Invalid('Event not found.', 404)
        return {**json.loads(row['data']), 'version': row['version'], 'registrations': count}

    def save_event(self, data):
        slug = text(data.get('slug'), 63, True)
        if not SLUG.fullmatch(slug):
            raise Invalid('Use a lowercase page address.')
        tz = text(data.get('timezone'), 80, True)
        try:
            ZoneInfo(tz)
        except (ZoneInfoNotFoundError, ValueError):
            raise Invalid('Choose a valid event timezone.')
        times = {key: int(data.get(key, 0)) for key in ('startsAt', 'endsAt', 'opensAt', 'closesAt')}
        if not 0 < times['opensAt'] < times['closesAt'] <= times['endsAt'] or not 0 < times['startsAt'] < times['endsAt']:
            raise Invalid('Check the event and registration dates. Registration must close by the end of the event.')
        capacity = int(data.get('capacity', 0))
        if not 0 <= capacity <= 100000:
            raise Invalid('Enter a capacity from 1 to 100000, or leave it blank for unlimited.')
        d = dict(slug=slug, title=text(data.get('title'), 191, True), timezone=tz,
                 location=text(data.get('location'), 500, True), capacity=capacity,
                 enabled=data.get('enabled') is True, **times)
        if data.get('language') is not None:
            if not supported_locale(data['language']):
                raise Invalid(INSTALLATION['formLanguageError'])
            d['language'] = data['language']
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT version,data FROM events WHERE slug=?', (slug,)).fetchone()
            if old and 'language' not in d and 'language' in json.loads(old['data']):
                d['language'] = json.loads(old['data'])['language']
            if data.get('version', 0) != (old['version'] if old else 0):
                raise Invalid('Event changed. Refresh before saving.', 409)
            count = db.execute('SELECT count(*) FROM registrations WHERE event=?', (slug,)).fetchone()[0]
            if capacity and capacity < count:
                raise Invalid('Capacity cannot be less than the number already registered.', 409)
            db.execute('INSERT INTO events VALUES(?,?,1) ON CONFLICT(slug) DO UPDATE SET data=excluded.data,version=events.version+1', (slug, json.dumps(d)))
        return self.event(slug)

    def register(self, slug, data, network, ghost=None):
        self.check_token(slug, data.get('token', ''), 'event:')
        if data.get('website'):
            return {'ok': True}
        d = contact(data)
        d.update(emailVerified=False, phoneVerified=False)
        # A failure to look up a mailing-list contact must not lose an RSVP.
        # Match IDs remain private and do not prove that the visitor owns them.
        member, match_state = None, 'not-applicable'
        if d['email']:
            match_state = 'unavailable'
            if ghost:
                try:
                    member = ghost.match_member(d['email'])
                    match_state = 'matched' if member else 'new'
                except Exception:
                    pass
        identities = [(k, d[k]) for k in ('email', 'phone') if d[k]]
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            now = int(time.time())
            self.limit(db, network, now)
            row = db.execute('SELECT * FROM events WHERE slug=?', (slug,)).fetchone()
            if not row:
                raise Invalid('Event not found.', 404)
            event = json.loads(row['data'])
            if not event['enabled'] or not event['opensAt'] <= now < event['closesAt']:
                raise Invalid('Registration for this event is closed.', 409, 'closed')
            for kind, value in identities:
                if db.execute('SELECT 1 FROM registration_contacts WHERE event=? AND kind=? AND value=?', (slug, kind, value)).fetchone():
                    return {'ok': True}
            count = db.execute('SELECT count(*) FROM registrations WHERE event=?', (slug,)).fetchone()[0]
            if event['capacity'] and count >= event['capacity']:
                raise Invalid('This event is full.', 409, 'full')
            known = []
            for r in db.execute('SELECT source_id,data FROM contacts'):
                c = json.loads(r['data'])
                if any(c.get(k) == value for k, value in identities):
                    known.append(r['source_id'])
            d.update(memberId=member, memberMatch=match_state, knownContactIds=known,
                     eventVersion=row['version'], subscriptionChanged=False)
            rid = str(uuid.uuid4())
            db.execute('INSERT INTO registrations(id,event,data,created_at) VALUES(?,?,?,?)',
                       (rid, slug, json.dumps(d), datetime.now(timezone.utc).isoformat()))
            db.executemany('INSERT INTO registration_contacts VALUES(?,?,?,?)', [(slug, k, v, rid) for k, v in identities])
        return {'ok': True}

def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Invalid('Do not repeat form fields.', code='fields')
    return result


class CompanionServer(ThreadingHTTPServer):
    def __init__(self, address, request_handler, campaigns):
        super().__init__(address, request_handler)
        self.campaigns = campaigns
        self.next_cleanup = time.monotonic() + 60
        self.next_checkpoint = time.monotonic() + 10

    def serve_forever(self, poll_interval=0.5):
        self.campaigns.start_tracking()
        stop = Event()
        worker = Thread(target=self.deliver_campaign_jobs, args=(stop,), daemon=True)
        worker.start()
        try:
            super().serve_forever(poll_interval)
        finally:
            stop.set()
            try:
                self.campaigns.checkpoint_tracking()
            except sqlite3.Error:
                logging.warning('Campaign tracking could not record its final checkpoint.')
            worker.join(timeout=12)

    def deliver_campaign_jobs(self, stop):
        while not stop.is_set():
            try:
                delivered = self.campaigns.deliver_next()
                synced = self.campaigns.sync_next_member()
                if delivered or synced:
                    continue
            except sqlite3.Error:
                logging.warning('Campaign signup queues could not be processed. Retrying.')
                stop.wait(10)
            stop.wait(1)

    def service_actions(self):
        now = time.monotonic()
        try:
            if now >= self.next_checkpoint:
                self.next_checkpoint = now + 10
                self.campaigns.checkpoint_tracking()
            if now >= self.next_cleanup:
                self.next_cleanup = now + 60
                self.campaigns.prune()
        except sqlite3.Error:
            # Retry maintenance on the next interval.
            pass


def handler(store, canonical, ghost_origin, ghost=None, campaigns=None, landing_domain=None):
    namespace = INSTALLATION['namespace']
    edge_chain = INSTALLATION['contactProxy'] == 'edge-chain'
    landing_domain = (landing_domain or os.environ.get('LANDING_DOMAIN') or INSTALLATION['landingDomain']).lower()
    if not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', landing_domain):
        raise ValueError('LANDING_DOMAIN must be a DNS suffix')
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Never log submitted contacts, tokens or request URLs.

        def output(self, data, status=200, content_type='application/json', headers=None):
            body = data.encode() if isinstance(data, str) else json.dumps(data).encode()
            self.send_response(status)
            for k, v in {'Content-Type': content_type, 'Content-Length': str(len(body)),
                         'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                         'Referrer-Policy': 'no-referrer', **(headers or {})}.items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def client_ip(self):
            if edge_chain:
                return self.headers.get('CF-Connecting-IP') or self.client_address[0]
            if campaigns and campaigns.proxy.configured:
                return campaigns.proxy.client(self.client_address[0], self.headers)
            return self.client_address[0]

        def body(self):
            n = int(self.headers.get('Content-Length', '0'))
            if not 0 < n <= 16384:
                raise Invalid('Request is too large or empty.', 413)
            if self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                raise Invalid('Use JSON.', 415)
            d = json.loads(self.rfile.read(n))
            if not isinstance(d, dict):
                raise Invalid('Invalid request.')
            return d

        def campaign_body(self, media_type):
            lengths = self.headers.get_all('Content-Length', [])
            if self.headers.get('Transfer-Encoding') or len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,10}', lengths[0]):
                raise Invalid('Send a fixed-length body.', 400, 'body')
            size = int(lengths[0])
            if not 0 < size <= 16384:
                raise Invalid('Request is too large or empty.', 413, 'body_size')
            if self.headers.get_content_type() != media_type:
                raise Invalid('Use the expected form content type.', 415, 'content_type')
            try:
                raw = self.rfile.read(size)
                if len(raw) != size:
                    raise ValueError('Truncated body')
                raw = raw.decode('utf-8')
                if media_type == 'application/json':
                    data = json.loads(raw, object_pairs_hook=unique_object)
                else:
                    data = unique_object(parse_qsl(raw, keep_blank_values=True, strict_parsing=True,
                                                   max_num_fields=5, encoding='utf-8', errors='strict'))
                if not isinstance(data, dict):
                    raise ValueError('Expected form fields')
                return data
            except (ValueError, RecursionError):
                raise Invalid('Invalid form body.', code='body') from None

        def campaign_route(self, match):
            site, form, asset_id, intent = match.groups()
            campaign = campaigns.registry.get(site)
            if not campaign:
                raise Invalid('Not found.', 404, 'not_found')
            if not campaigns.public_available:
                raise Invalid('Campaign forms are temporarily unavailable.', 503, 'campaign_unavailable')
            if self.command in ('GET', 'HEAD') and not (form or asset_id):
                return self.output(campaigns.config(campaign))
            if self.command in ('GET', 'HEAD') and intent:
                asset = campaigns.asset(campaign, asset_id)
                ip = campaigns.proxy.client(self.client_address[0], self.headers)
                if self.command == 'HEAD':
                    return self.output({})
                cookies = SimpleCookie()
                try:
                    cookies.load(self.headers.get('Cookie', ''))
                except CookieError:
                    cookies.clear()
                cookie_name = f'{namespace}_download_attempt'
                previous = cookies[cookie_name].value if cookie_name in cookies else ''
                body, lifetime = campaigns.intent(campaign, asset, ip, previous)
                path = f'/_{namespace}/public/campaigns/{site}/downloads/{asset_id}/intent'
                secure = '' if campaigns.proxy.local else '; Secure'
                cookie = f'{cookie_name}={body["nonce"]}; Path={path}; Max-Age={lifetime}; HttpOnly; SameSite=Strict{secure}'
                return self.output(body, headers={'Set-Cookie': cookie})
            if self.command == 'POST' and (form or asset_id and not intent):
                hostname = campaigns.origin(campaign, self.headers)
                ip = campaigns.proxy.client(self.client_address[0], self.headers)
                if form:
                    data = self.campaign_body('application/json')
                    submit = campaigns.signup if form == 'signups' else campaigns.contact
                    return self.output(submit(campaign, data, hostname, ip))
                asset = campaigns.asset(campaign, asset_id)
                data = self.campaign_body('application/x-www-form-urlencoded')
                self.download_locale = data.get('locale', INSTALLATION['locale'])
                location = campaigns.redeem(campaign, asset, data, hostname, ip)
                return self.output('', 303, 'text/plain', {'Location': location})
            raise Invalid('Not found.', 404, 'not_found')

        def campaign_error(self, error, headers):
            locale = getattr(self, 'download_locale', INSTALLATION['locale'])
            if not supported_locale(locale):
                locale = INSTALLATION['locale']
            pack = PACKS[locale]
            copy = pack['download']
            title, detail = copy['title'], copy['detail']
            if error.code == 'download_changed':
                detail = copy['changed']
            elif error.retry_after:
                key = 'secondsOne' if error.retry_after == 1 else 'secondsMany'
                seconds = copy[key].replace('{count}', str(error.retry_after))
                detail = copy['wait'].replace('{seconds}', seconds)
            direction = '' if edge_chain else ' dir="' + pack['direction'] + '"'
            body = (f'<!doctype html><html lang="{locale}"{direction}><meta charset="utf-8">'
                    f'<meta name="viewport" content="width=device-width, initial-scale=1">'
                    f'<title>{escape(title)}</title><h1>{escape(title)}</h1><p>{escape(detail)}</p></html>')
            return self.output(body, error.status, 'text/html; charset=utf-8',
                               {**headers, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"})

        def admin(self):
            if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + store.key.decode()):
                raise Invalid('Unauthorized.', 401)

        def publication(self, slug):
            try:
                if ghost and hasattr(ghost, 'published'):
                    return ghost.published(slug)
                req = urllib.request.Request(ghost_origin + '/' + slug + '/', headers={'Host': urlparse(canonical).netloc, 'X-Forwarded-Proto': 'https' if edge_chain else urlparse(canonical).scheme})
                with urllib.request.urlopen(req, timeout=5 if edge_chain else 15) as response:
                    return response.status == 200 and urlparse(response.url).path == '/' + slug + '/'
            except urllib.error.HTTPError as error:
                return False if error.code == 404 else None
            except Exception:
                return None

        def published_for_signup(self, slug):
            if not edge_chain:
                return self.publication(slug) is True
            request = urllib.request.Request(
                ghost_origin + '/' + slug + '/',
                headers={'Host': urlparse(canonical).netloc, 'X-Forwarded-Proto': 'https'},
            )
            try:
                with urllib.request.urlopen(request, timeout=5) as response:
                    return response.status == 200
            except (OSError, ValueError):
                return False

        def route(self):
            url = urlsplit(self.path)
            path = url.path
            match = PUBLIC_PATH.fullmatch(path) if campaigns else None
            if match:
                self.native_download = self.command == 'POST' and match[3] and not match[4]
                return self.campaign_route(match)
            if campaigns and path == EXPORT_PATH and self.command == 'GET':
                authorization = self.headers.get_all('Authorization', [])
                return self.output(campaigns.export(authorization[0] if len(authorization) == 1 else '', url.query))
            if self.command == 'HEAD':
                return self.send_error(501, "Unsupported method ('HEAD')")
            path = urlparse(self.path).path
            if path == '/healthz':
                with store.db() as db:
                    db.execute('SELECT 1')
                return self.output({'ok': True})
            if path == '/form-languages.json' and self.command == 'GET' and not edge_chain:
                return self.output({locale: {key: pack[key] for key in ('name', 'direction', 'form', 'book')}
                                    for locale, pack in PACKS.items()})
            if path == '/widget.js' and self.command == 'GET':
                return self.output(Path(__file__).with_name('widget.js').read_text(), content_type='text/javascript; charset=utf-8')
            if path == '/event-widget.js' and self.command == 'GET':
                return self.output(Path(__file__).with_name('event-widget.js').read_text(), content_type='text/javascript; charset=utf-8')
            if path in ('/signup-form.mjs', '/signup-form.css', '/basecoat-forms.css') and self.command == 'GET':
                return self.output(Path(__file__).with_name(path[1:]).read_text(), content_type='text/css; charset=utf-8' if path.endswith('.css') else 'text/javascript; charset=utf-8')
            match = re.fullmatch(r'/public/events/([a-z0-9-]+)(/registrations)?', path)
            if match:
                slug = match[1]
                if not SLUG.fullmatch(slug):
                    raise Invalid('Not found.', 404)
                event = store.event(slug)
                if self.command == 'GET' and not match[2]:
                    return self.output({**event, 'publication': self.publication(slug), 'token': store.token(slug, 'event:')})
                if self.command == 'POST' and match[2]:
                    if self.headers.get('Origin') not in {canonical, f'https://{slug}.{landing_domain}'}:
                        raise Invalid('Origin not allowed.', 403)
                    if not self.published_for_signup(slug):
                        raise Invalid('This event is unavailable.', 503)
                    return self.output(store.register(slug, self.body(), self.client_ip(), ghost))
            match = re.fullmatch(r'/public/contests/([a-z0-9-]+)(/entries)?', path)
            if match:
                slug = match[1]
                if not SLUG.fullmatch(slug):
                    raise Invalid('Not found.', 404)
                c = store.contest(slug)
                if self.command == 'GET' and not match[2]:
                    return self.output({**c, 'publication': self.publication(slug), 'token': store.token(slug)})
                if self.command == 'POST' and match[2]:
                    expected = {canonical, f'https://{slug}.{landing_domain}'}
                    if self.headers.get('Origin') not in expected:
                        raise Invalid('Origin not allowed.', 403)
                    # A scheduled contest also requires its Ghost page to remain published.
                    if not self.published_for_signup(slug):
                        raise Invalid('This contest is unavailable.', 503)
                    return self.output(store.enter(slug, self.body(), self.client_ip()))
            match = re.fullmatch(r'/public/downloads/([a-z0-9-]+)(/requests)?', path)
            if match:
                slug = match[1]
                if not SLUG.fullmatch(slug) or ghost is None:
                    raise Invalid('Not found.', 404)
                if self.command == 'GET' and not match[2]:
                    items = ghost.gated(slug)
                    if not items:
                        raise Invalid('Nothing to unlock on this page.', 404)
                    return self.output({'token': store.token(slug, 'download:'),
                                        'kinds': sorted({i['kind'] for i in items})})
                if self.command == 'POST' and match[2]:
                    if self.headers.get('Origin') not in {canonical, f'https://{slug}.{landing_domain}'}:
                        raise Invalid('Origin not allowed.', 403)
                    return self.output(store.download(slug, self.body(), self.client_ip(), ghost))
            if path.startswith('/admin/'):
                self.admin()
                if campaigns and url.path in STAFF_FEEDS and self.command == 'GET':
                    return self.output(campaigns.feed(path, url.query))
                if path == '/admin/status' and self.command == 'GET':
                    with store.db() as db:
                        return self.output({'ok': True, 'contract': 1, 'contacts': db.execute('SELECT count(*) FROM contacts').fetchone()[0],
                                            'entries': db.execute('SELECT count(*) FROM entries').fetchone()[0]})
                if path == '/admin/contests':
                    if self.command == 'POST':
                        return self.output(store.save_contest(self.body()))
                    if self.command == 'GET':
                        with store.db() as db:
                            return self.output({'contests': [{**json.loads(r['data']), 'version': r['version'], 'entries': db.execute('SELECT count(*) FROM entries WHERE contest=?', (r['slug'],)).fetchone()[0]} for r in db.execute('SELECT * FROM contests ORDER BY slug')]})
                if path == '/admin/events':
                    if self.command == 'POST':
                        return self.output(store.save_event(self.body()))
                    if self.command == 'GET':
                        with store.db() as db:
                            slugs = [r['slug'] for r in db.execute('SELECT slug FROM events ORDER BY slug')]
                        return self.output({'events': [store.event(slug) for slug in slugs]})
                if path == '/admin/registrations' and self.command == 'GET':
                    query = parse_qs(urlparse(self.path).query)
                    slug = query.get('event', [''])[0]
                    after = int(query.get('after', ['0'])[0])
                    with store.db() as db:
                        rows = db.execute('SELECT * FROM registrations WHERE event=? AND seq>? ORDER BY seq LIMIT 100', (slug, after)).fetchall()
                        return self.output({'registrations': [{**dict(r), 'data': json.loads(r['data'])} for r in rows]})
                if path == '/admin/entries' and self.command == 'GET':
                    after = int(parse_qs(urlparse(self.path).query).get('after', ['0'])[0])
                    with store.db() as db:
                        rows = db.execute('SELECT * FROM entries WHERE seq>? ORDER BY seq LIMIT 100', (after,)).fetchall()
                        return self.output({'entries': [{**dict(r), 'data': json.loads(r['data'])} for r in rows]})
                if path == '/admin/leads' and self.command == 'GET':
                    after = int(parse_qs(urlparse(self.path).query).get('after', ['0'])[0])
                    with store.db() as db:
                        rows = db.execute('SELECT * FROM leads WHERE seq>? ORDER BY seq LIMIT 100', (after,)).fetchall()
                        return self.output({'leads': [{**dict(r), 'data': json.loads(r['data'])} for r in rows]})
                match = re.fullmatch(r'/admin/contacts/([0-9a-f-]{36})', path)
                if match and self.command == 'POST':
                    return self.output(store.save_contact(match[1], self.body()))
            raise Invalid('Not found.', 404)

        def respond_invalid(self, error):
            headers = {'Retry-After': str(error.retry_after)} if error.retry_after else {}
            if getattr(self, 'native_download', False) and 'text/html' in self.headers.get('Accept', ''):
                return self.campaign_error(error, headers)
            self.output({'error': str(error), **({'code': error.code} if error.code else {})}, error.status, headers=headers)

        def handle_request(self):
            self.connection.settimeout(10)
            try:
                self.route()
            except Invalid as error:
                self.respond_invalid(error)
            except (ValueError, TypeError, KeyError):
                self.respond_invalid(Invalid('Invalid request.'))
            except Exception:
                self.respond_invalid(Invalid('Temporarily unavailable.', 503))
        do_GET = do_POST = do_HEAD = handle_request
    return Handler

def configure_campaigns(store, members, registry, *, ghost_admin=None, canonical=""):
    settings = os.environ
    token = settings.get('LANDING_DOWNLOADS_EXPORT_TOKEN', '')
    public_available = True
    try:
        export_key(token, store.key)
    except ValueError:
        logging.warning('Invalid LANDING_DOWNLOADS_EXPORT_TOKEN. Ebook analytics export is disabled.')
        token = ''
    try:
        turnstile = Turnstile(settings.get('LANDING_TURNSTILE_SITE_KEY', ''), settings.get('LANDING_TURNSTILE_SECRET', ''))
    except ValueError:
        logging.warning('Incomplete LANDING_TURNSTILE_SITE_KEY and LANDING_TURNSTILE_SECRET pair. Public campaign routes are disabled.')
        turnstile, public_available = None, False
    parsed = urlparse(canonical)
    local = parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1', '::1')
    if INSTALLATION['contactProxy'] == 'edge-chain':
        try:
            proxy = EdgeCampaignProxy(settings.get('LANDING_NGINX_IPS', ''), settings.get('LANDING_TRAEFIK_IPS', ''),
                                      settings.get('LANDING_CLOUDFLARE_CIDRS', ''))
        except ValueError:
            logging.warning('Invalid LANDING_NGINX_IPS, LANDING_TRAEFIK_IPS or LANDING_CLOUDFLARE_CIDRS. Public campaign routes are disabled.')
            proxy, public_available = None, False
        local_origins = ()
    else:
        proxy = CampaignProxy(settings.get('LANDING_TRUSTED_PROXY', ''), local=local)
        local_origins = (canonical,) if local else ()
    return Campaigns(store, registry, members, ghost_admin=ghost_admin, export_token=token, turnstile=turnstile, proxy=proxy,
                     public_available=public_available, local_origins=local_origins, require_signup_verification=True)


def campaign_newsletter(value):
    try:
        name = campaign_text(value, 191, required=True)
    except Invalid:
        logging.warning('Set LANDING_NEWSLETTER_NAME to the shared newsletter name. Using Ghost signup defaults.')
        return ''
    return name


def purge_campaign_messages(path, older_than_days, *, now=None):
    if older_than_days < 1:
        raise ValueError('Message retention must be at least one day')
    cutoff = (int(time.time()) if now is None else now) - older_than_days * 86400
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=rw', uri=True, timeout=15)) as db, db:
        db.execute('PRAGMA foreign_keys=ON')
        return db.execute('DELETE FROM campaign_messages WHERE created_at<?', (cutoff,)).rowcount


def staff_command(parser, args, path, ghost):
    try:
        if args.import_legacy:
            registry = load_registry()
            if bool(args.site) != bool(args.kind) or (args.site and args.site not in registry):
                parser.error('use --site and --kind together with a campaign registry site')
            result = run_import(path, args.import_legacy, registry.get(args.site), args.kind, registry=registry,
                                apply=args.apply, backup=args.backup, check_domains=args.check_domains,
                                domain_cache=args.domain_cache, review=args.review,
                                ledger_quality=args.ledger_quality or 'ok', column_map=args.column_map)
        elif args.export_contacts:
            if args.site and args.site not in load_registry():
                parser.error('--site must be in the campaign registry')
            result = {'contacts': run_export(path, args.export_contacts, site=args.site, phone_only=args.phone_only,
                                             include_suspect=args.include_suspect)}
        else:
            if ghost is None:
                parser.error('--sync-legacy-ghost requires the private Ghost Admin integration')
            result = sync_ghost(path, ghost, args.backup, args.limit)
    except LegacyImportError as error:
        parser.exit(1, f'{error}\n')
    except (OSError, sqlite3.Error, ValueError):
        parser.exit(1, 'Staff command failed. Check database access, files and private directory permissions.\n')
    print(json.dumps(result, sort_keys=True))
    if result.get('failed'):
        raise SystemExit(1)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group()
    command.add_argument('--purge-campaign-messages', type=int, metavar='DAYS',
                         help='delete campaign contact messages older than DAYS from DB_PATH and exit')
    command.add_argument('--import-legacy', type=Path, action='append', metavar='FILE',
                         help='dry-run legacy JSONL or CSV; repeat to import files together')
    command.add_argument('--export-contacts', type=Path, metavar='CSV', help='write a new private campaign contacts CSV')
    command.add_argument('--sync-legacy-ghost', action='store_true', help='enable one batch of legacy Ghost member sync')
    parser.add_argument('--site', help='campaign registry ID for import or optional CSV filter')
    parser.add_argument('--kind', choices=KINDS, help='legacy record kind for the entire input file')
    parser.add_argument('--apply', action='store_true', help='write the legacy import to SQLite')
    parser.add_argument('--backup', type=Path, help='new private SQLite backup path before import or Ghost sync')
    parser.add_argument('--phone-only', action='store_true', help='export contacts with a phone and no email')
    parser.add_argument('--include-suspect', action='store_true', help='include unreviewed suspect rows in the CSV')
    parser.add_argument('--check-domains', action='store_true', help='resolve email domains using configured DNS')
    parser.add_argument('--domain-cache', type=Path, help='private DNS cache path used with --check-domains')
    parser.add_argument('--review', type=Path, metavar='JSONL', help='approve, reject or reset IDs in these inputs')
    parser.add_argument('--column-map', type=Path, metavar='JSON', help='map CSV headers to legacy field names')
    parser.add_argument('--ledger-quality', choices=('ok', 'suspect'),
                        help='minimum eBook evidence quality (default: ok)')
    parser.add_argument('--limit', type=int, default=100, help='maximum contacts attempted in a Ghost sync batch')
    args = parser.parse_args()
    if args.import_legacy is None and (
            args.apply or args.kind or args.check_domains or args.review or args.column_map or args.ledger_quality):
        parser.error('import options require --import-legacy')
    if args.domain_cache and not args.check_domains:
        parser.error('--domain-cache requires --check-domains')
    if (args.phone_only or args.include_suspect) and not args.export_contacts:
        parser.error('--phone-only and --include-suspect require --export-contacts')
    if args.site and not (args.import_legacy or args.export_contacts):
        parser.error('--site requires --import-legacy or --export-contacts')
    if args.backup and not (args.apply or args.sync_legacy_ghost):
        parser.error('--backup requires --apply or --sync-legacy-ghost')
    path = os.environ.get('DB_PATH', '/data/contacts.sqlite3')
    if args.purge_campaign_messages is not None:
        if args.purge_campaign_messages < 1:
            parser.error('--purge-campaign-messages requires a positive age in days')
        deleted = purge_campaign_messages(path, args.purge_campaign_messages)
        print(f'Purged {deleted} campaign contact message(s).')
        return
    canonical = os.environ.get('PUBLIC_ORIGIN', INSTALLATION['publicOrigin'])
    ghost_origin = os.environ.get('GHOST_ORIGIN', 'http://ghost:2368')
    # Download gates need a custom integration's Admin API key; without it they stay off.
    key = os.environ.get('GHOST_ADMIN_KEY', '')
    ghost = None
    if not (args.import_legacy or args.export_contacts) and re.fullmatch(r'[0-9a-f]{24}:[0-9a-f]{64}', key):
        ghost = Ghost(ghost_origin, key, urlparse(canonical).netloc, urlparse(canonical).scheme)
    if args.import_legacy or args.export_contacts or args.sync_legacy_ghost:
        staff_command(parser, args, path, ghost)
        return
    store = Store(path, os.environ['CONNECTOR_KEY'])
    newsletter = campaign_newsletter(os.environ.get('LANDING_NEWSLETTER_NAME', ''))
    campaigns = configure_campaigns(store, Members(ghost_origin, urlparse(canonical).netloc, newsletter, urlparse(canonical).scheme), load_registry(),
                                    ghost_admin=ghost, canonical=canonical)
    CompanionServer(('0.0.0.0', int(os.environ.get('PORT', '8081'))),
                    handler(store, canonical, ghost_origin, ghost, campaigns), campaigns).serve_forever()


if __name__ == '__main__':
    if GENERATED.is_file():
        main()
    else:
        import subprocess
        import sys
        from tempfile import TemporaryDirectory

        source = Path(__file__).resolve().parent.parent
        with TemporaryDirectory(prefix='marketing-contacts-') as destination:
            subprocess.run(['node', str(source / 'scripts/build-service-files.mjs'), 'contests', destination], check=True)
            raise SystemExit(subprocess.call([sys.executable, str(Path(destination) / 'service.py'), *sys.argv[1:]]))
