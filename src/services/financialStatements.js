const round = value => Number(Number(value || 0).toFixed(2));
const CASH_CODES = new Set(["1000","1010","1020","1030"]);
const PNL_TYPES = new Set(["Revenue","Contra-Revenue","COGS","Operating Expense","Other Expense"]);
const text = value => String(value ?? "").trim();

function journalPeriod(journal) {
  const value = text(journal?.periodId || journal?.postingDate || journal?.businessDate);
  return value.slice(0, 7);
}

function journalBranchMatches(journal, branch) {
  return branch === "all" || text(journal?.branchName || journal?.branchId || journal?.branch) === text(branch);
}

function accountType(accounts, code) {
  return accounts.find(account => String(account[0]) === String(code))?.[1] || "Unclassified";
}

function normalBalance(type, debit, credit) {
  return ["Assets","COGS","Operating Expense","Other Expense","Contra-Revenue"].includes(type)
    ? round(debit - credit)
    : round(credit - debit);
}

function aggregate(journals, accounts) {
  const totals = {};
  for (const journal of journals) {
    for (const line of Array.isArray(journal.lines) ? journal.lines : []) {
      const code = text(line?.accountCode);
      if (!code) continue;
      totals[code] ||= { debit: 0, credit: 0 };
      totals[code].debit += Number(line.debit || 0);
      totals[code].credit += Number(line.credit || 0);
    }
  }
  return Object.fromEntries(Object.entries(totals).map(([code, value]) => [code, {
    debit: round(value.debit),
    credit: round(value.credit),
    balance: normalBalance(accountType(accounts, code), value.debit, value.credit)
  }]));
}

function pnlFor(journals, accounts) {
  const totals = aggregate(journals, accounts);
  const rows = accounts.filter(account => PNL_TYPES.has(account[1])).map(account => {
    const value = totals[account[0]] || { debit: 0, credit: 0, balance: 0 };
    return { code: account[0], type: account[1], name: account[2], debit: value.debit, credit: value.credit, amount: value.balance };
  });
  const sum = type => round(rows.filter(row => row.type === type).reduce((total, row) => total + row.amount, 0));
  const revenue = sum("Revenue");
  const contraRevenue = sum("Contra-Revenue");
  const netRevenue = round(revenue - contraRevenue);
  const cogs = sum("COGS");
  const grossProfit = round(netRevenue - cogs);
  const operatingExpenses = sum("Operating Expense");
  const operatingIncome = round(grossProfit - operatingExpenses);
  const otherExpenses = sum("Other Expense");
  return {
    rows, revenue, contraRevenue, netRevenue, cogs, grossProfit,
    operatingExpenses, operatingIncome, otherExpenses,
    netIncome: round(operatingIncome - otherExpenses)
  };
}

/**
 * Produces statement workpapers from posted journals only.
 * It never derives journal entries from operational records or guesses tax/account mappings.
 * Cash flow classification is accepted only when explicitly stored on the source journal.
 */
export function buildFinancialStatements({
  journals = [], accounts = [], period, branch = "all",
  cashAccountCodes = [...CASH_CODES]
} = {}) {
  const validJournals = (Array.isArray(journals) ? journals : []).filter(journal =>
    journal && journal.status === "posted" && journalPeriod(journal) &&
    journalPeriod(journal) <= String(period || "9999-12") &&
    journalBranchMatches(journal, branch)
  );
  const periodJournals = validJournals.filter(journal => journalPeriod(journal) === String(period || ""));
  const accountTotals = aggregate(validJournals, accounts);
  const periodTotals = aggregate(periodJournals, accounts);
  const profitAndLoss = pnlFor(periodJournals, accounts);
  const cumulativeProfitAndLoss = pnlFor(validJournals, accounts);

  const knownCodes = new Set(accounts.map(account => String(account[0])));
  const trialAccounts = [
    ...accounts,
    ...Object.keys(accountTotals).filter(code => !knownCodes.has(String(code)))
      .map(code => [code, "Unmapped", "Unmapped account " + code])
  ];
  const trialBalance = trialAccounts.map(account => {
    const value = accountTotals[account[0]] || { debit: 0, credit: 0, balance: 0 };
    return {
      code: account[0], type: account[1], name: account[2],
      debit: round(Math.max(0, value.debit - value.credit)),
      credit: round(Math.max(0, value.credit - value.debit)),
      balance: value.balance
    };
  }).filter(row => row.debit || row.credit);
  const unmappedAccounts = trialBalance.filter(row => row.type === "Unmapped");
  const trialDebit = round(trialBalance.reduce((sum, row) => sum + row.debit, 0));
  const trialCredit = round(trialBalance.reduce((sum, row) => sum + row.credit, 0));

  const balanceRows = accounts.filter(account => ["Assets","Liabilities","Equity"].includes(account[1])).map(account => {
    const value = accountTotals[account[0]] || { debit: 0, credit: 0, balance: 0 };
    return { code: account[0], type: account[1], name: account[2], amount: value.balance };
  }).filter(row => row.amount !== 0);
  const assets = round(balanceRows.filter(row => row.type === "Assets").reduce((sum, row) => sum + row.amount, 0));
  const liabilities = round(balanceRows.filter(row => row.type === "Liabilities").reduce((sum, row) => sum + row.amount, 0));
  const equityAccounts = round(balanceRows.filter(row => row.type === "Equity").reduce((sum, row) => sum + row.amount, 0));
  const currentEarnings = cumulativeProfitAndLoss.netIncome;
  const totalEquity = round(equityAccounts + currentEarnings);
  const liabilitiesAndEquity = round(liabilities + totalEquity);
  const balanceDifference = round(assets - liabilitiesAndEquity);

  const cashCodes = new Set(cashAccountCodes.map(String));
  const cashFlow = { operating: 0, investing: 0, financing: 0, unclassified: 0, rows: [] };
  for (const journal of periodJournals) {
    const lines = Array.isArray(journal.lines) ? journal.lines : [];
    const cashChange = round(lines.filter(line => cashCodes.has(String(line.accountCode)))
      .reduce((sum, line) => sum + Number(line.debit || 0) - Number(line.credit || 0), 0));
    if (!cashChange) continue;
    const classification = ["operating","investing","financing"].includes(journal.cashFlowClass)
      ? journal.cashFlowClass : "unclassified";
    cashFlow[classification] = round(cashFlow[classification] + cashChange);
    cashFlow.rows.push({
      journalId: journal.id || null,
      reference: journal.reference || journal.journalNumber || journal.id || "Unreferenced journal",
      classification,
      cashChange
    });
  }
  cashFlow.netChange = round(cashFlow.operating + cashFlow.investing + cashFlow.financing + cashFlow.unclassified);
  cashFlow.classifiedNetChange = round(cashFlow.operating + cashFlow.investing + cashFlow.financing);
  cashFlow.complete = Math.abs(cashFlow.unclassified) < 0.01;

  return {
    period: String(period || ""),
    accountTotals,
    periodTotals,
    trialBalance,
    trialDebit,
    trialCredit,
    trialBalanced: Math.abs(trialDebit - trialCredit) < 0.01,
    profitAndLoss,
    balanceSheet: {
      rows: balanceRows,
      assets,
      liabilities,
      equityAccounts,
      currentEarnings,
      totalEquity,
      liabilitiesAndEquity,
      difference: balanceDifference,
      unmappedAccounts,
      balanced: Math.abs(balanceDifference) < 0.01 && unmappedAccounts.length === 0
    },
    cashFlow,
    sourceCounts: { cumulativePostedJournals: validJournals.length, periodPostedJournals: periodJournals.length }
  };
}
