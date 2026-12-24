const roundMoney = value =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function localDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isPromotionEligible(promotion, subtotal, date = new Date()) {
  if (!promotion || promotion.status !== "active") return false;

  const amount = Number(subtotal);
  if (!Number.isFinite(amount) || amount <= 0) return false;

  const today = localDate(date);
  if (promotion.startDate && today < promotion.startDate) return false;
  if (promotion.endDate && today > promotion.endDate) return false;

  const minimum = Number(promotion.minimumSpend || 0);
  if (!Number.isFinite(minimum) || amount < minimum) return false;

  return ["fixed", "percentage"].includes(promotion.discountType) &&
    Number.isFinite(Number(promotion.discountValue)) &&
    Number(promotion.discountValue) > 0;
}

export function calculatePromotionDiscount(promotion, subtotal) {
  const amount = Number(subtotal);
  const value = Number(promotion?.discountValue);

  if (!Number.isFinite(amount) || amount <= 0 ||
      !Number.isFinite(value) || value <= 0) return 0;

  let discount = promotion.discountType === "percentage"
    ? amount * Math.min(value, 100) / 100
    : promotion.discountType === "fixed" ? value : 0;

  const cap = Number(promotion.maximumDiscount);
  if (Number.isFinite(cap) && cap > 0) discount = Math.min(discount, cap);

  return roundMoney(Math.min(amount, Math.max(0, discount)));
}

export function calculateOrderPromotions(
  subtotal, promotions, manualIds = [], date = new Date()
) {
  const base = roundMoney(Math.max(0, Number(subtotal) || 0));
  let remaining = base;
  let totalDiscount = 0;
  const applied = [];
  const selected = new Set(manualIds);

  const eligible = (promotions || [])
    .filter(p => isPromotionEligible(p, base, date))
    .filter(p =>
      p.applicationMode === "automatic" ||
      p.applicationMode === "both" ||
      (p.applicationMode === "manual" && selected.has(p.id))
    )
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

  for (const promotion of eligible) {
    if (remaining <= 0) break;

    if (applied.length &&
        (!promotion.stackable || applied.some(item => !item.stackable))) {
      continue;
    }

    const discount = calculatePromotionDiscount(promotion, remaining);
    if (discount <= 0) continue;

    applied.push({
      id: promotion.id,
      name: promotion.name || "Promotion",
      discountType: promotion.discountType,
      discountValue: Number(promotion.discountValue),
      discountAmount: discount,
      stackable: promotion.stackable === true
    });

    totalDiscount = roundMoney(totalDiscount + discount);
    remaining = roundMoney(Math.max(0, remaining - discount));
  }

  return {
    subtotal: base,
    appliedPromotions: applied,
    discountAmount: totalDiscount,
    total: remaining
  };
}
