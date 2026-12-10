export const MONTH_PROJECTION = ['month', 'principal', 'interest', 'servicing', 'offset', 'net', 'reason'];

/** 统一抽取逐月关键字段，用于跨凭据/轮次比较“实际同意的逐月金额和贴息依据”。 */
export function projectMonths(quoteOrDetail) {
  const months = quoteOrDetail?.flow?.months ?? quoteOrDetail?.months ?? [];
  return months.map(row => MONTH_PROJECTION.map(key => row[key]));
}
