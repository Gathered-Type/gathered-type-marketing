import concurrent.futures
from contextlib import closing
import http.client
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from service import INSTALLATION, Store, Invalid, phone, handler, gated_items, lead

def setUpModule():
    # These are public-install HTTP fixtures in both checkouts. Private
    # hostnames, registry data and proxy behavior have an independent fixture.
    global public_installation
    public_installation = patch.dict(INSTALLATION, namespace='gathered-type', phoneCallingCode='', locale='en',
                                     landingDomain='publication.example', contactProxy='proxy-host')
    public_installation.start()


def tearDownModule():
    public_installation.stop()


class ContestsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(str(Path(self.tmp.name)/'db.sqlite'), 'test-only-key-with-at-least-32-characters')
        self.c = self.store.save_contest(dict(slug='book-contest',title='Test contest',rulesUrl='https://publication.example/rules/',startsAt=int(time.time())-10,endsAt=int(time.time())+3600,enabled=True,version=0))
        with patch('service.time.time', return_value=time.time()-2):
            self.token = self.store.token('book-contest')
        self.data = dict(name='ឈ្មោះ Test',phone='+១ ២០២ ៥៥៥ ០១៤២',email='',locale='km',token=self.token,rulesAccepted=True)
    def tearDown(self):
        self.tmp.cleanup()
    def test_phone_formats_and_no_invented_country(self):
        for value in ['+12025550142', '+1 202-555-0142', '+១ ២០២ ៥៥៥ ០១៤២']:
            self.assertEqual(phone(value), '+12025550142')
        for value in ['2025550142', 'In store', '000000000', '+02025550142', '+1hello2025550142']:
            with self.assertRaises(Invalid): phone(value)
    def test_phone_only_duplicates_concurrent_and_do_not_overwrite(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.store.enter('book-contest',self.data,'network'),range(4)))
        self.store.enter('book-contest',{**self.data,'name':'Attacker changed name'},'network')
        with self.store.db() as db:
            rows=db.execute('SELECT * FROM entries').fetchall()
            self.assertEqual(len(rows),1)
            d=json.loads(rows[0]['data'])
            self.assertEqual(d['name'],self.data['name'])
            self.assertFalse(d['phoneVerified'])
            self.assertEqual(d['email'],'')
    def test_rules_expiry_closed_and_version_guards(self):
        for change in [{'rulesAccepted':False},{'token':'forged'},{'phone':''},{'email':'invalid'}]:
            with self.assertRaises(Invalid): self.store.enter('book-contest',{**self.data,**change},'network')
        with patch('service.time.time',return_value=time.time()+1000):
            with self.assertRaises(Invalid): self.store.enter('book-contest',self.data,'network')
        with self.assertRaises(Invalid): self.store.save_contest(self.c | {'version':0})
        self.store.save_contest(self.c | {'enabled':False})
        with self.assertRaises(Invalid): self.store.enter('book-contest',self.data,'network')
    def test_rate_limit_persists_across_reopen(self):
        for _ in range(30): self.store.enter('book-contest',self.data,'network')
        reopened=Store(self.store.path,self.store.key.decode())
        with self.assertRaises(Invalid) as result: reopened.enter('book-contest',self.data,'network')
        self.assertEqual(result.exception.status,429)
    def test_http_auth_origin_validation_and_private_entry_feed(self):
        server=ThreadingHTTPServer(('127.0.0.1',0),handler(self.store,'https://publication.example','http://ghost:2368'))
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        def request(method,path,data=None,headers=None):
            c=http.client.HTTPConnection('127.0.0.1',server.server_port)
            c.request(method,path,json.dumps(data) if data else None,headers or {})
            r=c.getresponse();body=r.read();c.close();return r.status,json.loads(body)
        try:
            self.assertEqual(request('GET','/admin/entries')[0],401)
            self.assertEqual(request('POST','/public/contests/book-contest/entries',self.data,{'Content-Type':'application/json','Origin':'https://evil.example'})[0],403)
            self.assertEqual(request('POST','/public/contests/book-contest/entries',self.data,{'Content-Type':'application/json','Origin':'https://book-contest.publication.example'})[0],503)
            self.store.enter('book-contest',self.data,'test')
            status,body=request('GET','/admin/entries?after=0',headers={'Authorization':'Bearer '+self.store.key.decode()})
            self.assertEqual(status,200);self.assertEqual(len(body['entries']),1)
            self.assertNotIn('phone',request('GET','/public/contests/book-contest')[1])
        finally:
            server.shutdown();server.server_close();thread.join()
    def test_shop_contact_idempotency_and_validation(self):
        source='39c9b8e4-a0f8-4364-814a-43144f330adf'
        for _ in range(2): self.store.save_contact(source,self.data)
        with self.store.db() as db: self.assertEqual(db.execute('SELECT count(*) FROM contacts').fetchone()[0],1)
        with self.assertRaises(Invalid): self.store.save_contact(source,{'name':'X','email':'','phone':''})
    def test_rules_changes_require_current_acceptance_and_language_survives_old_clients(self):
        updated=self.store.save_contest(self.c | {'rulesUrl':'https://example.test/new-rules','language':'en'})
        with self.assertRaises(Invalid) as result:
            self.store.enter('book-contest',self.data | {'rulesVersion':self.c['version']},'test')
        self.assertEqual(result.exception.code,'rules_changed')
        self.store.enter('book-contest',self.data | {'rulesVersion':updated['version']},'test')
        with self.store.db() as db:
            saved=json.loads(db.execute('SELECT data FROM entries').fetchone()[0])
        self.assertEqual(saved['rulesUrl'],updated['rulesUrl'])
        self.assertEqual(saved['rulesVersion'],updated['version'])
        legacy={k:v for k,v in updated.items() if k!='language'}
        self.assertEqual(self.store.save_contest(legacy)['language'],'en')
    def test_backup_restore_keeps_entries_and_rules(self):
        import sqlite3
        self.store.enter('book-contest',self.data,'backup-test')
        target=str(Path(self.tmp.name)/'backup.sqlite')
        with self.store.db() as source:
            with closing(sqlite3.connect(target)) as destination: source.backup(destination)
        restored=Store(target,self.store.key.decode())
        self.assertEqual(restored.contest('book-contest')['rulesUrl'],self.c['rulesUrl'])
        with restored.db() as db: self.assertEqual(db.execute('SELECT count(*) FROM entries').fetchone()[0],1)

