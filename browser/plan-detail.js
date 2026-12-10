import { cells, h, money, reasons, table } from './widgets.js';
import { detailCash } from './detail-cash.js';

export function changeText(change) {
  const agreed = change.agreed;
  const current = change.current;
  const basis = reasons[agreed.reason] ?? agreed.reason;
  const nowBasis = reasons[current.reason] ?? current.reason;
  return change.month + '：原约定贴息 ' + money(agreed.offset) + '（' + basis +
    '）、净还 ' + money(agreed.net) + '；同县额度变动后当期仅可扣抵 ' + money(current.offset) +
    '（' + nowBasis + '）、净还 ' + money(current.net) + '。原条件中这一项无法按原样兑现。';
}

/**
 * 在测算页的固定明细舞台中打开某一张卡片的逐月明细。
 * 数据来自 /api/round-detail：月份是这一轮卡片发出时固化的约定条件，
 * check 是与当前账册的逐期差异；异步返回只写入本面板，不触碰页面当前选择。
 */
export async function mountPlanDetail(body, options) {
  const { roundId, slot, slotName, preview, live, report } = options;
  const current = () => !options.isCurrent || options.isCurrent();
  body.removeAttribute('data-detail-ready');
  body.setAttribute('data-detail-slot', String(slot));
  body.setAttribute('data-detail-loading', slot);
  body.replaceChildren(h('p', { class: 'muted' }, '正在读取' + slotName + '卡片确认时的逐月明细…'));
  let data;
  try {
    data = await preview('round-detail', { round: roundId, slot });
  } catch (error) {
    if (body.isConnected && current()) {
      body.removeAttribute('data-detail-loading');
      body.replaceChildren(h('p', { class: 'warning' }, error.message));
    }
    report(error.message, true);
    return null;
  }
  if (!live() || !body.isConnected || !current()) return null;
  body.removeAttribute('data-detail-loading');
  const check = data.check;
  const changed = check.status === 'changed';
  const banner = h('p', { class: 'detail-banner ' + (changed ? 'bad' : 'ok'), 'data-detail-state': check.status },
    changed
      ? '下表保留卡片确认时的原条件；其中 ' + check.changes.length + ' 期当前已无法按原条件兑现，需重新选定并确认新条件。'
      : '下表即商户当时同意的 ' + data.months.length + ' 期条件；逐期金额与贴息依据当前仍可原样兑现。');
  const notes = h('ul', { class: 'change-list', 'data-change-note': '' },
    changed
      ? check.changes.map(change => h('li', { 'data-change-item': change.month }, changeText(change)))
      : [h('li', { 'data-change-item': 'none' }, '未发现变化：各期归本、利息、服务费、贴息与净还款均与卡片一致。')]);
  const rows = data.months.map(row => cells({ 'data-month': row.month, 'data-detail-month': row.month },
    [row.month, money(row.principal), money(row.interest), money(row.servicing),
      money(row.offset), money(row.net), reasons[row.reason]]));
  const detailTable = table(['月份', '归本', '利息', '服务费', '贴息', '净还款', '贴息原因'], rows);
  detailTable.classList.add('detail-table');
  const cash = detailCash({ roundId, slot, slotName, preview, live, report });
  body.replaceChildren(banner, notes,
    h('div', { class: 'table-scroll' }, detailTable), cash);
  body.setAttribute('data-detail-ready', String(Date.now()));
  performance.mark('plan-detail:stable');
  return data;
}
