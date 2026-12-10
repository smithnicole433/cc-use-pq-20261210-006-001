import { randomUUID } from 'node:crypto';
import { budget, competingQuotes, digest, quote } from './subsidy.js';
import { simulate } from '../terms/liquidity.js';
import { must } from '../terms/checks.js';

/**
 * 一轮“比选”保存两张报价在发出当时的完整测算。
 * 卡片接口只回摘要与凭据指纹；逐月明细、回款试算和按原条件办理都回到这一轮，
 * 因而经办人后来看到的明细、现金缺口与实际预留始终是商户当时正在谈的那笔安排。
 */
export function termsFingerprint(quote) {
  return digest({
    app: quote.flow.app,
    charge: quote.flow.charge,
    cashIn: quote.flow.cashIn,
    months: quote.flow.months.map(row => [row.month, row.principal, row.interest,
      row.servicing, row.offset, row.net, row.reason]),
    total: quote.total,
    annual: quote.annual,
  });
}

export function cardOf(quote, slot) {
  const tight = quote.flow.months.reduce((best, row) => row.net > best.net ? row : best, quote.flow.months[0]);
  return {
    slot,
    application: quote.flow.app,
    stamp: quote.stamp,
    fingerprint: termsFingerprint(quote),
    total: quote.total,
    annual: quote.annual,
    tight: { month: tight.month, gross: tight.gross, offset: tight.offset, net: tight.net },
    periods: quote.flow.months.length,
  };
}

function yearOffsets(quote) {
  const years = new Map();
  for (const row of quote.flow.months) {
    const year = row.month.slice(0, 4);
    years.set(year, (years.get(year) ?? 0) + row.offset);
  }
  return years;
}

/**
 * 把发出当时的报价与当前账册重算结果逐期对比。
 * 只有真正改变费用、还款或贴息扣抵的期次才进入 changes；
 * 年度池余额仍足以容纳原约定年度贴息时，逐期金额必然可以原样兑现。
 */
export function checkSlot(round, slot, state) {
  const agreed = round.quotes[slot];
  const fresh = quote(state, agreed.flow.app);
  const pools = budget(state, agreed.flow.app.county);
  const agreedYears = yearOffsets(agreed);
  const yearFit = [...agreedYears.entries()].map(([year, agreedAmount]) => {
    const available = pools[year]?.available ?? 0;
    return { year, agreed: agreedAmount, available, fits: available >= agreedAmount,
      shortfall: Math.max(0, agreedAmount - available) };
  });
  const freshByMonth = new Map(fresh.flow.months.map(row => [row.month, row]));
  const changes = [];
  for (const before of agreed.flow.months) {
    const after = freshByMonth.get(before.month);
    if (!after) continue;
    const fields = [];
    for (const [field, label] of [['principal', '归本'], ['interest', '利息'], ['servicing', '服务费'],
      ['offset', '贴息'], ['net', '净还款'], ['reason', '贴息依据']]) {
      if (before[field] !== after[field]) fields.push({ field, label, agreed: before[field], current: after[field] });
    }
    if (fields.length) {
      changes.push({ month: before.month, fields,
        agreed: { offset: before.offset, net: before.net, reason: before.reason, interest: before.interest },
        current: { offset: after.offset, net: after.net, reason: after.reason, interest: after.interest } });
    }
  }
  return {
    slot,
    status: changes.length ? 'changed' : 'same',
    agreedFingerprint: termsFingerprint(agreed),
    currentFingerprint: termsFingerprint(fresh),
    canHonorAgreed: yearFit.every(row => row.fits),
    yearFit,
    changes,
    current: cardOf(fresh, slot),
  };
}

export class RoundBook {
  constructor(clock = () => new Date(), capacity = 256) {
    this.rounds = new Map();
    this.clock = clock;
    this.capacity = capacity;
  }

  open(state, raw) {
    must(raw && typeof raw === 'object' && !Array.isArray(raw), 'body', '应提交两份方案');
    const result = competingQuotes(state, raw);
    const id = 'rnd-' + randomUUID().replaceAll('-', '');
    this.rounds.set(id, { id, at: this.clock().toISOString(), revision: state.revision,
      quotes: [result.primary, result.alternative] });
    while (this.rounds.size > this.capacity) {
      const oldest = this.rounds.keys().next().value;
      this.rounds.delete(oldest);
    }
    return { round: id, at: this.rounds.get(id).at, revision: state.revision,
      primary: cardOf(result.primary, 0), alternative: cardOf(result.alternative, 1),
      difference: result.difference };
  }

  get(id) {
    must(typeof id === 'string' && /^rnd-[a-f0-9]{32}$/.test(id), 'round', '比对轮次编号无效', 400);
    const round = this.rounds.get(id);
    must(round, 'round', '这轮比选已失效，请重新对比两种安排', 404);
    return round;
  }

  resolveSlot(payload) {
    const round = this.get(payload?.round);
    const slot = Number(payload?.slot);
    must(Number.isInteger(slot) && slot >= 0 && slot < round.quotes.length, 'slot', '请选择要查看的方案', 400);
    return { round, slot };
  }

  detail(state, payload) {
    const { round, slot } = this.resolveSlot(payload);
    const agreed = round.quotes[slot];
    return { round: round.id, slot, slotName: slot === 0 ? '主方案' : '备选方案',
      at: round.at, revision: round.revision,
      application: agreed.flow.app, stamp: agreed.stamp, fingerprint: termsFingerprint(agreed),
      total: agreed.total, annual: agreed.annual, months: agreed.flow.months,
      check: checkSlot(round, slot, state) };
  }

  check(state, payload) {
    const round = this.get(payload?.round);
    return { round: round.id, revision: state.revision,
      slots: round.quotes.map((_, slot) => checkSlot(round, slot, state)) };
  }

  cash(state, payload) {
    const { round, slot } = this.resolveSlot(payload);
    must(payload.scenario && typeof payload.scenario === 'object' && !Array.isArray(payload.scenario),
      'scenario', '请填写回款情景', 400);
    const agreed = round.quotes[slot];
    return { round: round.id, slot, slotName: slot === 0 ? '主方案' : '备选方案',
      application: agreed.flow.app, stamp: agreed.stamp, total: agreed.total.cost,
      case: { withSubsidy: simulate(agreed.flow, payload.scenario),
        without: simulate(agreed.flow, payload.scenario, { useSubsidy: false }),
        total: agreed.total.cost },
      check: checkSlot(round, slot, state) };
  }
}
