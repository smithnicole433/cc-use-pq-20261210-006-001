import { h, money, rate } from './widgets.js';

function shortChange(ch) {
  return ch.month + ' 贴息 ' + money(ch.agreed.offset) + ' → ' + money(ch.current.offset) +
    '（' + (ch.current.reason === 'pool' ? '年度池不足' : ch.current.reason) + '）';
}

/**
 * 两张报价卡片之一。卡片只展示回答“哪种更贵、哪期最吃紧”所需的摘要，
 * 并承载明细入口、条件核对状态和“按原条件办理”的入口。
 */
export function quoteCard(name, card, options = {}) {
  const cheaper = options.cheaper === true;
  const status = h('p', { class: 'card-status', 'data-card-status': 'ready', 'aria-live': 'polite' },
    '卡片已读出：可打开逐月明细核对');
  const note = h('div', { class: 'card-note', 'data-card-note': '' });
  const openButton = h('button', { type: 'button', class: 'detail-open', 'data-detail-open': '',
    'aria-pressed': 'false' }, '查看' + name + '逐月明细');
  const agreeButton = h('button', { type: 'button', class: 'agree-original', 'data-agree-reserve': '',
    hidden: true }, '按' + name + '当时条件预留');
  openButton.addEventListener('click', () => options.onOpen?.(card.slot));
  agreeButton.addEventListener('click', () => options.onAgree?.(card.slot));

  const el = h('section', { class: 'card quote-card', 'data-option': name,
    'data-quote-card': card.slot === 0 ? 'primary' : 'alternative', 'data-card-state': 'ready' },
    h('div', { class: 'quote-head' },
      h('h3', {}, name),
      cheaper ? h('span', { class: 'cheaper-badge', 'data-cheaper': 'true' }, '两款中更省') : null),
    h('p', { class: 'quote-cost', 'data-cost': card.total.cost },
      '净融资成本 ' + money(card.total.cost)),
    h('p', { class: 'quote-offset', 'data-offset': card.total.offset },
      '贴息合计 ' + money(card.total.offset)),
    h('p', { class: 'quote-tight', 'data-tight-month': card.tight.month, 'data-tight-net': card.tight.net },
      '最吃紧 ' + card.tight.month + ' 净还 ' + money(card.tight.net)),
    h('p', { class: 'muted quote-meta' },
      '到手 ' + money(card.total.cashIn) + ' · 综合年化 ' + rate(card.annual.net) +
      ' · ' + card.periods + ' 期'),
    h('div', { class: 'card-actions' }, openButton, agreeButton),
    status, note);

  return {
    el,
    slot: card.slot,
    setActive(active) {
      openButton.setAttribute('aria-pressed', active ? 'true' : 'false');
      el.classList.toggle('is-active', active);
    },
    setCheck(check) {
      el.setAttribute('data-card-state', check.status);
      note.replaceChildren();
      if (check.status === 'same') {
        status.textContent = '逐月金额与贴息依据未变，仍可按卡片当时条件办理';
        status.classList.add('ok');
        status.classList.remove('bad');
        agreeButton.hidden = false;
      } else {
        status.textContent = check.changes.length + ' 个期次的费用、还款或扣抵条件已变化，需重新选定并确认';
        status.classList.add('bad');
        status.classList.remove('ok');
        agreeButton.hidden = true;
        for (const change of check.changes.slice(0, 2)) {
          note.append(h('p', { class: 'change-line', 'data-card-change': change.month }, shortChange(change)));
        }
      }
    },
  };
}
