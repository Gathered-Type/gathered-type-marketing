import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createShopCatalog} from '../shop-books.mjs';
import {createStudioServer} from '../server.mjs';
import {validate} from '../mockups/service.mjs';
import {mockupScenes, physicalBook, thicknessRatio, BINDINGS} from '../mockups/physical.mjs';
let shop, ghost, studio, base, catalog, seen;
const key='test-only-shop-key-with-32-characters';
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return `http://127.0.0.1:${s.address().port}`;};
before(async()=>{
  shop=http.createServer((req,res)=>{
    seen={url:req.url, auth:req.headers.authorization, cookie:req.headers.cookie};
    if (req.url.includes('redirect')) {res.writeHead(302,{location:'http://evil.test'});return res.end();}
    res.setHeader('content-type', req.url.includes('image=')?'image/jpeg':'application/json');
    res.end(req.url.includes('image=')?Buffer.from([255,216,255]):JSON.stringify({books:[{id:'one',title:{km:'សៀវភៅ'}}],more:true}));
  });
  ghost=http.createServer((req,res)=>{res.writeHead(req.headers.cookie==='staff=yes'?200:401,{'content-type':'application/json'});res.end('{}');});
  catalog=createShopCatalog({origin:await listen(shop),key});
  studio=createStudioServer({origin:await listen(ghost),shopCatalog:catalog}); base=await listen(studio);
});
after(()=>{for(const s of [shop,ghost,studio]){s.closeAllConnections();s.close();}});
test('catalog stays behind the staff session and sends its secret only to the fixed shop endpoint',async()=>{
  const path=base+'/admin/gathered-type/landing/shop-books?q=church&offset=20&key=bad&url=http://evil.test';
  assert.equal((await fetch(path)).status,401);
  const response=await fetch(path,{headers:{cookie:'staff=yes'}});
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal((await response.json()).books[0].id,'one');
  assert.equal(seen.auth,`Bearer ${key}`);assert.equal(seen.cookie,undefined);
  assert.equal(seen.url,'/marketing-api/books?q=church&offset=20');
  const image=await fetch(base+'/ghost/gathered-type/landing/shop-books?id=one&image=0',{headers:{cookie:'staff=yes'}});
  assert.equal(image.headers.get('content-type'),'image/jpeg');assert.equal((await image.arrayBuffer()).byteLength,3);
});
test('catalog refuses insecure origins, missing secrets and redirects',async()=>{
  for(const origin of ['http://shop.test','https://user:pass@shop.test','https://shop.test/path','not a URL'])
    assert.equal(createShopCatalog({origin,key}).enabled,false);
  assert.equal(createShopCatalog({origin:'https://shop.test',key:''}).enabled,false);
  await assert.rejects(catalog.get(new URLSearchParams({q:'redirect'})),/not responding/);
});
test('all bindings grow with page count, rigid boards add thickness, and artwork takes precedence',()=>{
  for(const binding of BINDINGS){
    assert.equal(physicalBook({binding,pageCount:32}).binding,binding);
    assert(thicknessRatio({binding,pageCount:32}) < thicknessRatio({binding,pageCount:500}));
  }
  assert(thicknessRatio({binding:'hardcover',pageCount:32}) > thicknessRatio({pageCount:32}));
  assert.equal(thicknessRatio({binding:'cloth',pageCount:500,spineRatio:.04}),.04);
  for(const pageCount of [0,-1,1.1,10001,'32',NaN]) assert.throws(()=>physicalBook({pageCount}));
  assert.throws(()=>physicalBook({binding:'unknown'}));
  assert.equal(physicalBook().binding,'paperback');
});

test('renderer validates physical metadata before starting Chromium',()=>{
  const cover='data:image/png;base64,AA==';
  assert.equal(validate({cover,binding:'magazine',pageCount:64}).binding,'magazine');
  assert.equal(validate({cover}).pageCount,null);
  assert.throws(()=>validate({cover,binding:'unknown'}),/binding/);
  assert.throws(()=>validate({cover,pageCount:1.5}),/whole page count/);
});

test('campaign mockup names are stable and stacks require a print edition',()=>{
  const withPrint=mockupScenes().map(([,name])=>name);
  const digital=mockupScenes(false).map(([,name])=>name);
  assert.deepEqual(withPrint.slice(-5),['launch-book','launch-stack','launch-tablet','story-pair','story-book']);
  assert.equal(new Set(withPrint).size,withPrint.length);
  assert.deepEqual(withPrint.filter(name=>!digital.includes(name)),['stack','launch-stack']);
});
