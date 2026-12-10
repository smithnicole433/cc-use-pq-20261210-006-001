import assert from 'node:assert/strict';
import { shiftScore } from './timing.js';

const click = (page, name) => page.getByRole('button', { name, exact: true }).click();

async function postJson(page, origin, path, data) {
  const response = await page.request.post(origin + '/api/' + path, { data });
  return { status: response.status(), data: await response.json() };
}

async function getJson(page, origin, path) {
  const response = await page.request.get(origin + '/api/' + path);
  return { status: response.status(), data: await response.json() };
}

async function now(page) {
  return page.evaluate(() => performance.now());
}

async function clsBetween(page, from, to) {
  const shifts = await page.evaluate(([a, b]) => window.shifts
    .filter(item => item.time >= a && item.time <= b)
    .map(item => ({ time: item.time, value: item.value, recent: item.recent })), [from, to]);
  return { score: shiftScore(shifts), entries: shifts.length, recent: shifts.filter(item => item.recent).length };
}

const PROJECTION = ['month', 'principal', 'interest', 'servicing', 'offset', 'net', 'reason'];
const projectMonths = detail => detail.months.map(row => PROJECTION.map(key => row[key]));

/**
 * 门店手机实测轮：田港县、同县两款 24 期（常月等本 vs 季末多还，各 12 万元）。
 * 先量到两张可操作卡片的传输与 CLS 门槛，再分别打开明细、试算回款，
 * 注入同县竞争预留，核对两份报价的真实变化，并办理仍可按原条件兑现的一份，
 * 另一份重新对比、重新选定确认后按新条件办结。
 */
