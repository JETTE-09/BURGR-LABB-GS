const roundMoney = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const norm = value => String(value || "").trim().toLowerCase();
function localDate(date) {
  const year=date.getFullYear(), month=String(date.getMonth()+1).padStart(2,"0"), day=String(date.getDate()).padStart(2,"0");
  return `${year}-${month}-${day}`;
}
function dateOf(value) {
  if (value?.toDate) return value.toDate();
  const d=value instanceof Date?value:new Date(value || Date.now());
  return Number.isNaN(d.getTime())?new Date():d;
}
function channelAllowed(promotion, channel) {
  const channels=promotion.channels || [];
  return !channels.length || channels.map(norm).includes(norm(channel));
}
function scheduleAllowed(promotion, date) {
  const today=localDate(date);
  if (promotion.startDate && today<promotion.startDate) return false;
  if (promotion.endDate && today>promotion.endDate) return false;
  if ((promotion.blackoutDates || []).includes(today)) return false;
  const schedule=promotion.schedule;
  if (!schedule?.enabled) return true;
  if (Array.isArray(schedule.days) && schedule.days.length && !schedule.days.includes(date.getDay())) return false;
  const minute=date.getHours()*60+date.getMinutes();
  const start=Number(schedule.startHour||0)*60+Number(schedule.startMinute||0);
  const end=Number(schedule.endHour??23)*60+Number(schedule.endMinute??59);
  return minute>=start && minute<end;
}
function eligibleItems(promotion, items) {
  const includeIds=promotion.productIds||[], includeCats=(promotion.categories||[]).map(norm);
  const excludeIds=promotion.excludedProductIds||[], excludeCats=(promotion.excludedCategories||[]).map(norm);
  return (items||[]).filter(item =>
    (!includeIds.length || includeIds.includes(item.id)) &&
    (!includeCats.length || includeCats.includes(norm(item.category))) &&
    !excludeIds.includes(item.id) && !excludeCats.includes(norm(item.category)) &&
    !(promotion.excludeDiscounted && Number(item.discountAmount||0)>0)
  );
}
export function isPromotionEligible(promotion, subtotal, date=new Date(), context={}) {
  if(!promotion || promotion.status!=="active") return false;
  const amount=Number(subtotal), at=dateOf(context.at || date);
  if(!Number.isFinite(amount)||amount<=0||!scheduleAllowed(promotion,at)||!channelAllowed(promotion,context.channel)) return false;
  if(amount<Number(promotion.minimumSpend||0)) return false;
  if(promotion.orderTypes?.length && !promotion.orderTypes.map(norm).includes(norm(context.orderType||context.channel))) return false;
  if(promotion.discountType==="bogo" || promotion.mechanic==="bogo") return eligibleItems(promotion,context.items).length>0;
  if(promotion.productIds?.length||promotion.categories?.length||promotion.excludedProductIds?.length||promotion.excludedCategories?.length)
    return eligibleItems(promotion,context.items).length>0;
  return ["fixed","percentage","fixed_price","bogo"].includes(promotion.discountType) &&
    Number.isFinite(Number(promotion.discountValue)) && Number(promotion.discountValue)>=0;
}
export function calculatePromotionDiscount(promotion, subtotal, context={}) {
  const amount=Number(subtotal), value=Number(promotion?.discountValue);
  const mechanic=promotion.mechanic||promotion.discountType;
  if(!Number.isFinite(amount)||amount<=0||(mechanic!=="bogo"&&(!Number.isFinite(value)||value<0))) return 0;
  let discount=0;
  if(mechanic==="percentage") discount=amount*Math.min(value,100)/100;
  else if(mechanic==="fixed") discount=value;
  else if(mechanic==="fixed_price") discount=Math.max(0,amount-value);
  else if(mechanic==="bogo") {
    const items=eligibleItems(promotion,context.items);
    const buy=Math.max(1,Number(promotion.buyQuantity||1)), get=Math.max(1,Number(promotion.getQuantity||1));
    const qualifying=items.reduce((n,item)=>n+Math.max(0,Number(item.quantity)||0),0);
    const free=Math.floor(qualifying/(buy+get))*get;
    const unitPrices=items.flatMap(item=>Array(Math.max(0,Number(item.quantity)||0)).fill(Number(item.price)||0)).sort((a,b)=>a-b);
    discount=unitPrices.slice(0,Math.min(free,unitPrices.length)).reduce((n,v)=>n+v,0);
  }
  const cap=Number(promotion.maximumDiscount);
  if(Number.isFinite(cap)&&cap>0) discount=Math.min(discount,cap);
  return roundMoney(Math.min(amount,Math.max(0,discount)));
}
export function calculateOrderPromotions(subtotal,promotions,manualIds=[],date=new Date(),context={}) {
  const base=roundMoney(Math.max(0,Number(subtotal)||0));
  const items=Array.isArray(context.items)?context.items:[];
  const remainingByLine=items.map(item=>roundMoney(Math.max(0,Number(item.price||0)*Number(item.quantity||0))));
  const lineDiscounts=items.map(()=>0);
  let remaining=base,totalDiscount=0;
  const applied=[], selected=new Set(manualIds);
  const eligible=(promotions||[])
    .filter(p=>isPromotionEligible(p,base,date,{...context,items}))
    .filter(p=>p.applicationMode==="automatic"||p.applicationMode==="both"||(p.applicationMode==="manual"&&selected.has(p.id)))
    .sort((a,b)=>Number(b.priority||0)-Number(a.priority||0));
  for(const p of eligible) {
    if(remaining<=0) break;
    if(applied.length&&(!p.stackable||applied.some(x=>!x.stackable))) continue;
    const scopedIndexes=items.map((item,index)=>eligibleItems(p,[{
      ...item,discountAmount:lineDiscounts[index]
    }]).length?index:-1).filter(index=>index>=0);
    const appliesToAll=!(p.productIds?.length||p.categories?.length||p.excludedProductIds?.length||p.excludedCategories?.length);
    const indexes=items.length
      ? (appliesToAll?items.map((_,index)=>index):scopedIndexes) : [];
    const eligibleSubtotal=items.length
      ? roundMoney(indexes.reduce((sum,index)=>sum+remainingByLine[index],0))
      : (appliesToAll?remaining:0);
    if(eligibleSubtotal<=0) continue;
    const scopedItems=indexes.map(index=>({
      ...items[index],
      price:Number(items[index].quantity)>0
        ? remainingByLine[index]/Number(items[index].quantity) : 0,
      discountAmount:lineDiscounts[index]
    }));
    const discount=calculatePromotionDiscount(p,eligibleSubtotal,{...context,items:scopedItems});
    const appliedDiscount=roundMoney(Math.min(remaining,eligibleSubtotal,discount));
    if(appliedDiscount<=0) continue;
    let allocated=0;
    const promotionAllocations=[];
    indexes.forEach((index,position)=>{
      const share=position===indexes.length-1
        ? roundMoney(appliedDiscount-allocated)
        : roundMoney(appliedDiscount*(remainingByLine[index]/eligibleSubtotal));
      const amount=Math.min(remainingByLine[index],Math.max(0,share));
      lineDiscounts[index]=roundMoney(lineDiscounts[index]+amount);
      remainingByLine[index]=roundMoney(Math.max(0,remainingByLine[index]-amount));
      promotionAllocations.push({index,amount});
      allocated=roundMoney(allocated+amount);
    });
    applied.push({
      id:p.id,name:p.name||"Promotion",discountType:p.discountType||p.mechanic,
      discountValue:Number(p.discountValue||0),discountAmount:appliedDiscount,
      stackable:p.stackable===true,kind:p.kind||"discount",
      lineAllocations:promotionAllocations
    });
    totalDiscount=roundMoney(totalDiscount+appliedDiscount);
    remaining=roundMoney(Math.max(0,remaining-appliedDiscount));
  }
  return {
    subtotal:base,appliedPromotions:applied,discountAmount:totalDiscount,total:remaining,
    lineDiscounts,lineNetAmounts:remainingByLine
  };
}
export function validateVoucher(voucher,{subtotal,guestId,now=new Date()}={}) {
  if(!voucher||voucher.status!=="active") return {valid:false,reason:"Voucher is not active."};
  const at=dateOf(now), expires=dateOf(voucher.expiresAt);
  if(voucher.expiresAt&&at>expires) return {valid:false,reason:"Voucher has expired."};
  if(Number(voucher.usedCount||0)>=Number(voucher.maxRedemptions||1)) return {valid:false,reason:"Voucher redemption limit reached."};
  if(Number(subtotal)<Number(voucher.minimumSpend||0)) return {valid:false,reason:`Minimum spend is ₱${Number(voucher.minimumSpend||0).toFixed(2)}.`};
  if(voucher.guestId&&voucher.guestId!==guestId) return {valid:false,reason:"Voucher belongs to another guest."};
  const uses=voucher.usedBy||[];
  if(guestId&&uses.includes(guestId)) return {valid:false,reason:"This guest has already used the voucher."};
  return {valid:true};
}
export function calculateVoucherDiscount(voucher,subtotal) {
  const value=Number(voucher?.discountValue||0), amount=Number(subtotal||0);
  if(voucher?.discountType==="percentage") return roundMoney(Math.min(amount,Math.min(value,100)*amount/100,Number(voucher.maximumDiscount)>0?Number(voucher.maximumDiscount):amount));
  return roundMoney(Math.min(amount,value));
}
export function calculateComboPrice(slots,selectedItems=[]) {
  const base=selectedItems.reduce((n,item)=>n+Number(item.price||0),0);
  const adjustments=selectedItems.reduce((n,item)=>n+Number(item.upcharge||0),0);
  const fixed=slots.reduce((n,slot)=>n+Number(slot.basePrice||0),0);
  return roundMoney(fixed+adjustments || base+adjustments);
}
export function expandComboComponents(combo,selectedSlots=[]) {
  const components=[];
  for(const slot of selectedSlots) {
    const product=slot.product||slot;
    const quantity=Math.max(1,Number(slot.quantity||1));
    components.push({...product,quantity:quantity*(Number(slot.multiplier)||1),isComboComponent:true,comboId:combo.id,comboName:combo.name});
  }
  return components;
}
export function bestDiscountWins(promoDiscount,statutoryDiscount) {
  return roundMoney(Math.max(Number(promoDiscount)||0,Number(statutoryDiscount)||0));
}
