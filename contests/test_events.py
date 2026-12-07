import concurrent.futures
import http.client
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from service import Store, Invalid, Ghost, handler

class EventTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(str(Path(self.tmp.name)/'events.sqlite'), 'test-only-key-with-at-least-32-characters')
        now = int(time.time())
        self.event = self.store.save_event(dict(slug='reading-event', title='ការអាន', location='Example Library',
            timezone='UTC', startsAt=now+1800, endsAt=now+3600, opensAt=now-100,
            closesAt=now+1800, capacity=2, enabled=True, version=0))
        with patch('service.time.time', return_value=now-2):
            self.token = self.store.token('reading-event','event:')
        self.data = dict(name='អ្នកអាន', phone='+12025550142', email='reader@example.test', locale='km', token=self.token)

    def tearDown(self):
        self.tmp.cleanup()

    def test_existing_email_and_phone_match_without_writes_or_subscription_changes(self):
        source='39c9b8e4-a0f8-4364-814a-43144f330adf'
        self.store.save_contact(source, self.data)
        ghost=Ghost('http://example.test','a'*24+':'+'b'*64,'publication.example')
        calls=[]
        def request(method,path,data=None):
            calls.append((method,path,data))
            return {'members':[{'id':'existing-unsubscribed-member'}]}
        ghost.request=request
        self.assertEqual(self.store.register('reading-event',self.data,'test',ghost),{'ok':True})
        self.assertEqual(len(calls),1)
        self.assertEqual(calls[0][0],'GET')
        with self.store.db() as db:
            row=json.loads(db.execute('SELECT data FROM registrations').fetchone()[0])
        self.assertEqual(row['memberId'],'existing-unsubscribed-member')
        self.assertEqual(row['knownContactIds'],[source])
        self.assertFalse(row['subscriptionChanged'])
        self.assertFalse(row['emailVerified'])
        self.assertFalse(row['phoneVerified'])

    def test_duplicates_and_shared_identity_never_overwrite_or_take_another_place(self):
        self.store.register('reading-event',self.data,'one')
        self.store.register('reading-event',self.data|{'name':'Changed','phone':'+12025550123'},'two')
        self.store.register('reading-event',self.data|{'email':'other@example.test','phone':'+12025550142'},'three')
        with self.store.db() as db:
            rows=db.execute('SELECT data FROM registrations').fetchall()
        self.assertEqual(len(rows),1)
        self.assertEqual(json.loads(rows[0][0])['name'],self.data['name'])

    def test_capacity_is_atomic_and_existing_signup_can_retry_when_full(self):
        def enter(i):
            try:
                return self.store.register('reading-event',self.data|{'email':f'reader{i}@example.test','phone':''},f'network{i}')
            except Invalid as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results=list(pool.map(enter,range(6)))
        self.assertEqual(sum(x=={'ok':True} for x in results),2)
        self.assertEqual(results.count(409),4)
        self.assertEqual(self.store.event('reading-event')['registrations'],2)
        with self.store.db() as db:
            existing=json.loads(db.execute('SELECT data FROM registrations LIMIT 1').fetchone()[0])
        self.assertEqual(self.store.register('reading-event',existing|{'token':self.token},'retry'),{'ok':True})

    def test_closed_paused_invalid_and_cross_purpose_tokens(self):
        for change in ({'token':self.store.token('reading-event','download:')},{'email':'','phone':''},{'name':''}):
            with self.assertRaises(Invalid):self.store.register('reading-event',self.data|change,'test')
        with patch('service.time.time',return_value=time.time()+1000):
            with self.assertRaises(Invalid):self.store.register('reading-event',self.data,'test')
        self.store.save_event(self.event|{'enabled':False})
        with self.assertRaises(Invalid):self.store.register('reading-event',self.data,'test')
        with self.assertRaises(Invalid):self.store.save_event(self.event|{'version':0})
        with self.assertRaises(Invalid):self.store.save_event(self.event|{'timezone':'Bad/Timezone'})

    def test_loaded_language_pack_is_accepted_and_recorded(self):
        with self.assertRaises(Invalid):
            self.store.save_event(self.event | {'language': 'unsupported'})
        saved = self.store.save_event(self.event | {'language': 'es'})
        self.assertEqual(saved['language'], 'es')
        with self.assertRaises(Invalid):
            self.store.register('reading-event', self.data | {'locale': ['es']}, 'test')
        self.store.register('reading-event', self.data | {'locale': 'es'}, 'test')
        with self.store.db() as db:
            registration = json.loads(db.execute('SELECT data FROM registrations').fetchone()[0])
        self.assertEqual(registration['locale'], 'es')

    def test_lookup_outage_still_records_rsvp_and_phone_only_never_invents_email(self):
        class Offline:
            def match_member(self,email):raise OSError('offline')
        self.store.register('reading-event',self.data,'one',Offline())
        self.store.register('reading-event',self.data|{'phone':'+12025550123','email':''},'two',Offline())
        with self.store.db() as db:
            rows=[json.loads(r[0]) for r in db.execute('SELECT data FROM registrations ORDER BY seq')]
        self.assertEqual(rows[0]['memberMatch'],'unavailable')
        self.assertEqual(rows[1]['email'],'')
        self.assertEqual(rows[1]['memberMatch'],'not-applicable')

    def test_http_public_responses_do_not_reveal_contacts_and_unpublished_pages_reject_signup(self):
        self.store.register('reading-event',self.data,'one')
        server=ThreadingHTTPServer(('127.0.0.1',0),handler(self.store,'https://marketing.orchard.test','http://127.0.0.1:1', landing_domain='orchard.test'))
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        def request(method,path,data=None,headers=None):
            c=http.client.HTTPConnection('127.0.0.1',server.server_port)
            c.request(method,path,json.dumps(data) if data else None,headers or {})
            r=c.getresponse();body=r.read();c.close();return r.status,json.loads(body)
        try:
            status,public=request('GET','/public/events/reading-event')
            self.assertEqual(status,200)
            for term in ['reader@example.test','+12025550142','memberId','knownContactIds']:
                self.assertNotIn(term,json.dumps(public))
            self.assertEqual(request('GET','/admin/registrations?event=reading-event')[0],401)
            headers={'Origin':'https://evil.example','Content-Type':'application/json'}
            self.assertEqual(request('POST','/public/events/reading-event/registrations',self.data,headers)[0],403)
            headers['Origin']='https://reading-event.publication.example'
            self.assertEqual(request('POST','/public/events/reading-event/registrations',self.data,headers)[0],403)
            headers['Origin']='https://reading-event.orchard.test'
            self.assertEqual(request('POST','/public/events/reading-event/registrations',self.data,headers)[0],503)
            status,private=request('GET','/admin/registrations?event=reading-event',headers={'Authorization':'Bearer '+self.store.key.decode()})
            self.assertEqual(status,200);self.assertEqual(len(private['registrations']),1)
        finally:
            server.shutdown();server.server_close();thread.join()

if __name__=='__main__':unittest.main()
