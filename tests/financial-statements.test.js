import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFinancialStatements } from "../src/services/financialStatements.js";

const accounts = [
  ["1000","Assets","Cash"],["1020","Assets","Bank"],
  ["1100","Assets","Inventory"],["2000","Liabilities","Payables"],
  ["3000","Equity","Capital"],["3020","Equity","Retained Earnings"],
  ["4000","Revenue","Sales"],["4100","Contra-Revenue","Discounts"],
  ["5000","COGS","Food Cost"],["6000","Operating Expense","Rent"],
  ["7000","Other Expense","Interest"]
];
const journal = (id, periodId, sourceModule, lines, extra = {}) => ({
  id, periodId, status:"posted", sourceModule, lines, ...extra
});
const line = (accountCode, debit, credit) => ({ accountCode, debit, credit });

test("P&L uses normal balances and separates contra-revenue, COGS and expenses", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[journal("pnl","2026-12","pos",[
      line("1000",1000,0),line("4000",0,1000),
      line("4100",100,0),line("1000",0,100),
      line("5000",300,0),line("1000",0,300),
      line("6000",200,0),line("1000",0,200),
      line("7000",50,0),line("1000",0,50)
    ])]
  });
  assert.equal(result.profitAndLoss.revenue,1000);
  assert.equal(result.profitAndLoss.contraRevenue,100);
  assert.equal(result.profitAndLoss.netRevenue,900);
  assert.equal(result.profitAndLoss.cogs,300);
  assert.equal(result.profitAndLoss.grossProfit,600);
  assert.equal(result.profitAndLoss.operatingExpenses,200);
  assert.equal(result.profitAndLoss.otherExpenses,50);
  assert.equal(result.profitAndLoss.netIncome,350);
});

test("balance sheet includes cumulative posted account balances and unclosed earnings", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[
      journal("opening","2026-11","manual",[
        line("1000",1000,0),line("3000",0,1000)
      ]),
      journal("month","2026-12","pos",[
        line("1000",500,0),line("4000",0,500)
      ])
    ]
  });
  assert.equal(result.balanceSheet.assets,1500);
  assert.equal(result.balanceSheet.equityAccounts,1000);
  assert.equal(result.balanceSheet.currentEarnings,500);
  assert.equal(result.balanceSheet.liabilitiesAndEquity,1500);
  assert.equal(result.balanceSheet.balanced,true);
});

test("trial balance retains debit/credit sides and excludes draft journals", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[
      journal("posted","2026-12","manual",[line("1000",250,0),line("3000",0,250)]),
      { ...journal("draft","2026-12","manual",[line("1000",900,0),line("3000",0,900)]),status:"draft" }
    ]
  });
  assert.equal(result.trialBalanced,true);
  assert.equal(result.trialDebit,250);
  assert.equal(result.trialCredit,250);
  assert.equal(result.sourceCounts.periodPostedJournals,1);
});

test("cash flow classifies only explicitly tagged cash movements and exposes unclassified amounts", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[
      journal("op","2026-12","cash",[line("1000",300,0),line("4000",0,300)],{cashFlowClass:"operating",reference:"Cash sale"}),
      journal("invest","2026-12","manual",[line("1500",200,0),line("1000",0,200)],{cashFlowClass:"investing",reference:"Equipment"}),
      journal("unknown","2026-12","manual",[line("1000",50,0),line("2000",0,50)],{reference:"Unclassified"})
    ]
  });
  assert.equal(result.cashFlow.operating,300);
  assert.equal(result.cashFlow.investing,-200);
  assert.equal(result.cashFlow.financing,0);
  assert.equal(result.cashFlow.unclassified,50);
  assert.equal(result.cashFlow.netChange,150);
  assert.equal(result.cashFlow.complete,false);
});

test("period P&L and cash flow exclude other periods while balance sheet is cumulative", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[
      journal("nov","2026-11","pos",[line("1000",100,0),line("4000",0,100)]),
      journal("dec","2026-12","pos",[line("1000",200,0),line("4000",0,200)])
    ]
  });
  assert.equal(result.profitAndLoss.revenue,200);
  assert.equal(result.balanceSheet.assets,300);
  assert.equal(result.cashFlow.netChange,200);
});

test("unknown account codes remain visible and prevent a falsely complete balance sheet", () => {
  const result = buildFinancialStatements({
    period:"2026-12", accounts,
    journals:[journal("unmapped","2026-12","manual",[
      line("1000",100,0),line("9999",0,100)
    ])]
  });
  assert.equal(result.trialBalanced,true);
  assert.equal(result.trialBalance.some(row=>row.code==="9999"&&row.type==="Unmapped"),true);
  assert.equal(result.balanceSheet.unmappedAccounts.length,1);
  assert.equal(result.balanceSheet.balanced,false);
});
