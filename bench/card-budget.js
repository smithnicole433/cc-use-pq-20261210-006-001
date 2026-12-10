export const CARD_BUDGET_BYTES = 17 * 1024;

/** 从 profile 阶段记录中汇总“打开测算页 → 两张卡片可见”窗口（前两个阶段）的脚本与业务实际传输。 */
export function cardWindow(row) {
  const first = row.phases[0];
  const second = row.phases[1];
  const transfer = first.script.transfer + first.business.transfer +
    second.script.transfer + second.business.transfer;
  const bytes = first.script.bytes + first.business.bytes +
    second.script.bytes + second.business.bytes;
  const files = [...first.script.files, ...first.business.files,
    ...second.script.files, ...second.business.files]
    .map(file => ({ path: file.path, transfer: file.transfer, body: file.body }));
  return { limit: CARD_BUDGET_BYTES, transfer, bytes, files };
}