if __name__=='__main__': unittest.main()


class FakeGhost:
    def __init__(self, items):
        self.items, self.members = items, []
    def gated(self, slug):
        return self.items
    def remember(self, slug, d):
        self.members.append((slug, d))

def cta(url, visible_to_visitors, title='PDF'):
    return {'type': 'call-to-action', 'buttonUrl': url, 'buttonText': 'Get it',
            'textValue': f'<p><strong>{title}</strong></p><p>Detail</p>',
            'visibility': {'web': {'nonMember': visible_to_visitors, 'memberSegment': 'status:free,status:-free'}}}

class DownloadsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(str(Path(self.tmp.name)/'db.sqlite'), 'test-only-key-with-at-least-32-characters')
        self.ghost = FakeGhost([{'kind': 'pdf', 'title': 'PDF', 'label': 'Get it', 'url': 'https://x.test/book.pdf'}])
        with patch('service.time.time', return_value=time.time()-2):
            self.token = self.store.token('book', 'download:')
    def tearDown(self):
        self.tmp.cleanup()
    def test_only_members_only_cta_links_are_gated(self):
        lexical = json.dumps({'root': {'children': [
            cta('https://x.test/public.pdf', True), cta('https://x.test/secret.pdf', False, 'ក PDF'),
            cta('https://x.test/a.mp3', False, 'Audio'), cta('https://shop.test/listen-page/', False, 'សៀវភៅជាសំឡេង'),
            cta('javascript:alert(1)', False),
            {'type': 'button', 'buttonUrl': 'https://x.test/b.pdf', 'visibility': {'web': {'nonMember': False}}}]}})
        items = gated_items(lexical)
        self.assertEqual([(i['kind'], i['url'], i['title']) for i in items],
                         [('pdf', 'https://x.test/secret.pdf', 'ក PDF'), ('audio', 'https://x.test/a.mp3', 'Audio'),
                          ('audio', 'https://shop.test/listen-page/', 'សៀវភៅជាសំឡេង')])
    def test_email_or_phone_required_and_no_invented_values(self):
        with self.assertRaises(Invalid): lead({})
        with self.assertRaises(Invalid): lead({'email': 'nope'})
        d = lead({'phone': '+1 202 555 0142'})
        self.assertEqual((d['phone'], d['email'], d['wantsUpdates'], d['phoneVerified']), ('+12025550142', '', False, False))
    def test_email_lead_becomes_member_phone_lead_stays_local(self):
        r = self.store.download('book', {'email': 'Reader@Example.com', 'token': self.token, 'wantsUpdates': True}, 'n', self.ghost)
        self.assertEqual(r['items'][0]['url'], 'https://x.test/book.pdf')
        self.store.download('book', {'phone': '+12025550142', 'token': self.token}, 'n', self.ghost)
        self.assertEqual([(s, d['email'], d['wantsUpdates']) for s, d in self.ghost.members], [('book', 'reader@example.com', True)])
        with self.store.db() as db:
            rows = {r['contact']: r['ghost'] for r in db.execute('SELECT * FROM leads')}
        self.assertEqual(rows, {'reader@example.com': 'member', '+12025550142': 'not-applicable'})
    def test_repeat_requests_keep_one_lead_and_honeypot_reveals_nothing(self):
        for _ in range(3):
            self.store.download('book', {'email': 'reader@example.invalid', 'token': self.token}, 'n', self.ghost)
        self.assertEqual(self.store.download('book', {'email': 'alternate@example.invalid', 'website': 'x', 'token': self.token}, 'n', self.ghost)['items'], [])
        with self.store.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM leads').fetchone()[0], 1)
    def test_tokens_are_purpose_bound_and_ghost_failure_keeps_lead(self):
        with patch('service.time.time', return_value=time.time()-2):
            contest_token = self.store.token('book')
        with self.assertRaises(Invalid): self.store.download('book', {'email': 'reader@example.invalid', 'token': contest_token}, 'n', self.ghost)
        broken = FakeGhost(self.ghost.items)
        broken.remember = lambda *a: (_ for _ in ()).throw(OSError('down'))
        self.assertTrue(self.store.download('book', {'email': 'reader@example.invalid', 'token': self.token}, 'n', broken)['ok'])
        with self.store.db() as db:
            self.assertEqual(db.execute('SELECT ghost FROM leads').fetchone()[0], 'pending')
    def test_http_gate_hides_links_until_submitted(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler(self.store, 'https://publication.example', 'http://ghost:2368', self.ghost))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        def request(method, path, data=None, headers=None):
            c = http.client.HTTPConnection('127.0.0.1', server.server_port)
            c.request(method, path, json.dumps(data) if data else None, headers or {})
            r = c.getresponse(); body = r.read(); c.close(); return r.status, json.loads(body)
        try:
            status, meta = request('GET', '/public/downloads/book')
            self.assertEqual((status, meta['kinds']), (200, ['pdf']))
            self.assertNotIn('book.pdf', json.dumps(meta))
            post = {'Content-Type': 'application/json', 'Origin': 'https://evil.test'}
            self.assertEqual(request('POST', '/public/downloads/book/requests', {'email': 'reader@example.invalid', 'token': self.token}, post)[0], 403)
            post['Origin'] = 'https://book.publication.example'
            status, body = request('POST', '/public/downloads/book/requests', {'email': 'reader@example.invalid', 'token': self.token}, post)
            self.assertEqual((status, body['items'][0]['url']), (200, 'https://x.test/book.pdf'))
            self.assertEqual(request('GET', '/admin/leads')[0], 401)
            status, feed = request('GET', '/admin/leads', headers={'Authorization': 'Bearer test-only-key-with-at-least-32-characters'})
            self.assertEqual((status, feed['leads'][0]['contact']), (200, 'reader@example.invalid'))
        finally:
            server.shutdown(); server.server_close()