export async function storeRound(page, origin, phase) {
  const apps = {
    primary: { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
      first: '2027-11', term: 24, amount: 12000000 },
    alternative: { county: 'field', product: 'seasonal', policy: 'reopen', use: 'upgrade',
      first: '2027-11', term: 24, amount: 12000000 },
  };
  const competitorApp = { county: 'field', product: 'bridge', policy: 'reopen', use: 'upgrade',
    first: '2028-10', term: 12, amount: 6500000 };

  await page.goto(origin + '/?view=estimate&county=field');
  await phase('estimate', 'cold-open');
  await page.getByLabel('贷款月数').fill('24');
  await page.getByLabel('借款金额（元）').fill('120000');

  await click(page, '对比两种安排');
  await page.locator('[data-compared]').waitFor();
  await page.locator('[data-quote-card="primary"][data-card-state="ready"]').waitFor();
  await page.locator('[data-quote-card="alternative"][data-card-state="ready"]').waitFor();
  await page.locator('[data-difference]').waitFor();
  await page.waitForTimeout(250);
  await phase('estimate', 'cards');

  const roundId = await page.locator('[data-round-area]').getAttribute('data-round-id');
  assert.match(roundId, /^rnd-[a-f0-9]{32}$/);
  const cardText = async slot => page.locator(`[data-quote-card="${slot}"]`).innerText();
  const primaryCard = {
    offset: Number(await page.locator('[data-quote-card="primary"] [data-offset]').getAttribute('data-offset')),
    cost: Number(await page.locator('[data-quote-card="primary"] [data-cost]').getAttribute('data-cost')),
    tight: await page.locator('[data-quote-card="primary"] [data-tight-month]').getAttribute('data-tight-month'),
    cheaper: await page.locator('[data-quote-card="primary"] [data-cheaper]').count(),
  };
  const alternativeCard = {
    offset: Number(await page.locator('[data-quote-card="alternative"] [data-offset]').getAttribute('data-offset')),
    cost: Number(await page.locator('[data-quote-card="alternative"] [data-cost]').getAttribute('data-cost')),
    tight: await page.locator('[data-quote-card="alternative"] [data-tight-month]').getAttribute('data-tight-month'),
    cheaper: await page.locator('[data-quote-card="alternative"] [data-cheaper]').count(),
  };
  assert.equal(primaryCard.offset, 194040);
  assert.equal(alternativeCard.offset, 203832);
  assert.ok(primaryCard.cost < alternativeCard.cost, '主方案应更便宜');
  assert.equal(primaryCard.tight, '2027-11');
  assert.equal(alternativeCard.tight, '2028-10');
  assert.equal(primaryCard.cheaper, 1);
  assert.equal(alternativeCard.cheaper, 0);

  const agreed0 = (await postJson(page, origin, 'round-detail', { round: roundId, slot: 0 })).data;
  const agreed1 = (await postJson(page, origin, 'round-detail', { round: roundId, slot: 1 })).data;
  assert.equal(agreed0.months.length, 24);
  assert.equal(agreed1.months.length, 24);
  assert.equal(agreed0.check.status, 'same');
  assert.equal(agreed1.check.status, 'same');
  const agreed0Months = projectMonths(agreed0);
  const agreed1Months = projectMonths(agreed1);

  // 首张卡片 -> 首个明细稳定：布局偏移门槛
  const clsStart = await now(page);
  await click(page, '查看主方案逐月明细');
  await page.locator('[data-detail-body][data-detail-ready][data-detail-slot="0"]').waitFor();
  assert.equal(await page.locator('[data-detail-body] [data-month]').count(), 24);
  await page.waitForTimeout(150);
  const clsEnd = await now(page);
  const clsPrimary = await clsBetween(page, clsStart, clsEnd);
  assert.ok(clsPrimary.score <= 0.05, '卡片到首个明细 CLS=' + clsPrimary.score);
  await phase('estimate', 'detail-primary');

  // 主方案明细内的本店回款试算（按该轮约定表）
  const primaryBody = page.locator('[data-detail-body]');
  await primaryBody.getByLabel('首期前可用现金（元）').fill('0');
  await primaryBody.getByRole('button', { name: '试算本店回款缺口', exact: true }).click();
  await primaryBody.locator('[data-detail-cash-output] [data-cash="主方案"]').waitFor();
  await primaryBody.locator('[data-cash-month="2028-01"]').waitFor();
  assert.match(await primaryBody.locator('[data-cash-month="2028-01"]').textContent(), /淡季/);
  assert.match(await primaryBody.locator('[data-cash-gap]').first().textContent(), /最大预留/);
  await phase('estimate', 'cash-primary');

  // 分别打开备选方案明细并试算
  await click(page, '查看备选方案逐月明细');
  await page.locator('[data-detail-body][data-detail-ready][data-detail-slot="1"]').waitFor();
  assert.equal(await page.locator('[data-detail-body] [data-month]').count(), 24);
  await phase('estimate', 'detail-alt');
  const altBody = page.locator('[data-detail-body]');
  await altBody.getByLabel('首期前可用现金（元）').fill('0');
  await altBody.getByRole('button', { name: '试算本店回款缺口', exact: true }).click();
  await altBody.locator('[data-detail-cash-output] [data-cash="备选方案"]').waitFor();
  await altBody.locator('[data-cash-month="2028-01"]').waitFor();
  await phase('estimate', 'cash-alt');

  // 打开较早的明细/试算不得覆盖当前选择与刚核对的金额
  const planSelect = page.getByLabel('要预留的方案');
  assert.equal(await planSelect.inputValue(), '0');
  const confirmedBefore = await page.locator('[data-confirmed-amount]').textContent();
  await planSelect.selectOption('1');
  await page.locator('[data-confirmed-amount]').filter({ hasText: '备选方案' }).waitFor();
  await page.getByLabel('门店名称').fill('田港山塘门店');
  await page.getByLabel('办理人', { exact: true }).fill('何工');
  const confirmedAlt = await page.locator('[data-confirmed-amount]').textContent();
  assert.notEqual(confirmedAlt, confirmedBefore);
  await click(page, '查看主方案逐月明细');
  await page.locator('[data-detail-body][data-detail-ready][data-detail-slot="0"]').waitFor();
  assert.equal(await planSelect.inputValue(), '1');
  assert.equal(await page.locator('[data-confirmed-amount]').textContent(), confirmedAlt);
  assert.equal(await page.getByLabel('门店名称').inputValue(), '田港山塘门店');
  await phase('estimate', 'isolation-reopen');

  // 同县另一门店先占走部分贴息（桥产品 2028-10 起 12 期，2029 集中扣抵）
  const preview = await postJson(page, origin, 'preview', competitorApp);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.total.offset, 105105);
  const conflict = await postJson(page, origin, 'reserve', {
    request: 'store-round-conflict-' + Date.now(),
    data: { application: competitorApp, stamp: preview.data.stamp,
      merchant: '田港邻店茶货铺', operator: '林工' },
  });
  assert.equal(conflict.status, 201);
  const competitor = conflict.data.result;
  assert.equal(competitor.id, 1);
  assert.equal(competitor.total.offset, 105105);

  // 同一轮里核对竞争预留后的两份报价
  await click(page, '核对本轮条件');
  await page.locator('[data-quote-card="primary"][data-card-state="same"]').waitFor();
  await page.locator('[data-quote-card="alternative"][data-card-state="changed"]').waitFor();
  assert.match(await page.locator('[data-recheck-line]').textContent(), /1 份仍可按原条件兑现，1 份/);
  await phase('estimate', 'recheck');

  const checked = (await postJson(page, origin, 'round-check', { round: roundId })).data.slots;
  assert.equal(checked[0].status, 'same');
  assert.equal(checked[0].canHonorAgreed, true);
  assert.equal(checked[0].current.periods, 24);
  assert.equal(checked[0].agreedFingerprint, checked[0].currentFingerprint);
  assert.equal(checked[1].status, 'changed');
  assert.equal(checked[1].canHonorAgreed, false);
  assert.equal(checked[1].changes.length, 1);
  const failed = checked[1].changes[0];
  assert.equal(failed.month, '2029-04');
  assert.equal(failed.agreed.offset, 8269);
  assert.equal(failed.current.offset, 2377);
  assert.equal(failed.current.reason, 'pool');
  const fit2029 = checked[1].yearFit.find(row => row.year === '2029');
  assert.equal(fit2029.available, 29940);
  assert.equal(fit2029.agreed, 35832);
  const fitPrimary2029 = checked[0].yearFit.find(row => row.year === '2029');
  assert.equal(fitPrimary2029.available, 29940);
  assert.equal(fitPrimary2029.agreed, 28560);

  // 变化的一份在明细舞台说明原条件哪一项无法兑现
  await click(page, '查看备选方案逐月明细');
  await page.locator('[data-detail-body][data-detail-ready][data-detail-slot="1"]').waitFor();
  await page.locator('[data-detail-state="changed"]').waitFor();
  const changeItem = page.locator('[data-change-item="2029-04"]');
  await changeItem.waitFor();
  const changeText = await changeItem.textContent();
  assert.ok(changeText.includes('2029-04') && changeText.includes('¥82.69') &&
    changeText.includes('¥23.77') && changeText.includes('年度池不足'), changeText);
  assert.equal(await page.locator('[data-quote-card="primary"] [data-agree-reserve]').isVisible(), true);
  assert.equal(await page.locator('[data-quote-card="alternative"] [data-agree-reserve]').isHidden(), true);
  await phase('estimate', 'alt-change-detail');

  // 未变化的主方案明细仍可查，且仍是原条件
  await click(page, '查看主方案逐月明细');
  await page.locator('[data-detail-body][data-detail-ready][data-detail-slot="0"]').waitFor();
  await page.locator('[data-detail-state="same"]').waitFor();
  await page.locator('[data-detail-body] [data-month="2029-04"]').waitFor();
  assert.match(await page.locator('[data-detail-body] [data-month="2029-04"]').textContent(), /¥58\.80/);
  await phase('estimate', 'primary-reverify');

  // 经办人办理仍能按原条件兑现的主方案（共享预留单里的门店/办理人）
  await page.locator('[data-quote-card="primary"] [data-agree-reserve]').click();
  await page.locator('[data-work="history"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), '2');
  const certificate = await page.locator('[data-certificate]').getAttribute('data-certificate');
  assert.match(certificate, /^[a-f0-9]{64}$/);
  assert.equal(await page.locator('[data-certificate]').getAttribute('data-state'), 'reserved');
  await phase('history', 'agreed-reserve');

  const agreedStatement = await getJson(page, origin, 'statement?id=2');
  assert.equal(agreedStatement.status, 200);
  assert.equal(agreedStatement.data.status, 'reserved');
  assert.equal(agreedStatement.data.certificate, certificate);
  assert.deepEqual(projectMonths(agreedStatement.data), agreed0Months);

  // 变化的备选方案：回到测算页重新对比、重新选定，按新条件预留
  await page.evaluate(() => {
    history.pushState(null, '', '/?view=estimate&county=field');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await phase('estimate', 'renew-open');
  await page.getByLabel('贷款月数').fill('24');
  await page.getByLabel('借款金额（元）').fill('120000');
  await click(page, '对比两种安排');
  await page.locator('[data-compared]').waitFor();
  await page.locator('[data-quote-card="alternative"][data-card-state="ready"]').waitFor();
  const renewedRound = await page.locator('[data-round-area]').getAttribute('data-round-id');
  assert.notEqual(renewedRound, roundId);
  const renewedAltOffset = Number(await page
    .locator('[data-quote-card="alternative"] [data-offset]').getAttribute('data-offset'));
  assert.equal(renewedAltOffset, 77335);
  await phase('estimate', 'renew-cards');

  await page.getByLabel('门店名称').fill('田港山塘门店');
  await page.getByLabel('办理人', { exact: true }).fill('何工');
  await page.getByLabel('要预留的方案').selectOption('1');
  await click(page, '预留贴息');
  await page.locator('[data-work="history"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), '3');
  await phase('history', 'renewed-reserve');

  const renewedStatement = await getJson(page, origin, 'statement?id=3');
  assert.equal(renewedStatement.status, 200);
  const alt3 = projectMonths(renewedStatement.data);
  assert.equal(alt3.length, 24);
  assert.notDeepEqual(alt3, agreed1Months);
  const alt3Year = year => renewedStatement.data.months.filter(m => m.month.startsWith(year))
    .reduce((sum, m) => sum + m.offset, 0);
  assert.equal(alt3Year('2027'), 42000);
  assert.equal(alt3Year('2028'), 33955);
  assert.equal(alt3Year('2029'), 1380);
  assert.equal(renewedStatement.data.total.offset, 77335);
  assert.equal(renewedStatement.data.months.find(m => m.month === '2029-01').offset, 1380);
  assert.equal(renewedStatement.data.months.find(m => m.month === '2029-01').reason, 'pool');

  // 同轮最终账册：三笔预留与年度池守恒
  const list = await getJson(page, origin, 'list?county=field');
  assert.equal(list.status, 200);
  const rows = Object.fromEntries(list.data.rows.map(row => [row.id, row]));
  assert.equal(Object.keys(rows).length, 3);
  assert.deepEqual([1, 2, 3].map(id => rows[id].status), ['reserved', 'reserved', 'reserved']);
  assert.equal(rows[1].merchant, '田港邻店茶货铺');
  assert.equal(rows[1].offset, 105105);
  assert.equal(rows[2].merchant, '田港山塘门店');
  assert.equal(rows[2].offset, 194040);
  assert.equal(rows[3].offset, 77335);
  const pools = await getJson(page, origin, 'pools');
  assert.equal(pools.status, 200);
  assert.equal(pools.data.ceiling, pools.data.available + pools.data.reserved + pools.data.confirmed);
  const field = pools.data.counties.find(item => item.id === 'field');
  assert.equal(field.pools['2027'].reserved, 81480);
  assert.equal(field.pools['2027'].available, 168520);
  assert.equal(field.pools['2028'].reserved, 205000);
  assert.equal(field.pools['2028'].available, 0);
  assert.equal(field.pools['2029'].reserved, 90000);
  assert.equal(field.pools['2029'].available, 0);

  // 旧客户端契约：/api/compare 与预留凭据 CSV 链接仍可用
  const legacy = await postJson(page, origin, 'compare', apps);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.data.primary.flow.months.length, 24);
  assert.equal(legacy.data.alternative.flow.months.length, 24);
  const csv = await page.request.get(origin + '/api/csv?id=1');
  assert.equal(csv.status(), 200);
  assert.match(csv.headers()['content-disposition'] ?? '', /quote-1\.csv/);
  const csvText = await csv.text();
  assert.match(csvText, /田港邻店茶货铺/);
  assert.match(csvText, /2028-10/);

  return {
    county: 'field', term: 24, amountYuan: 120000,
    roundId, renewedRound,
    cards: { primary: primaryCard, alternative: alternativeCard },
    clsDetail: clsPrimary.score, clsEntries: clsPrimary.entries, clsRecent: clsPrimary.recent,
    competitor: { id: competitor.id, offset: competitor.total.offset },
    change: { month: failed.month, agreedOffset: failed.agreed.offset, currentOffset: failed.current.offset },
    agreedReserve: { id: 2, certificate, monthsPreserved: true },
    renewedReserve: { id: 3, offset: renewedStatement.data.total.offset, year2029: alt3Year('2029') },
    fieldPools: {
      '2027': { reserved: field.pools['2027'].reserved, available: field.pools['2027'].available },
      '2028': { reserved: field.pools['2028'].reserved, available: field.pools['2028'].available },
      '2029': { reserved: field.pools['2029'].reserved, available: field.pools['2029'].available },
    },
  };
}
