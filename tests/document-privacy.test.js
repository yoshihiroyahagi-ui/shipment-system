import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const secret = 'SENTINEL_TOKEN_PERSONAL_ADDRESS';
const section = source.slice(source.indexOf("app.post('/api/doc-token'"), source.indexOf("app.get('/api/admin/charge-master'"));
for (const route of ['/api/doc-token', '/doc/:docType', '/doc/:docType/pdf']) {
  test(`${route}: injected private error is absent from logs and response`, async () => {
    const routes = new Map(), logs = [];
    const fail = () => { throw new Error(secret); };
    const context = { app: { post: (p,h)=>routes.set(p,h), get: (p,h)=>routes.set(p,h) }, console: {error: (...x)=>logs.push(x), log: (...x)=>logs.push(x)}, crypto: {randomBytes: fail}, supabase: {from:fail}, puppeteer:{launch:fail}, URLSearchParams };
    vm.runInNewContext(section, context);
    let status, body;
    const res = {status(n){status=n;return this;},send(x){body=x;return this;},json(x){body=x;return this;}};
    await routes.get(route)({body:{shipment_id:'s',doc_type:'an'},params:{docType:'an'},query:{shipment_id:'s',token:secret},protocol:'https',get:()=> 'local.invalid'},res);
    assert.equal(status,500);
    assert.ok(!JSON.stringify({body,logs}).includes(secret));
    assert.ok(!JSON.stringify(body).includes('stack'));
  });
}
test('HTTP logger never reads URL, header, query or body values',()=>{
  const start=source.indexOf('app.use((req, res, next) => {');
  const end=source.indexOf('\n});',start)+4;
  const logs=[];let handler;
  vm.runInNewContext(source.slice(start,end),{app:{use:h=>handler=h},console:{log:(...x)=>logs.push(x)}});
  handler({method:'GET',originalUrl:secret,headers:{host:secret},query:{token:secret},body:{name:secret}}, {}, ()=>{});
  assert.ok(!JSON.stringify(logs).includes(secret));
});
test('document paths have no payload console logging',()=>{
  assert.ok(!/console\.log/.test(section));
  for(const file of ['anRenderer.js','totalInvoiceRenderer.js']) assert.ok(!/console\.log/.test(fs.readFileSync(new URL(`../renderers/${file}`,import.meta.url),'utf8')));
});
