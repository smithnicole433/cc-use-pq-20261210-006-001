import { int, label, must } from '../terms/checks.js';
import { budget, digest, quote } from './subsidy.js';

export function placeHold(state, raw, at) {
  const computed = quote(state, raw.application);
  must(computed.stamp === raw.stamp, 'stale', '额度或测算条件已变化，请重新测算', 409);
  const held = {
    id: state.quotes.length + 1, status: 'reserved', at, revision: state.revision + 1,
    merchant: label(raw.merchant, 42, '门店'), operator: label(raw.operator, 28, '办理人'),
    ...computed, certificate: digest({ stamp: computed.stamp, at, number: state.quotes.length + 1 }),
    outcome: null,
  };
  state.quotes.push(held);
  return held;
}

/**
 * 办理“仍能按商户当时同意的条件兑现”的那一份方案。
 * 凭据逐期固化轮次发出时的金额与贴息依据，不按当前账册重算；
 * 仅在写事务内校验各年度池仍容纳原约定的年度贴息合计，
 * 竞争预留若先一步占走额度导致无法兑现，返回 409 且不产生预留。
 */
export function placeAgreedHold(state, raw, at, context = {}) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'body', '提交应为对象');
  const rounds = context.rounds;
  must(rounds && typeof rounds.get === 'function', 'round', '比对轮次不可用', 500);
  const round = rounds.get(raw.round);
  const slot = Number(raw.slot);
  must(Number.isInteger(slot) && slot >= 0 && slot < round.quotes.length, 'slot', '请选择要预留的方案', 400);
  const agreed = round.quotes[slot];
  const pools = budget(state, agreed.flow.app.county);
  const yearly = new Map();
  for (const row of agreed.flow.months) {
    const year = row.month.slice(0, 4);
    yearly.set(year, (yearly.get(year) ?? 0) + row.offset);
  }
  for (const [year, agreedOffset] of yearly) {
    const available = pools[year]?.available ?? 0;
    must(available >= agreedOffset, 'stale',
      '同县竞争预留已占用该年度贴息，原约定的逐月扣抵条件无法全部兑现，请重新比选后确认', 409,
      { year, agreed: agreedOffset, available });
  }
  const number = state.quotes.length + 1;
  const held = {
    id: number, status: 'reserved', at, revision: state.revision + 1,
    merchant: label(raw.merchant, 42, '门店'), operator: label(raw.operator, 28, '办理人'),
    ...agreed,
    certificate: digest({ stamp: agreed.stamp, at, number }),
    outcome: null,
    agreement: { round: round.id, slot, basis: 'round-agreed' },
  };
  state.quotes.push(held);
  return held;
}

export function atNumber(state, id) {
  int(id, 1, 999999, '测算编号');
  const row = state.quotes[id - 1];
  must(row && row.id === id, 'quote', '不存在这个已预留的测算', 404);
  return row;
}

export function resolveHold(state, raw, at) {
  const row = atNumber(state, raw.id);
  must(['confirmed', 'cancelled'].includes(raw.status), 'outcome', '请选择确认或释放');
  must(row.status === 'reserved', 'status', '这份预留已办理', 409);
  must(raw.certificate === row.certificate, 'stale', '凭据校验未通过，请重新读取', 409);
  row.outcome = { at, revision: state.revision + 1, status: raw.status, operator: label(raw.operator, 28, '办理人'),
    note: label(raw.note, 140, '说明') };
  row.status = raw.status;
  return row;
}

export function verifyDecision(row) {
  const expected = digest({ flow: row.flow, total: row.total, annual: row.annual, pools: row.pools });
  must(expected === row.stamp && row.certificate === digest({ stamp: row.stamp, at: row.at, number: row.id }),
    'storage', '测算冻结凭据不一致', 500);
  must(['reserved', 'confirmed', 'cancelled'].includes(row.status) &&
    (row.status === 'reserved' ? row.outcome === null : row.outcome?.status === row.status),
  'storage', '测算状态不一致', 500);
  return row;
}

export function list(state, county, status) {
  return state.quotes.filter(row => (!county || row.flow.app.county === county) && (!status || row.status === status))
    .map(({ id, at, merchant, flow, status, total }) =>
      ({ id, at, merchant, county: flow.app.county, product: flow.app.product, status, cost: total.cost, offset: total.offset }))
    .toReversed();
}
