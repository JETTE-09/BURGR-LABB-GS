import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoyaltyPoints, deductPointsFIFO, getTier, isStampQualified, pointsExpiryDate } from "../src/services/loyaltyRewards.js";

test("configurable points use net spend and channel multiplier",()=>{
  const config={enabled:true,spendPerPoint:20,channelMultipliers:{dine_in:1,takeout:0.5},excludedChannels:["third_party_delivery"]};
  assert.equal(calculateLoyaltyPoints(99,config,{channel:"Dine-in"}),4);
  assert.equal(calculateLoyaltyPoints(99,config,{channel:"Takeout"}),2);
  assert.equal(calculateLoyaltyPoints(99,config,{channel:"third_party_delivery"}),0);
});
test("item multipliers apply to eligible categories",()=>{
  const config={enabled:true,spendPerPoint:20,channelMultipliers:{dine_in:1},itemMultipliers:[{categories:["Shakes"],multiplier:2}]};
  assert.equal(calculateLoyaltyPoints(60,config,{channel:"Dine-in",items:[
    {id:"burger",category:"Burgers",quantity:1,price:20,netLineTotal:20},
    {id:"shake",category:"Shakes",quantity:1,price:20,netLineTotal:40}
  ]}),5);
});
test("FIFO burns oldest point lots first",()=>{
  const result=deductPointsFIFO([{id:"new",earnedAt:200,remaining:50},{id:"old",earnedAt:100,remaining:30}],45);
  assert.deepEqual(result.deductions,[{lotId:"old",points:30,remaining:0},{lotId:"new",points:15,remaining:35}]);
  assert.equal(result.unfulfilled,0);
});
test("stamp campaign only qualifies configured products or categories",()=>{
  const campaign={status:"active",productIds:["sku-1"],categories:[],minimumSpend:50};
  assert.equal(isStampQualified({id:"sku-1",quantity:1,price:60},campaign),true);
  assert.equal(isStampQualified({id:"sku-2",quantity:1,price:60},campaign),false);
  assert.equal(isStampQualified({id:"sku-1",quantity:1,price:40},campaign),false);
});
test("tier and expiry helpers are deterministic",()=>{
  assert.equal(getTier(12000,[{name:"Silver",annualSpend:5000},{name:"Gold",annualSpend:10000}]),"Gold");
  assert.equal(getTier(1000,[]),"Member");
  assert.equal(pointsExpiryDate("2026-01-15T00:00:00Z",12).toISOString(),"2027-01-15T00:00:00.000Z");
});
