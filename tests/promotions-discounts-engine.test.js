import test from "node:test";
import assert from "node:assert/strict";
import {
  isPromotionEligible, calculatePromotionDiscount, calculateOrderPromotions,
  validateVoucher, calculateVoucherDiscount, bestDiscountWins,
  calculateComboPrice, expandComboComponents
} from "../src/services/promotionEngine.js";

const monday = new Date("2026-12-21T14:30:00");
test("schedule, weekday, channel and blackout restrictions are enforced",()=>{
  const p={status:"active",discountType:"percentage",discountValue:20,channels:["Dine-in"],
    schedule:{enabled:true,days:[1],startHour:14,endHour:17},blackoutDates:["2026-12-22"]};
  assert.equal(isPromotionEligible(p,200,monday,{channel:"Dine-in"}),true);
  assert.equal(isPromotionEligible(p,200,monday,{channel:"Delivery"}),false);
  assert.equal(isPromotionEligible(p,200,new Date("2026-12-22T14:30:00"),{channel:"Dine-in"}),false);
  assert.equal(isPromotionEligible(p,200,new Date("2026-12-21T18:00:00"),{channel:"Dine-in"}),false);
});
test("channel matching normalizes the configured dine_in and delivery labels",()=>{
  const dine={status:"active",discountType:"fixed",discountValue:10,channels:["dine_in"]};
  const delivery={status:"active",discountType:"fixed",discountValue:10,channels:["delivery"]};
  assert.equal(isPromotionEligible(dine,100,monday,{channel:"Dine-In"}),true);
  assert.equal(isPromotionEligible(delivery,100,monday,{channel:"In-House Delivery"}),true);
  assert.equal(isPromotionEligible(delivery,100,monday,{channel:"GrabFood"}),false);
});
test("fixed price and BOGO mechanics compute correctly",()=>{
  assert.equal(calculatePromotionDiscount({discountType:"fixed_price",discountValue:99},150),51);
  const bogo={discountType:"bogo",buyQuantity:2,getQuantity:1,productIds:["burger"]};
  assert.equal(calculatePromotionDiscount(bogo,300,{items:[{id:"burger",price:100,quantity:3}]}),100);
  assert.equal(calculatePromotionDiscount(bogo,200,{items:[{id:"burger",price:100,quantity:2}]}),0);
});
test("item-targeted promo excludes unrelated products",()=>{
  const p={id:"shake",status:"active",applicationMode:"automatic",discountType:"percentage",discountValue:20,categories:["Shakes"],stackable:true};
  const r=calculateOrderPromotions(300,[p],[],monday,{channel:"Dine-in",items:[
    {id:"burger",category:"Burgers",price:100,quantity:2},
    {id:"shake",category:"Shakes",price:100,quantity:1}
  ]});
  assert.equal(r.discountAmount,20);
});
test("voucher validation enforces expiry, customer binding, limits and minimum spend",()=>{
  const v={status:"active",expiresAt:new Date("2027-01-01"),maxRedemptions:1,usedCount:0,minimumSpend:300,guestId:"g1"};
  assert.equal(validateVoucher(v,{subtotal:300,guestId:"g1",now:monday}).valid,true);
  assert.equal(validateVoucher(v,{subtotal:200,guestId:"g1",now:monday}).valid,false);
  assert.equal(validateVoucher(v,{subtotal:300,guestId:"g2",now:monday}).valid,false);
  assert.equal(validateVoucher({...v,usedCount:1},{subtotal:300,guestId:"g1",now:monday}).valid,false);
});
test("voucher discounts respect caps and statutory best-discount comparison",()=>{
  assert.equal(calculateVoucherDiscount({discountType:"percentage",discountValue:50,maximumDiscount:80},300),80);
  assert.equal(bestDiscountWins(50,120),120);
});
test("combo helpers preserve component recipes and upcharges",()=>{
  const slots=[{basePrice:250},{basePrice:40}];
  assert.equal(calculateComboPrice(slots,[{price:250},{price:40,upcharge:30}]),320);
  const parts=expandComboComponents({id:"combo1",name:"Meal"},[{product:{id:"bun"},quantity:1},{product:{id:"fries"},quantity:1}]);
  assert.deepEqual(parts.map(x=>x.id),["bun","fries"]);
});
