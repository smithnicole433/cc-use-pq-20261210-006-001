import { cashPanel } from './cash-panel.js';
import { h, head, label, money, pick } from './widgets.js';
import { quoteCard } from './quote-card.js';

export async function render({ query, read, preview, submit, go, live, report }) {
  const data = await read('directory');
  const option = (name, rows, active) => pick(name, rows.map(row => [row.id, row.title]), active);
  const members = {
    county: option('county', data.counties, query.get('county')),
    product: option('product', data.products, 'evenly'),
    other: option('other', data.products, 'seasonal'),
    policy: option('policy', data.policies, 'reopen'),
    use: pick('use', Object.entries(data.uses), 'upgrade'),
    first: h('input', { type: 'month', value: '2027-11', min: '2027-01', max: '2028-12', required: true }),
    length: h('input', { type: 'number', value: 12, min: 3, max: 24, required: true }),
    yuan: h('input', { type: 'number', value: 60000, min: 10000, max: 120000, required: true }),
  };
  const info = h('div', { class: 'stack', 'data-round-area': '' });
  const compare = h('button', { type: 'submit' }, '对比两种安排');
  const form = h('form', { oninput: clear, onsubmit: measure },
    h('h2', {}, '填写模拟条件'),
    h('div', { class: 'pair' }, label('县域', members.county), label('用途', members.use)),
    h('div', { class: 'pair' }, label('首期', members.first), label('贷款月数', members.length)),
    label('借款金额（元）', members.yuan), label('贴息口径', members.policy),
    h('div', { class: 'pair' }, label('主方案', members.product), label('备选方案', members.other)), compare);

  let generation = 0;
  let round = null;
  let selected = 0;
  let planSelect = null;
  let confirmed = null;
  let refs = {};
  const cardControllers = [];
  let stageTitle = null;
  let stageBody = null;
  let stageSlot = null;
  let stageGeneration = 0;

  function clear() {
    generation++;
    round = null;
    info.removeAttribute('data-round-id');
    info.replaceChildren();
    compare.disabled = false;
  }

  function application(product) {
    return { county: members.county.value, product, policy: members.policy.value,
      use: members.use.value, first: members.first.value,
      term: Number(members.length.value), amount: Number(members.yuan.value) * 100 };
  }

  async function measure(event) {
    event.preventDefault();
    const expected = ++generation;
    compare.disabled = true;
    info.replaceChildren(h('p', { class: 'muted', 'data-loading-round': '' }, '正在读取当前年度额度…'));
    report('');
    try {
      const result = await preview('round', {
        primary: application(members.product.value), alternative: application(members.other.value),
      });
      if (!live() || expected !== generation) return;
      showRound(result);
    } catch (error) {
      if (expected === generation) report(error.message, true);
    } finally {
      if (expected === generation) compare.disabled = false;
    }
  }

  function syncConfirmed() {
    if (!round || !confirmed || !planSelect) return;
    const card = round.cards[selected];
    planSelect.value = String(selected);
    confirmed.textContent = '商户当时同意的' + (selected === 0 ? '主方案' : '备选方案') + '：净融资成本 ' +
      money(card.total.cost) + ' · 贴息 ' + money(card.total.offset) +
      ' · 最吃紧 ' + card.tight.month + ' 净还 ' + money(card.tight.net) +
      '（可打开卡片明细逐期核对）';
  }

  async function openSlot(slot) {
    if (!round) return;
    const generation = ++stageGeneration;
    stageSlot = slot;
    cardControllers.forEach((controller, index) => controller.setActive(index === slot));
    stageTitle.textContent = (slot === 0 ? '主方案' : '备选方案') + ' · 逐月明细（卡片发出时条件）';
    try {
      const { mountPlanDetail } = await import('./plan-detail.js');
      if (!live() || !round || generation !== stageGeneration) return;
      await mountPlanDetail(stageBody, { roundId: round.id, slot,
        slotName: slot === 0 ? '主方案' : '备选方案', preview, live, report,
        isCurrent: () => generation === stageGeneration && live() });
    } catch (error) {
      report(error.message, true);
    }
  }

  async function recheckRound(button, line) {
    if (!round) return;
    button.disabled = true;
    line.textContent = '正在按同县最新额度核对两份报价的逐项条件…';
    try {
      const result = await preview('round-check', { round: round.id });
      if (!live() || !round || result.round !== round.id) return;
      result.slots.forEach((check, slot) => cardControllers[slot]?.setCheck(check));
      const same = result.slots.filter(item => item.status === 'same').length;
      line.textContent = '核对完成：' + same + ' 份仍可按原条件兑现，' + (2 - same) +
        ' 份的费用、还款或扣抵条件已变化；变化的一份需重新选定并确认。';
      if (stageSlot !== null) await openSlot(stageSlot);
    } catch (error) {
      line.textContent = '';
      report(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function agreeSlot(slot) {
    if (!round) return;
    selected = slot;
    syncConfirmed();
    const merchant = refs.merchant?.value.trim() ?? '';
    const operator = refs.operator?.value.trim() ?? '';
    if (!merchant || !operator) {
      report('请先在下方预留单填写门店名称和办理人，再按当时条件预留', true);
      refs.merchant?.focus();
      return;
    }
    try {
      const saved = await submit('reserve-agreed', { round: round.id, slot, merchant, operator });
      if (live()) go({ view: 'history', id: saved.result.id });
    } catch (error) {
      report(error.message, true);
    }
  }

  function showRound(result) {
    round = { id: result.round, cards: [result.primary, result.alternative] };
    info.setAttribute('data-round-id', result.round);
    selected = 0;
    stageSlot = null;
    stageGeneration++;
    const cheaperSlot = result.difference.cost > 0 ? 0 : 1;

    planSelect = pick('selected', [['0', '主方案'], ['1', '备选方案']], '0');
    confirmed = h('p', { class: 'muted', 'data-confirmed-amount': '', 'aria-live': 'polite' });
    const merchant = h('input', { maxlength: 42, required: true, autocomplete: 'organization',
      placeholder: '如：田港山塘门店' });
    const operator = h('input', { maxlength: 28, required: true, autocomplete: 'name',
      placeholder: '经办人姓名' });
    refs = { merchant, operator };
    const save = h('button', { type: 'submit' }, '预留贴息');
    const reserveForm = h('form', { class: 'reserve-form', onsubmit: async event => {
      event.preventDefault();
      const card = round.cards[selected];
      save.disabled = true;
      try {
        const saved = await submit('reserve', { application: card.application, stamp: card.stamp,
          merchant: merchant.value, operator: operator.value });
        if (live()) go({ view: 'history', id: saved.result.id });
      } catch (error) {
        report(error.message, true);
        save.disabled = false;
      }
    } }, label('要预留的方案', planSelect), label('门店名称', merchant),
      label('办理人', operator), confirmed, save);
    planSelect.addEventListener('change', () => {
      selected = Number(planSelect.value);
      syncConfirmed();
    });

    stageTitle = h('h2', {}, '逐月明细');
    stageBody = h('div', { class: 'detail-stage-body', 'data-detail-body': '' },
      h('p', { class: 'muted' }, '点击任一报价卡片上的“查看…逐月明细”，在原测算页核对该方案当时的逐期金额与贴息依据。'));
    const stage = h('section', { class: 'card detail-stage', 'data-detail-stage': '' },
      h('div', { class: 'stage-head' }, stageTitle), stageBody);

    const recheckButton = h('button', { type: 'button', 'data-recheck': '' }, '核对本轮条件');
    const recheckLine = h('p', { class: 'muted', 'data-recheck-line': '', 'aria-live': 'polite' });
    recheckButton.addEventListener('click', () => recheckRound(recheckButton, recheckLine));
    const tools = h('div', { class: 'line round-tools' }, recheckButton, recheckLine);

    const cardsRow = h('div', { class: 'pair', 'data-compared': '' });
    cardControllers.length = 0;
    const primaryCard = quoteCard('主方案', result.primary, {
      cheaper: cheaperSlot === 0, onOpen: openSlot, onAgree: agreeSlot,
    });
    const alternativeCard = quoteCard('备选方案', result.alternative, {
      cheaper: cheaperSlot === 1, onOpen: openSlot, onAgree: agreeSlot,
    });
    cardControllers.push(primaryCard, alternativeCard);
    cardsRow.append(primaryCard.el, alternativeCard.el);

    const difference = h('p', { class: 'muted', 'data-difference': '' },
      '备选方案相对成本差 ' + money(result.difference.cost) +
      ' · 最高单月净还款差 ' + money(result.difference.peak));

    const legacyCash = cashPanel({
      primary: { flow: { app: result.primary.application }, stamp: result.primary.stamp },
      alternative: { flow: { app: result.alternative.application }, stamp: result.alternative.stamp },
    }, preview, live, report);

    info.replaceChildren(cardsRow, difference, tools, reserveForm, stage, legacyCash);
    syncConfirmed();
    performance.mark('quote:compared');
  }

  return [head('融资测算', '以分记账，综合年化根据实际净收款和逐月还款计算。先看两张卡片的成本与最吃紧一期，再逐期核对。'),
    h('div', { class: 'columns' }, form, info)];
}
