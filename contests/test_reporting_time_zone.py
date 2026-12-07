"""The pre-upgrade aggregate ledger has date buckets without time zone metadata."""

from datetime import datetime
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from campaigns import Campaigns, REPORTING_ZONE_SETTING
from installation import INSTALLATION
from service import Store

TOKEN = 'fictional-report-export-token-only'
OLD_ZONE = 'Etc/GMT-5'


def epoch(text):
    return datetime.fromisoformat(text + '+00:00').timestamp()


class ReportingTimeZoneTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.store = Store(str(Path(scratch.name) / 'contacts.sqlite'), 'fictional-connector-key-for-testing')
        environment = patch.dict(os.environ)
        self.env = environment.start()
        self.addCleanup(environment.stop)
        self.env.pop(REPORTING_ZONE_SETTING, None)
        installation = patch.dict(INSTALLATION, private=False, timeZone='UTC')
        installation.start()
        self.addCleanup(installation.stop)

    def start(self):
        return Campaigns(self.store, {}, None, export_token=TOKEN, clock=lambda: epoch('2028-04-04T00:00:00'))

    def old_ledger(self, coverage_end):
        with self.store.db() as db:
            db.executescript('''
                CREATE TABLE ebook_downloads (
                    day TEXT NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, count INTEGER NOT NULL,
                    PRIMARY KEY(day, book_id));
                CREATE TABLE download_tracking_periods (
                    id INTEGER PRIMARY KEY, started_at REAL NOT NULL, covered_until REAL NOT NULL);
            ''')
            db.execute('INSERT INTO download_tracking_periods VALUES(1,?,?)',
                       (epoch('2028-04-01T19:00:00'), epoch(coverage_end)))
            db.execute("INSERT INTO ebook_downloads VALUES('2028-04-02','fixture','Fixture Book',1)")

    def report(self, service, first='2028-04-02', last='2028-04-02'):
        return service.export('Bearer ' + TOKEN, f'from={first}&to={last}')

    def test_upgrade_preserves_old_bucket_and_coverage(self):
        self.old_ledger('2028-04-02T19:00:00')
        with self.assertRaisesRegex(ValueError, 'Existing download history.*no time zone recorded'):
            self.start()
        self.env[REPORTING_ZONE_SETTING] = OLD_ZONE
        expected = {'timeZone': OLD_ZONE, 'days': [
            {'date': '2028-04-02', 'books': [{'id': 'fixture', 'title': 'Fixture Book', 'count': 1}]}]}
        self.assertEqual(self.report(self.start()), expected)
        self.assertEqual(self.report(self.start(), first='2028-04-01', last='2028-04-03'), expected)
        self.env[REPORTING_ZONE_SETTING] = 'UTC'
        with self.assertRaisesRegex(ValueError, f'records "{OLD_ZONE}".*resolved to "UTC".*must be identical'):
            self.start()
        self.env[REPORTING_ZONE_SETTING] = OLD_ZONE
        self.assertEqual(self.report(self.start()), expected)

    def test_new_download_uses_the_adopted_zone(self):
        self.old_ledger('2028-04-02T19:00:00')
        self.env[REPORTING_ZONE_SETTING] = OLD_ZONE
        campaign = {'site': 'fictional', 'gate': 'open'}
        asset = {'id': 'file', 'kind': 'ebook', 'owner': 'companion',
                 'url': 'https://example.org/file', 'bookId': 'new', 'title': 'Another Fixture'}
        service = Campaigns(self.store, {}, None, clock=lambda: epoch('2028-04-01T20:00:00'))
        data, _ = service.intent(campaign, asset, '192.0.2.1')
        service.redeem(campaign, asset, data | {'website': ''}, 'example.org', '192.0.2.1')
        self.assertEqual(self.report(self.start())['days'][0]['books'][-1],
                         {'id': 'new', 'title': 'Another Fixture', 'count': 1})
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT day FROM ebook_downloads WHERE book_id='new'").fetchone()[0],
                             '2028-04-02')

    def test_fresh_ledger_uses_utc_and_requires_a_valid_zone(self):
        self.env[REPORTING_ZONE_SETTING] = 'Invalid/Example'
        with self.assertRaisesRegex(ValueError, 'valid IANA time zone'):
            self.start()
        self.env.pop(REPORTING_ZONE_SETTING)
        self.assertEqual(self.report(self.start()), {'timeZone': 'UTC', 'days': []})
        self.env[REPORTING_ZONE_SETTING] = 'Etc/UTC'
        with self.assertRaisesRegex(ValueError, 'records "UTC".*resolved to "Etc/UTC".*must be identical'):
            self.start()

    def test_import_only_history_also_requires_the_prior_zone(self):
        with self.store.db() as db:
            db.executescript('''
                CREATE TABLE legacy_ebook_requests (
                    day TEXT NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, count INTEGER NOT NULL,
                    PRIMARY KEY(day, book_id));
                INSERT INTO legacy_ebook_requests VALUES('2028-04-02','archive','Fixture Archive',2);
            ''')
        with self.assertRaisesRegex(ValueError, 'Existing download history'):
            self.start()
        self.env[REPORTING_ZONE_SETTING] = OLD_ZONE
        self.assertEqual(self.report(self.start()), {'timeZone': OLD_ZONE, 'days': [
            {'date': '2028-04-02', 'books': [{'id': 'archive', 'title': 'Fixture Archive', 'count': 2}]}]})
