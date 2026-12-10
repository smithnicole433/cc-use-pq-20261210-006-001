import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { brotliDecompressSync } from 'node:zlib';
import { server } from '../server.js';
import { openJournal } from '../journal/store.js';

const apps = {
  primary: { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
    first: '2027-11', term: 24, amount: 12000000 },
  alternative: { county: 'field', product: 'seasonal', policy: 'reopen', use: 'upgrade',
    first: '2027-11', term: 24, amount: 12000000 },
};

async function start(t) {
  const folder = await mkdtemp(join(tmpdir(), 'county-round-http-'));
  await mkdir(join(folder, 'assets'));
  const script = '// ' + '测算台快速比选压缩占位内容 '.repeat(120) + '\nexport {};\n';
  await writeFile(join(folder, 'assets', 'main-123abc.js'), script);
  await writeFile(join(folder, 'index.html'), '<title>县域门店融资测算台</title>');
  const store = openJournal(join(folder, 'state.sqlite3'), () => new Date('2026-12-10T10:00:00.000Z'));
  const service = server(store, folder);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    store.close();
    await rm(folder, { recursive: true, force: true });
  });
  const address = 'http://127.0.0.1:' + service.address().port;
  const post = (path, data) => fetch(address + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  return { address, post, script };
}

function rawGet(address, path, acceptEncoding) {
  return new Promise((resolve, reject) => {
    const request = http.get(address + path, { headers: { 'Accept-Encoding': acceptEncoding } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
  });
}

test('快速轮次接口贯通卡片、明细、核对、回款试算与按原条件预留', async t => {
  const { post } = await start(t);
  const round = await (await post('round', apps)).json();
  assert.match(round.round, /^rnd-[a-f0-9]{32}$/);
  assert.equal(round.primary.total.offset, 194040);
  assert.equal(round.alternative.total.offset, 203832);

  const detail = await (await post('round-detail', { round: round.round, slot: 0 })).json();
  assert.equal(detail.months.length, 24);
  assert.equal(detail.check.status, 'same');
  assert.equal(detail.months[0].month, '2027-11');

  const check = await (await post('round-check', { round: round.round })).json();
  assert.equal(check.slots.length, 2);
  assert.equal(check.slots[1].changes.length, 0);

  const cash = await (await post('round-cash', { round: round.round, slot: 0,
    scenario: { cash: 0, sales: 4800000, expense: 3500000, lowSales: 3100000, lowMonths: [1, 2] } })).json();
  assert.equal(cash.case.withSubsidy.months.length, 24);
  assert.equal(cash.case.without.months.length, 24);

  const payload = { request: 'round-http-agreed-1', data: { round: round.round, slot: 0,
    merchant: '田港山塘门店', operator: '何工' } };
  const held = await post('reserve-agreed', payload);
  assert.equal(held.status, 201);
  const receipt = await held.json();
  assert.equal(receipt.result.id, 1);
  assert.equal(receipt.result.status, 'reserved');
  assert.equal(receipt.result.agreement.basis, 'round-agreed');
  assert.equal(receipt.result.flow.months[17].month, '2029-04');
  assert.equal(receipt.result.flow.months[17].offset, 5880);

  const replay = await post('reserve-agreed', payload);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ...receipt, replayed: true });

  const missing = await post('round-detail', { round: 'rnd-deadbeefdeadbeefdeadbeefdeadbeef', slot: 0 });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'round');
});

test('静态脚本与 JSON 按 Accept-Encoding 压缩，旧 /api/compare 形态不变', async t => {
  const { address, post, script } = await start(t);
  const br = await rawGet(address, '/assets/main-123abc.js', 'br');
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(brotliDecompressSync(br.body).toString('utf8'), script);
  const plain = await rawGet(address, '/assets/main-123abc.js', 'identity');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString('utf8'), script);

  const compared = await post('compare', apps);
  assert.equal(compared.status, 200);
  const data = await compared.json();
  assert.ok(data.primary.flow.months.length === 24);
  assert.ok(data.difference);
  const encoded = await rawGet(address, '/api/directory', 'gzip');
  assert.equal(encoded.status, 200);
  assert.equal(encoded.headers['content-encoding'], 'gzip');
});
