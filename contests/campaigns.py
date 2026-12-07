"""Static landing campaigns. Contact records and the download ledger share no identifiers."""
from datetime import date, datetime, time as clock_time, timedelta, timezone
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import secrets
import time
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from campaign_contacts import contact_tables, link_signup, merge_contact
from campaign_services import CampaignProxy, ConfirmationRetry, Turnstile, network_bucket
from localization import PACKS
from installation import INSTALLATION, REGISTRY
from validation import SLUG, Invalid, campaign_email, campaign_text, phone, text

REPORTING_ZONE_SETTING = 'CONTACTS_REPORTING_TIME_ZONE'
INTENT_TTL = 300
FORM_TTL = 900
PROOF_TTL = 1800
MAX_PROOF_TTL = 366 * 86400
RESEND_COOLDOWN = 900
RATE_WINDOW = 600
REQUEST_ID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
ORIGIN_HOST = re.compile(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?')
PUBLIC_PATH = re.compile(r'/public/campaigns/([a-z0-9-]+)(?:/(signups|contact)|/downloads/([a-z0-9-]+)(/intent)?)?')
EXPORT_PATH = '/analytics/ebook-downloads'
DELIVERY_PATH = '/admin/campaign-signup-deliveries'
STAFF_FEEDS = {'/admin/campaign-signups': ('campaign_signups', 'signups'),
               '/admin/campaign-messages': ('campaign_messages', 'messages'),
               DELIVERY_PATH: ('campaign_delivery_events', 'deliveries')}
SIGNUP_FIELDS = ('email', 'phone', 'name', 'locale', 'emailOptIn', 'phoneOptIn', 'consentVersion')
DELIVERY_RETRIES = (15, 45)
DELIVERY_LEASE = 60
MEMBER_RETRY = 300
GHOST_CONFIRMATION_TTL = 24 * 3600


def load_registry(path=REGISTRY):
    registry, titles = {}, {}
    for campaign in json.loads(path.read_text()):
        site, locales = campaign['site'], campaign['locales']
        if not SLUG.fullmatch(site) or site in registry or campaign['gate'] not in ('open', 'contact'):
            raise ValueError('Invalid campaign site or gate')
        if 'newsletter' in campaign or 'newsletters' in campaign:
            raise ValueError('Configure the shared newsletter with LANDING_NEWSLETTER_NAME')
        if (not campaign['hosts'] or not all(ORIGIN_HOST.fullmatch(host) for host in campaign['hosts'])
                or not locales or len(locales) != len(set(locales)) or set(locales) - PACKS.keys()):
            raise ValueError(f'Invalid campaign hosts or locales: {site}')
        text(campaign['label'], 191, True)
        text(campaign['consentVersion'], 64, True)
        proof_ttl = campaign.setdefault('proofTtl', PROOF_TTL)
        if type(proof_ttl) is not int or not PROOF_TTL <= proof_ttl <= MAX_PROOF_TTL:
            raise ValueError(f'Invalid proofTtl: {site}')
        # The site serves its own files behind the signup (soft gate), so a signup is a
        # download lead and gets proof even though the registry lists no assets.
        if type(campaign.setdefault('siteDownloads', False)) is not bool:
            raise ValueError(f'Invalid siteDownloads: {site}')
        assets = {}
        for asset in campaign['assets']:
            asset_id, book = asset['id'], asset['bookId']
            url = urlsplit(asset['url'])
            if (not SLUG.fullmatch(asset_id) or asset_id in assets or not SLUG.fullmatch(book)
                    or asset['kind'] not in ('ebook', 'other') or asset['owner'] not in ('companion', 'external')
                    or type(asset['enabled']) is not bool or url.scheme != 'https' or not url.hostname
                    or url.username is not None or url.password is not None
                    or any(ord(c) < 33 or ord(c) > 126 for c in asset['url'])
                    or (asset['enabled'] and url.hostname.endswith('.invalid'))):
                raise ValueError(f'Invalid campaign asset: {site}/{asset_id}')
            title = text(asset['title'], 191, True)
            text(asset['format'], 64, True)
            if titles.setdefault(book, title) != title:
                raise ValueError(f'Inconsistent title for {book}')
            assets[asset_id] = asset
        registry[site] = {**campaign, 'assets': assets}
    return registry


def counted(asset):
    return asset['kind'] == 'ebook' and asset['owner'] == 'companion'


def language_label(locale):
    match = re.fullmatch(r'([a-z]{2,3})(?:-[a-zA-Z0-9]{2,8})*', locale)
    return 'lang-' + match[1] if match else None


def reporting_zone():
    name = os.environ.get(REPORTING_ZONE_SETTING) or INSTALLATION['timeZone']
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError(f'Set {REPORTING_ZONE_SETTING} to a valid IANA time zone.') from error


def bind_reporting_zone(db):
    # Called inside a write transaction so concurrent starts cannot choose different zones.
    zone = reporting_zone()
    db.execute('''CREATE TABLE IF NOT EXISTS download_reporting_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), time_zone TEXT NOT NULL)''')
    saved = db.execute('SELECT time_zone FROM download_reporting_settings WHERE id=1').fetchone()
    if saved:
        if saved[0] != zone.key:
            raise ValueError(f'Download history records "{saved[0]}", but {REPORTING_ZONE_SETTING} '
                             f'resolved to "{zone.key}". Both names must be identical, even for equivalent aliases.')
        return zone
    has_history = db.execute('''SELECT EXISTS(SELECT 1 FROM ebook_downloads)
        OR EXISTS(SELECT 1 FROM download_tracking_periods)
        OR EXISTS(SELECT 1 FROM legacy_ebook_requests)''').fetchone()[0]
    if has_history:
        if INSTALLATION['private']:
            if zone.key != INSTALLATION['timeZone']:
                raise ValueError(f'Download history uses the installation pack’s time zone {INSTALLATION["timeZone"]}. '
                                 f'Set {REPORTING_ZONE_SETTING} to that time zone.')
        elif not os.environ.get(REPORTING_ZONE_SETTING):
            raise ValueError(f'Existing download history has no time zone recorded. '
                             f'Set {REPORTING_ZONE_SETTING} to the previous installation’s reporting time zone.')
    db.execute('INSERT INTO download_reporting_settings VALUES(1,?)', (zone.key,))
    return zone


def day(now, zone=None):
    return datetime.fromtimestamp(now, zone or reporting_zone()).date()


def stamp(now):
    return datetime.fromtimestamp(now, timezone.utc).isoformat()


def strict_date(value):
    if not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise Invalid('Use YYYY-MM-DD dates.', code='dates')
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise Invalid('Use valid calendar dates.', code='dates') from None


def fields(data, required, optional):
    if required - data.keys() or data.keys() - required - optional:
        raise Invalid('Check the form fields and try again.', code='fields')
    if any(not isinstance(value, str) for key, value in data.items() if key not in ('emailOptIn', 'phoneOptIn')):
        raise Invalid('Check the form fields and try again.', code='fields')


def export_key(value, staff_key):
    token = value.encode()
    if token and (len(value) < 32 or hmac.compare_digest(token, staff_key)):
        raise ValueError('LANDING_DOWNLOADS_EXPORT_TOKEN must contain at least 32 characters and differ from CONNECTOR_KEY')
    return token


def keyed_digest(key, *parts):
    return hmac.new(key, json.dumps(parts, separators=(',', ':')).encode(), hashlib.sha256).hexdigest()


class Campaigns:
    def __init__(self, store, registry, members, *, ghost_admin=None, export_token='', turnstile=None, proxy=None,
                 local_origins=(), contact_sink=None, public_available=True, require_signup_verification=False, clock=time.time):
        self.store, self.registry, self.members, self.clock = store, registry, members, clock
        self.ghost_admin = ghost_admin
        self.export_token = export_key(export_token, store.key)
        self.public_available = public_available
        self.require_signup_verification = require_signup_verification
        self.tracking_period = None
        self.turnstile = turnstile or Turnstile()
        self.proxy = proxy or CampaignProxy()
        self.local_origins = frozenset(local_origins)
        self.contact_sink = contact_sink
        with store.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS campaign_signups (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL, request_id TEXT NOT NULL,
                    fingerprint TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
                    email_delivery TEXT NOT NULL, UNIQUE(site, request_id));
                CREATE TABLE IF NOT EXISTS campaign_messages (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL, request_id TEXT NOT NULL,
                    fingerprint TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
                    UNIQUE(site, request_id));
                CREATE TABLE IF NOT EXISTS campaign_address_cooldowns (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS campaign_rates (digest TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS download_nonces (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL, location TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS ebook_downloads (
                    day TEXT NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, count INTEGER NOT NULL,
                    PRIMARY KEY(day, book_id));
                CREATE TABLE IF NOT EXISTS campaign_persistence (
                    id INTEGER PRIMARY KEY CHECK(id=1), digest_key BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS campaign_confirmation_outbox (
                    signup_seq INTEGER PRIMARY KEY REFERENCES campaign_signups(seq),
                    client_ip TEXT NOT NULL, ready_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS campaign_member_outbox (
                    signup_seq INTEGER PRIMARY KEY REFERENCES campaign_signups(seq), address_digest TEXT NOT NULL,
                    ready_at INTEGER NOT NULL, create_after INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0);
                CREATE INDEX IF NOT EXISTS campaign_member_outbox_address ON campaign_member_outbox(address_digest);
                CREATE TABLE IF NOT EXISTS campaign_delivery_events (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, signup_seq INTEGER NOT NULL REFERENCES campaign_signups(seq),
                    email_delivery TEXT NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS download_tracking_periods (
                    id INTEGER PRIMARY KEY, started_at REAL NOT NULL, covered_until REAL NOT NULL);
            ''')
            contact_tables(db)
            db.execute('BEGIN IMMEDIATE')
            self.reporting_zone = bind_reporting_zone(db)
            if any(column['name'] == 'newsletters' for column in db.execute('PRAGMA table_info(campaign_confirmation_outbox)')):
                db.execute('ALTER TABLE campaign_confirmation_outbox DROP COLUMN newsletters')
            self.migrate_persistence(db)
        self.prune()

    def start_tracking(self):
        if self.public_available and self.proxy.configured and any(
                asset['enabled'] and counted(asset)
                for campaign in self.registry.values() for asset in campaign['assets'].values()):
            with self.store.db() as db:
                db.execute('BEGIN IMMEDIATE')
                now = self.clock()
                self.tracking_period = db.execute(
                    'INSERT INTO download_tracking_periods(started_at,covered_until) VALUES(?,?)',
                    (now, now)).lastrowid

    def migrate_persistence(self, db):
        saved = db.execute('SELECT digest_key FROM campaign_persistence WHERE id=1').fetchone()
        if saved:
            self.persistence_key = saved['digest_key']
            return
        self.persistence_key = secrets.token_bytes(32)
        db.execute('INSERT INTO campaign_persistence VALUES(1,?)', (self.persistence_key,))
        now = self.now()
        # Recover live reservations from the signups that created them, even
        # if the staff key already changed since the reservation was made.
        db.execute('DELETE FROM campaign_address_cooldowns')
        for row in db.execute('SELECT seq,data,created_at,email_delivery FROM campaign_signups'):
            record = json.loads(row['data'])
            db.execute('UPDATE campaign_signups SET fingerprint=? WHERE seq=?',
                       (self.signup_fingerprint(record), row['seq']))
            state = row['email_delivery']
            expires = row['created_at'] + RESEND_COOLDOWN
            if state in ('pending', 'submitted', 'unavailable') and expires > now:
                db.execute('''INSERT INTO campaign_address_cooldowns VALUES(?,?)
                    ON CONFLICT(digest) DO UPDATE SET expires=max(expires,excluded.expires)''',
                           (self.address_digest(record['email']), expires))
            if state in ('pending', 'submitted', 'unavailable', 'cooldown'):
                self.complete_delivery(db, row['seq'], 'unavailable' if state == 'pending' else state, now)
        for row in db.execute('SELECT seq,data FROM campaign_messages'):
            db.execute('UPDATE campaign_messages SET fingerprint=? WHERE seq=?',
                       (self.message_fingerprint(json.loads(row['data'])), row['seq']))

    def checkpoint_tracking(self):
        if self.tracking_period is not None:
            with self.store.db() as db:
                db.execute('UPDATE download_tracking_periods SET covered_until=max(covered_until,?) WHERE id=?',
                           (self.clock(), self.tracking_period))

    def now(self):
        return int(self.clock())

    def prune(self):
        now = self.now()
        with self.store.db() as db:
            for table in ('download_nonces', 'campaign_rates', 'campaign_address_cooldowns'):
                db.execute(f'DELETE FROM {table} WHERE expires<=?', (now,))

    def digest(self, *parts):
        return keyed_digest(self.store.key, *parts)

    def signup_fingerprint(self, record):
        parts = [record[field] for field in SIGNUP_FIELDS]
        # Keep the existing digest for signups without an organization.
        if organization := record.get('organization'):
            parts.append(organization)
        return keyed_digest(self.persistence_key, 'signup', *parts)

    def message_fingerprint(self, record):
        return keyed_digest(self.persistence_key, 'message', record)

    def address_digest(self, email):
        return keyed_digest(self.persistence_key, 'confirmation-address', email)

    def token(self, purpose, lifetime, *scope, started=None, identifier=None):
        expires = (self.now() if started is None else started) + lifetime
        identifier = identifier or secrets.token_hex(16)
        return f'{expires}.{identifier}.{self.digest(purpose, *scope, expires, identifier)}'

    def check_token(self, purpose, token, *scope, now=None):
        match = re.fullmatch(r'([0-9]{1,12})\.([a-f0-9]{32})\.([a-f0-9]{64})', token)
        if match:
            expires, identifier, signature = match.groups()
            expires = int(expires)
            if (self.now() if now is None else now) < expires and hmac.compare_digest(
                    signature, self.digest(purpose, *scope, expires, identifier)):
                return expires
        raise Invalid('Refresh the form and try again.', 403, purpose)

    def config(self, campaign):
        return dict(gate=campaign['gate'], locales=campaign['locales'], consentVersion=campaign['consentVersion'],
                    turnstileSiteKey=self.turnstile.site_key, formToken=self.token('form_token', FORM_TTL, campaign['site']),
                    assets=[{key: asset[key] for key in ('id', 'title', 'format', 'kind')}
                            for asset in campaign['assets'].values() if asset['enabled']])

    def origin(self, campaign, headers):
        origins = headers.get_all('Origin', [])
        if len(origins) != 1 or origins[0] not in {'https://' + host for host in campaign['hosts']} | self.local_origins:
            raise Invalid('Origin not allowed.', 403, 'origin')
        return urlsplit(origins[0]).hostname

    def rate(self, site, action, ip, maximum):
        now = self.now()
        expires = (now // RATE_WINDOW + 1) * RATE_WINDOW
        key = self.digest('campaign-rate', site, action, network_bucket(ip), expires)
        with self.store.db() as db:
            updated = db.execute('''INSERT INTO campaign_rates VALUES(?,1,?)
                ON CONFLICT(digest) DO UPDATE SET count=count+1 WHERE count<?''', (key, expires, maximum))
            if not updated.rowcount:
                raise Invalid('Too many attempts. Please try again later.', 429, 'rate_limited', expires - now)

    def asset(self, campaign, asset_id):
        asset = campaign['assets'].get(asset_id)
        if not asset or not asset['enabled']:
            raise Invalid('Download not found.', 404, 'not_found')
        return asset

    def intent(self, campaign, asset, ip, previous=''):
        site, asset_id = campaign['site'], asset['id']
        now = self.now()
        try:
            expires = self.check_token('nonce', previous, site, asset_id, now=now)
        except Invalid:
            self.rate(site, 'intent', ip, 60)
            previous = self.token('nonce', INTENT_TTL, site, asset_id, started=now)
            expires = now + INTENT_TTL
        return {'nonce': previous}, expires - now

    def redeem(self, campaign, asset, data, hostname, ip):
        fields(data, {'nonce', 'website'}, {'proof', 'turnstile', 'locale'})
        self.honeypot(data)
        site, asset_id, nonce = campaign['site'], asset['id'], data['nonce']
        expires = self.check_token('nonce', nonce, site, asset_id)
        digest = hashlib.sha256(nonce.encode()).hexdigest()
        if campaign['gate'] == 'contact':
            self.check_token('proof', data.get('proof', ''), site, campaign['consentVersion'])

        def current_location(row):
            if row['location'] != asset['url']:
                raise Invalid('This download has changed. Start a new attempt.', 409, 'download_changed')
            return row['location']

        def previous():
            with self.store.db() as db:
                row = db.execute('SELECT location FROM download_nonces WHERE digest=? AND expires>?',
                                 (digest, self.now())).fetchone()
                return current_location(row) if row else None

        location = previous()
        if location:
            return location
        try:
            self.rate(site, 'download', ip, 30)
            self.turnstile.verify(data.get('turnstile', ''), hostname, 'download', ip, digest)
        except Invalid:
            location = previous()
            if location:
                return location
            raise
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            now = self.now()
            self.check_token('nonce', nonce, site, asset_id, now=now)
            first = db.execute('INSERT OR IGNORE INTO download_nonces VALUES(?,?,?)', (digest, expires, asset['url']))
            if not first.rowcount:
                return current_location(db.execute('SELECT location FROM download_nonces WHERE digest=?',
                                                   (digest,)).fetchone())
            if counted(asset):
                db.execute('''INSERT INTO ebook_downloads VALUES(?,?,?,1)
                    ON CONFLICT(day,book_id) DO UPDATE SET count=count+1''',
                           (day(now, self.reporting_zone).isoformat(), asset['bookId'], asset['title']))
        return asset['url']

    @staticmethod
    def honeypot(data):
        if data['website']:
            raise Invalid('Check the form fields and try again.', code='fields')

    def check_form(self, campaign, data):
        self.honeypot(data)
        self.check_token('form_token', data['formToken'], campaign['site'])
        if data['locale'] not in campaign['locales'] or not REQUEST_ID.fullmatch(data['requestId']):
            raise Invalid('Check the form fields and try again.', code='fields')

    def signup(self, campaign, data, hostname, ip):
        fields(data, {'locale', 'emailOptIn', 'phoneOptIn', 'consentVersion', 'website', 'requestId', 'formToken'},
               {'email', 'phone', 'name', 'organization', 'turnstile'})
        self.check_form(campaign, data)
        if data['consentVersion'] != campaign['consentVersion']:
            raise Invalid('Read the current consent text and try again.', 409, 'consent_version')
        email = campaign_email(data.get('email', ''))
        number = campaign_text(data.get('phone', ''), 64)
        name = campaign_text(data.get('name', ''), 191)
        organization = campaign_text(data.get('organization', ''), 191)
        # Match the site's maxlength for characters represented by surrogate pairs.
        if len(organization.encode('utf-16-le')) > 2 * 191:
            raise Invalid('Check the form fields and try again.', code='fields')
        if number:
            number = phone(number)
        email_opt, phone_opt = data['emailOptIn'], data['phoneOptIn']
        if (not (email or number) or type(email_opt) is not bool or type(phone_opt) is not bool
                or (email_opt and not email) or (phone_opt and not number)):
            raise Invalid('Provide a contact for each selected channel.', code='fields')
        # A campaign without assets has nothing to unlock, so its contacts are plain signups.
        download_lead = campaign['gate'] == 'contact' and (bool(campaign['assets']) or campaign['siteDownloads'])
        labels = [campaign['label'], 'landing-download'] if download_lead else [campaign['label']]
        labels.append(language_label(data['locale']))
        record = dict(email=email, phone=number, name=name, organization=organization, locale=data['locale'], labels=labels,
                      emailOptIn=email_opt, phoneOptIn=phone_opt, consentVersion=data['consentVersion'],
                      phoneVerified=False, downloadLead=download_lead)
        site, request_id = campaign['site'], data['requestId']
        fingerprint = self.signup_fingerprint(record)
        previous = self.submission('campaign_signups', site, request_id, fingerprint)
        if previous:
            return self.signup_result(campaign, request_id, previous['created_at'], json.loads(previous['data']))
        if number and not email and not name:
            raise Invalid('Enter your name when signing up with only a phone number.', code='name_required')
        self.rate(site, 'signup', ip, 12)
        if email_opt and self.require_signup_verification and not self.turnstile.site_key:
            raise Invalid('Signup verification is temporarily unavailable.', 503, 'turnstile_unavailable')
        self.turnstile.verify(data.get('turnstile', ''), hostname, 'signup', ip, request_id)
        delivery = 'pending' if email_opt else 'not_requested'
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            previous = self.submission('campaign_signups', site, request_id, fingerprint, db)
            if previous:
                return self.signup_result(campaign, request_id, previous['created_at'], json.loads(previous['data']))
            now = self.now()
            seq = db.execute('''INSERT INTO campaign_signups(site,request_id,fingerprint,data,created_at,email_delivery)
                VALUES(?,?,?,?,?,?)''', (site, request_id, fingerprint, json.dumps(record), now, delivery)).lastrowid
            contact_id, _, _, _ = merge_contact(db, record)
            link_signup(db, seq, contact_id)
            if email_opt:
                db.execute('''INSERT INTO campaign_confirmation_outbox(signup_seq,client_ip,ready_at)
                    VALUES(?,?,?)''', (seq, ip, now))
            if email:
                create_after = now + GHOST_CONFIRMATION_TTL if email_opt else now
                db.execute('''INSERT INTO campaign_member_outbox(signup_seq,address_digest,ready_at,create_after)
                    VALUES(?,?,?,?)''', (seq, self.address_digest(email), now, create_after))
        return self.signup_result(campaign, request_id, now, record)

    @staticmethod
    def complete_delivery(db, seq, state, now):
        db.execute('UPDATE campaign_signups SET email_delivery=? WHERE seq=?', (state, seq))
        db.execute('INSERT INTO campaign_delivery_events(signup_seq,email_delivery,updated_at) VALUES(?,?,?)',
                   (seq, state, now))
        db.execute('DELETE FROM campaign_confirmation_outbox WHERE signup_seq=?', (seq,))
        if state in ('submitted', 'unavailable'):
            db.execute('''UPDATE campaign_member_outbox SET create_after=?,ready_at=min(ready_at,?) WHERE signup_seq=?''',
                       (now + GHOST_CONFIRMATION_TTL, now, seq))

    def deliver_next(self):
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            now = self.now()
            job = db.execute('''SELECT o.*, s.data FROM campaign_confirmation_outbox o
                JOIN campaign_signups s ON s.seq=o.signup_seq
                WHERE o.ready_at<=? AND o.lease_until<=? ORDER BY o.signup_seq LIMIT 1''', (now, now)).fetchone()
            if not job:
                return False
            seq, attempts = job['signup_seq'], job['attempts']
            if job['lease_until']:
                # A worker may have sent the POST before stopping.
                self.complete_delivery(db, seq, 'unavailable', now)
                return True
            record = json.loads(job['data'])
            email = record['email']
            if not attempts:
                reserved = db.execute('''INSERT INTO campaign_address_cooldowns VALUES(?,?)
                    ON CONFLICT(digest) DO UPDATE SET expires=excluded.expires WHERE expires<=?''',
                                      (self.address_digest(email), now + RESEND_COOLDOWN, now))
                if not reserved.rowcount:
                    self.complete_delivery(db, seq, 'cooldown', now)
                    return True
            lease = now + DELIVERY_LEASE
            db.execute('UPDATE campaign_confirmation_outbox SET attempts=attempts+1,lease_until=? WHERE signup_seq=?',
                       (lease, seq))
        retry = False
        try:
            labels = list(dict.fromkeys([*record['labels'], language_label(record['locale'])]))
            self.members.confirm(email, record['name'], labels, job['client_ip'])
            state = 'submitted'
        except ConfirmationRetry:
            state = 'unavailable'
            retry = attempts < len(DELIVERY_RETRIES)
        except Exception:
            state = 'unavailable'
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            claimed = db.execute('SELECT lease_until FROM campaign_confirmation_outbox WHERE signup_seq=?', (seq,)).fetchone()
            if claimed and claimed['lease_until'] == lease:
                now = self.now()
                if retry:
                    db.execute('UPDATE campaign_confirmation_outbox SET ready_at=?,lease_until=0 WHERE signup_seq=?',
                               (now + DELIVERY_RETRIES[attempts], seq))
                else:
                    self.complete_delivery(db, seq, state, now)
        return True

    def sync_next_member(self):
        if self.ghost_admin is None:
            return False
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            now = self.now()
            job = db.execute('''SELECT o.*,s.data FROM campaign_member_outbox o
                JOIN campaign_signups s ON s.seq=o.signup_seq
                WHERE o.ready_at<=? AND NOT EXISTS (SELECT 1 FROM campaign_member_outbox WHERE lease_until>?)
                ORDER BY o.ready_at,o.signup_seq LIMIT 1''', (now, now)).fetchone()
            if not job:
                return False
            seq, lease = job['signup_seq'], now + DELIVERY_LEASE
            # Pre-creating a member makes Ghost treat the confirmation as sign-in and ignore the chosen newsletter.
            pending_confirmation = db.execute('''SELECT 1 FROM campaign_member_outbox o
                JOIN campaign_signups s ON s.seq=o.signup_seq
                WHERE o.address_digest=? AND (o.create_after>? OR s.email_delivery='pending') LIMIT 1''',
                                              (job['address_digest'], now)).fetchone()
            db.execute('UPDATE campaign_member_outbox SET lease_until=? WHERE signup_seq=?', (lease, seq))
        try:
            synced = self.ghost_admin.remember_campaign(json.loads(job['data']), allow_create=pending_confirmation is None)
        except Exception:
            logging.warning('Ghost campaign member sync failed. Retrying. Check the integration and staff member fields.')
            synced = False
        with self.store.db() as db:
            if synced:
                db.execute('DELETE FROM campaign_member_outbox WHERE signup_seq=? AND lease_until=?', (seq, lease))
            else:
                db.execute('''UPDATE campaign_member_outbox SET ready_at=?,lease_until=0
                    WHERE signup_seq=? AND lease_until=?''', (self.now() + MEMBER_RETRY, seq, lease))
        return True

    def signup_result(self, campaign, request_id, created, record):
        proof = None
        lifetime = campaign['proofTtl']
        if record['downloadLead'] and campaign['gate'] == 'contact' and self.now() < created + lifetime:
            proof = self.token('proof', lifetime, campaign['site'], campaign['consentVersion'], started=created,
                               identifier=self.digest('proof-id', campaign['site'], request_id)[:32])
        return dict(ok=True, email='confirmation_pending' if record['emailOptIn'] else 'stored' if record['email'] else 'not_provided',
                    phone='stored_unverified' if record['phone'] else 'not_provided', proof=proof)

    def submission(self, table, site, request_id, fingerprint, db=None):
        if db is None:
            with self.store.db() as connection:
                return self.submission(table, site, request_id, fingerprint, connection)
        row = db.execute(f'SELECT * FROM {table} WHERE site=? AND request_id=?', (site, request_id)).fetchone()
        if row and not hmac.compare_digest(row['fingerprint'], fingerprint):
            raise Invalid('This request ID was already used.', 409, 'request_id')
        return row

    def contact(self, campaign, data, hostname, ip):
        fields(data, {'name', 'email', 'message', 'locale', 'website', 'requestId', 'formToken'}, {'phone', 'turnstile'})
        self.check_form(campaign, data)
        number = campaign_text(data.get('phone', ''), 64)
        record = dict(name=campaign_text(data['name'], 191, True), email=campaign_email(data['email'], True),
                      message=campaign_text(data['message'], 4000, True, multiline=True), phone=phone(number) if number else '',
                      phoneVerified=False, locale=data['locale'])
        site, request_id = campaign['site'], data['requestId']
        fingerprint = self.message_fingerprint(record)
        if self.submission('campaign_messages', site, request_id, fingerprint):
            return {'ok': True}
        self.rate(site, 'contact', ip, 8)
        self.turnstile.verify(data.get('turnstile', ''), hostname, 'contact', ip, request_id)
        with self.store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if self.submission('campaign_messages', site, request_id, fingerprint, db):
                return {'ok': True}
            db.execute('INSERT INTO campaign_messages(site,request_id,fingerprint,data,created_at) VALUES(?,?,?,?,?)',
                       (site, request_id, fingerprint, json.dumps(record), self.now()))
        if self.contact_sink:
            self.contact_sink(site, request_id)
        return {'ok': True}

    def feed(self, path, query):
        table, collection = STAFF_FEEDS[path]
        values = parse_qs(query, keep_blank_values=True)
        after = values.get('after', ['0'])
        if len(after) != 1 or not re.fullmatch(r'[0-9]{1,18}', after[0]) or set(values) - {'after'}:
            raise Invalid('Use a valid feed cursor.', code='after')
        cursor = int(after[0])
        with self.store.db() as db:
            if path == DELIVERY_PATH:
                rows = db.execute('''SELECT d.*, s.site, s.request_id FROM campaign_delivery_events d
                    JOIN campaign_signups s ON s.seq=d.signup_seq WHERE d.seq>? ORDER BY d.seq LIMIT 100''', (cursor,))
                return {collection: [dict(seq=row['seq'], site=row['site'], requestId=row['request_id'],
                                          updatedAt=stamp(row['updated_at']), emailDelivery=row['email_delivery'])
                                     for row in rows]}
            projection = ('s.*,l.contact_id' if collection == 'signups' else 's.*')
            join = ('JOIN campaign_signup_contacts l ON l.signup_seq=s.seq' if collection == 'signups' else '')
            rows = db.execute(f"""SELECT {projection},q.status,q.reasons,q.suggestion,q.decision FROM {table} s
                {join} LEFT JOIN campaign_legacy_quality q ON q.id=s.request_id
                WHERE s.seq>? ORDER BY s.seq LIMIT 100""", (cursor,)).fetchall()
        response = []
        for row in rows:
            data = {**({'organization': ''} if collection == 'signups' else {}), **json.loads(row['data'])}
            if 'legacy' in data and row['status']:
                data['legacy'].update(quality=row['status'], reasons=list(json.loads(row['reasons'])),
                                      suggestedDomain=row['suggestion'], reviewDecision=row['decision'] or None)
            result = dict(seq=row['seq'], site=row['site'], requestId=row['request_id'],
                          createdAt=stamp(row['created_at']), data=data)
            if collection == 'signups':
                result.update(emailDelivery=row['email_delivery'], contactId=row['contact_id'])
            response.append(result)
        return {collection: response}

    def export(self, authorization, query):
        if not self.export_token:
            raise Invalid('Not found.', 404, 'not_found')
        if not hmac.compare_digest(authorization.encode(), b'Bearer ' + self.export_token):
            raise Invalid('Unauthorized.', 401, 'unauthorized')
        try:
            dates = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
        except ValueError:
            raise Invalid('Supply one from date and one to date.', code='dates') from None
        if set(dates) != {'from', 'to'} or any(len(values) != 1 for values in dates.values()):
            raise Invalid('Supply one from date and one to date.', code='dates')
        start, end = (strict_date(dates[key][0]) for key in ('from', 'to'))
        if not 0 <= (end - start).days < 31:
            raise Invalid('Choose an inclusive range of at most 31 days.', code='dates')
        last = min(end, day(self.now(), self.reporting_zone) - timedelta(days=1))
        days = {}
        if start <= last:
            end_at = datetime.combine(last + timedelta(days=1), clock_time.min, self.reporting_zone).timestamp()
            with self.store.db() as db:
                db.execute('BEGIN')
                periods = []
                for began, ended in db.execute('''SELECT started_at,covered_until FROM download_tracking_periods
                        WHERE covered_until>started_at AND started_at<? ORDER BY started_at''', (end_at,)):
                    if periods and began <= periods[-1][1]:
                        previous, covered = periods[-1]
                        periods[-1] = (previous, max(covered, ended))
                    else:
                        periods.append((began, ended))
                first_full_day = None
                for began, ended in periods:
                    full_day = day(began, self.reporting_zone)
                    if began > datetime.combine(full_day, clock_time.min, self.reporting_zone).timestamp():
                        full_day += timedelta(days=1)
                    if datetime.combine(full_day + timedelta(days=1), clock_time.min, self.reporting_zone).timestamp() <= ended:
                        first_full_day = full_day
                        break
                for offset in range((last - start).days + 1):
                    value = start + timedelta(days=offset)
                    began = datetime.combine(value, clock_time.min, self.reporting_zone).timestamp()
                    ended = datetime.combine(value + timedelta(days=1), clock_time.min, self.reporting_zone).timestamp()
                    if any(left <= began and ended <= right for left, right in periods):
                        days[value.isoformat()] = []
                for row in db.execute('SELECT * FROM ebook_downloads WHERE day BETWEEN ? AND ? ORDER BY day,book_id',
                                      (start.isoformat(), last.isoformat())):
                    if row['day'] in days:
                        days[row['day']].append(dict(id=row['book_id'], title=row['title'], count=row['count']))
                legacy_end = min(last, first_full_day - timedelta(days=1)) if first_full_day else last
                for row in db.execute('''SELECT * FROM legacy_ebook_requests WHERE day BETWEEN ? AND ?
                        ORDER BY day,book_id''', (start.isoformat(), legacy_end.isoformat())):
                    days.setdefault(row['day'], []).append(dict(id=row['book_id'], title=row['title'], count=row['count']))
        return dict(timeZone=self.reporting_zone.key, days=[dict(date=value, books=days[value]) for value in sorted(days)])
