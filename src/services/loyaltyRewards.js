export const DEFAULT_LOYALTY_CONFIG = Object.freeze({
  enabled: true, spendPerPoint: 100, earnMode: "floor",
  excludedChannels: ["third_party_delivery"], channelMultipliers: { dine_in: 1, takeout: 1, delivery: 1, third_party_delivery: 0 },
  itemMultipliers: [], timeRules: [], pointsExpiryMonths: 12,
  minimumRedeemPoints: 50, maxRedeemPoints: 0, pesoPerPoint: 1,
  allowCashDiscount: true, allowRewardCatalog: true, stackWithPromotions: false,
  stackWithSeniorPwd: false, tiers: []
});
const number = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
export function calculateLoyaltyPoints(netSubtotal, config = DEFAULT_LOYALTY_CONFIG, context = {}) {
  const spend = Math.max(0, number(netSubtotal));
  const ratio = Math.max(1, number(config.spendPerPoint, 100));
  if (!config.enabled || spend <= 0) return 0;
  const channel = String(context.channel || "dine_in").toLowerCase().replace(/[ -]/g, "_");
  if ((config.excludedChannels || []).includes(channel)) return 0;
  const channelMultiplier = Math.max(0, number(config.channelMultipliers?.[channel], 1));
  const now = context.date instanceof Date ? context.date : new Date(context.date || Date.now());
  let timeMultiplier = 1;
  for (const rule of config.timeRules || []) {
    if (rule.active === false || !rule.days?.includes(now.getDay())) continue;
    const minute = now.getHours() * 60 + now.getMinutes();
    const start = number(rule.startHour) * 60 + number(rule.startMinute);
    const end = number(rule.endHour) * 60 + number(rule.endMinute);
    if (minute >= start && minute < end) timeMultiplier = Math.max(timeMultiplier, number(rule.multiplier, 1));
  }
  const items = Array.isArray(context.items) ? context.items : [];
  let weighted = spend;
  if (items.length) weighted = items.reduce((sum, item) => {
    const qty = Math.max(0, number(item.quantity));
    let multiplier = 1;
    for (const rule of config.itemMultipliers || []) {
      if (rule.active === false) continue;
      if ((rule.productIds || []).includes(item.id) || (rule.categories || []).includes(item.category))
        multiplier = Math.max(multiplier, number(rule.multiplier, 1));
    }
    return sum + Math.max(0, number(item.netLineTotal, number(item.price) * qty)) * multiplier;
  }, 0);
  return Math.floor((weighted * channelMultiplier * timeMultiplier) / ratio);
}
export function deductPointsFIFO(lots, requested) {
  let remaining = Math.max(0, Math.floor(number(requested)));
  const original = remaining;
  const ordered = (lots || []).filter(l => number(l.remaining ?? l.points) > 0).slice()
    .sort((a,b) => number(a.earnedAt) - number(b.earnedAt));
  const deductions = [];
  for (const lot of ordered) {
    if (!remaining) break;
    const available = Math.max(0, Math.floor(number(lot.remaining ?? lot.points)));
    const used = Math.min(available, remaining);
    if (used) deductions.push({ lotId: lot.id, points: used, remaining: available - used });
    remaining -= used;
  }
  return { deductions, unfulfilled: remaining, pointsDeducted: original - remaining };
}
export function isStampQualified(item, campaign) {
  if (!campaign || campaign.status !== "active") return false;
  const qty = Math.max(0, number(item.quantity));
  const sku = !(campaign.productIds || []).length || campaign.productIds.includes(item.id);
  const category = !(campaign.categories || []).length || campaign.categories.includes(item.category);
  return qty > 0 && sku && category && number(item.netLineTotal, number(item.price) * qty) >= number(campaign.minimumSpend);
}
export function getTier(annualSpend, tiers = []) {
  return (tiers || []).filter(t => number(annualSpend) >= number(t.annualSpend))
    .sort((a,b) => number(b.annualSpend) - number(a.annualSpend))[0]?.name || "Member";
}
export function pointsExpiryDate(earnedAt, months = 12) {
  const date = new Date(earnedAt);
  if (Number.isNaN(date.getTime())) return null;
  date.setMonth(date.getMonth() + Math.max(1, number(months, 12)));
  return date;
}
