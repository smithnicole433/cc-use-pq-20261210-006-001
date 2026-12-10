import assert from 'node:assert/strict';
import test from 'node:test';
import { openJournal } from '../journal/store.js';
import { quote } from '../settlement/subsidy.js';
import { RoundBook } from '../settlement/rounds.js';
import { projectMonths } from './helpers.js';

const clock = () => new Date('2026-12-10T10:00:00.000Z');
const apps = {
  primary: { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
    first: '2027-11', term: 24, amount: 12000000 },
  alternative: { county: 'field', product: 'seasonal', policy: 'reopen', use: 'upgrade',
    first: '2027-11', term: 24, amount: 12000000 },
};
const competitorApp = { county: 'field', product: 'bridge', policy: 'reopen', use: 'upgrade',
  first: '2028-10', term: 12, amount: 6500000 };

function reserveCurrent(store, request, app, merchant = '竞争门店') {
  const preview = quote(store.snapshot(), app);
  return store.perform('reserve', request, { application: preview.flow.app, stamp: preview.stamp,
    merchant, operator: '林工' });
}

test('快速轮次卡片只回摘要，逐期明细回到同一轮且初始两份均可兑现', () => {
  const store = openJournal(':memory:', clock);
  const rounds = new RoundBook(clock);
  const card = rounds.open(store.snapshot(), apps);
  assert.match(card.round, /^rnd-[a-f0-9]{32}$/);
  assert.equal(card.primary.total.offset, 194040);
  assert.equal(card.alternative.total.offset, 203832);
  assert.equal(card.primary.tight.month, '2027-11');
  assert.equal(card.alternative.tight.month, '2028-10');
  assert.ok(card.primary.total.cost < card.alternative.total.cost);
  const wire = JSON.stringify(card);
  assert.ok(Buffer.byteLength(wire) < 2048, '卡片响应应保持轻量，实际 ' + Buffer.byteLength(wire));
  const d0 = rounds.detail(store.snapshot(), { round: card.round, slot: 0 });
  const d1 = rounds.detail(store.snapshot(), { round: card.round, slot: 1 });
  assert.equal(d0.months.length, 24);
  assert.equal(d1.months.length, 24);
  assert.equal(d0.check.status, 'same');
  assert.equal(d1.check.status, 'same');
  assert.throws(() => rounds.detail(store.snapshot(), { round: 'rnd-' + 'a'.repeat(32), slot: 0 }),
    { code: 'round', status: 404 });
  store.close();
});

test('同县竞争占用后只标记真正变化的方案，并指出无法兑现的具体期次', () => {
  const store = openJournal(':memory:', clock);
  const rounds = new RoundBook(clock);
  const card = rounds.open(store.snapshot(), apps);
  reserveCurrent(store, 'store-conflict-bridge-01', competitorApp, '田港邻店茶货铺');

  const check = rounds.check(store.snapshot(), { round: card.round });
  assert.equal(check.slots[0].status, 'same');
  assert.equal(check.slots[0].canHonorAgreed, true);
  assert.equal(check.slots[0].current.periods, 24);
  assert.equal(check.slots[0].agreedFingerprint, check.slots[0].currentFingerprint);
  assert.equal(check.slots[1].status, 'changed');
  assert.equal(check.slots[1].canHonorAgreed, false);
  assert.equal(check.slots[1].changes.length, 1);
  const change = check.slots[1].changes[0];
  assert.equal(change.month, '2029-04');
  assert.equal(change.agreed.offset, 8269);
  assert.equal(change.current.offset, 2377);
  assert.equal(change.current.reason, 'pool');
  const detail = rounds.detail(store.snapshot(), { round: card.round, slot: 1 });
  assert.equal(detail.months[17].month, '2029-04');
  assert.equal(detail.months[17].offset, 8269, '明细必须保留卡片发出时的原条件');
  assert.equal(detail.check.changes[0].month, '2029-04');

  const cash = rounds.cash(store.snapshot(), { round: card.round, slot: 0,
    scenario: { cash: 0, sales: 4800000, expense: 3500000, lowSales: 3100000, lowMonths: [1, 2] } });
  assert.equal(cash.case.withSubsidy.months.length, 24);
  assert.equal(cash.check.status, 'same');
  store.close();
});

test('仍可兑现的方案按轮次原条件办结，凭据逐期固化同意的金额与贴息依据', () => {
  const store = openJournal(':memory:', clock);
  const rounds = new RoundBook(clock);
  const card = rounds.open(store.snapshot(), apps);
  reserveCurrent(store, 'store-conflict-bridge-02', competitorApp, '田港邻店茶货铺');
  const agreed = rounds.detail(store.snapshot(), { round: card.round, slot: 0 });

  const receipt = store.perform('reserve-agreed', 'store-agreed-primary-01',
    { round: card.round, slot: 0, merchant: '田港山塘门店', operator: '何工' }, { rounds });
  assert.equal(receipt.status, undefined);
  assert.equal(receipt.result.id, 2);
  assert.equal(receipt.result.status, 'reserved');
  assert.equal(receipt.result.agreement.basis, 'round-agreed');
  assert.deepEqual(projectMonths(receipt.result), projectMonths(agreed));
  const stored = store.snapshot().quotes[1];
  assert.deepEqual(projectMonths(stored), projectMonths(agreed));
  assert.equal(stored.certificate, receipt.result.certificate);

  const settled = store.perform('conclude', 'store-agreed-confirm-01', {
    id: 2, certificate: stored.certificate, status: 'confirmed', operator: '卫工', note: '核对当时条件后确认',
  });
  assert.equal(settled.result.status, 'confirmed');
  store.close();
});

test('竞争先占走剩余年度额度时，按原条件办理返回 409 且不产生预留', () => {
  const store = openJournal(':memory:', clock);
  const rounds = new RoundBook(clock);
  const card = rounds.open(store.snapshot(), apps);
  reserveCurrent(store, 'store-conflict-bridge-03', competitorApp, '田港邻店茶货铺');
  // 再用最新条件把仍可兑现的主方案本身预留掉，2029 池只剩 1380 分
  reserveCurrent(store, 'store-legacy-primary-01', apps.primary, '另一家主方案门店');
  assert.equal(store.snapshot().quotes.length, 2);
  assert.throws(() => store.perform('reserve-agreed', 'store-agreed-blocked-1',
    { round: card.round, slot: 0, merchant: '田港山塘门店', operator: '何工' }, { rounds }),
    error => error.code === 'stale' && error.status === 409 && /无法全部兑现/.test(error.message));
  assert.equal(store.snapshot().quotes.length, 2);
  store.close();
});

test('按原条件办理复用办理号时回放同一凭据，换数据则拒绝', () => {
  const store = openJournal(':memory:', clock);
  const rounds = new RoundBook(clock);
  const card = rounds.open(store.snapshot(), apps);
  const data = { round: card.round, slot: 0, merchant: '田港山塘门店', operator: '何工' };
  const first = store.perform('reserve-agreed', 'store-agreed-replay-01', data, { rounds });
  const replay = store.perform('reserve-agreed', 'store-agreed-replay-01', data, { rounds });
  assert.equal(replay.replayed, true);
  assert.equal(replay.result.certificate, first.result.certificate);
  assert.throws(() => store.perform('reserve-agreed', 'store-agreed-replay-01',
    { ...data, merchant: '不同门店' }, { rounds }), { code: 'key', status: 409 });
  store.close();
});
