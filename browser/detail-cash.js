import { cells, h, label, money, table } from './widgets.js';

const vars = [
  ['cash', '首期前可用现金（元）', 20000],
  ['sales', '常月经营回款（元）', 48000],
  ['expense', '每月经营支出（元）', 35000],
  ['lowSales', '淡季回款（元）', 31000],
];

function cashCase(slotName, data) {
  const { withSubsidy, without, total } = data;
  return h('section', { class: 'card detail-cash-case', 'data-cash': slotName },
    h('h4', {}, slotName + ' · 本店回款缺口'),
    h('p', { 'data-cash-gap': '' }, '含贴息首个缺口 ' + (withSubsidy.firstGap ?? '无') +
      ' · 最大预留 ' + money(withSubsidy.reserveNeeded)),
    h('p', {}, '未贴息首个缺口 ' + (without.firstGap ?? '无') + ' · 最大预留 ' + money(without.reserveNeeded)),
    h('p', {}, '该约定安排净融资成本 ' + money(total)),
    table(['月份', '经营回款', '经营支出', '含贴息现金', '未贴息现金'],
      withSubsidy.months.map((item, index) => cells({ 'data-cash-month': item.month },
        [item.month + (item.low ? ' · 淡季' : ''), money(item.receipts), money(item.expense),
          money(item.balance), money(without.months[index].balance)]))));
}

/** 明细面板内的回款试算：只按这一轮、这一份被核对的约定逐月表计算。 */
export function detailCash({ roundId, slot, slotName, preview, live, report }) {
  const values = Object.fromEntries(vars.map(([key, , value]) => [key,
    h('input', { type: 'number', min: 0, max: 2000000, required: true, value })]));
  const seasons = h('input', { value: '1,2', maxlength: 30, pattern: '[0-9, ]*' });
  const button = h('button', { type: 'submit' }, '试算本店回款缺口');
  const output = h('div', { class: 'stack', 'aria-live': 'polite', 'data-detail-cash-output': '' });
  const form = h('form', { class: 'detail-cash-form', onsubmit: async event => {
    event.preventDefault();
    button.disabled = true;
    output.replaceChildren(h('p', { class: 'muted' }, '正在按约定逐月还款试算…'));
    const scenario = Object.fromEntries(Object.entries(values).map(([key, input]) => [key, Number(input.value) * 100]));
    scenario.lowMonths = seasons.value.trim() ? seasons.value.split(',').map(part => Number(part.trim())) : [];
    try {
      const data = await preview('round-cash', { round: roundId, slot, scenario });
      if (!live() || !form.isConnected) return;
      output.replaceChildren(cashCase(slotName, data.case));
      performance.mark('detail-cash:painted');
    } catch (error) {
      if (live()) output.replaceChildren(h('p', { class: 'warning' }, error.message));
      report(error.message, true);
    } finally {
      button.disabled = false;
    }
  } }, h('h4', {}, '拿店里的回款数字试算'),
    h('p', { class: 'muted' }, '以采购完成后账面可用现金为起点，回款与这份约定的逐月还款放在同一月份；不会改动卡片条件。'),
    h('div', { class: 'pair' }, vars.map(([key, caption]) => label(caption, values[key]))),
    label('淡季月份（逗号分隔）', seasons), button, output);
  return form;
}
