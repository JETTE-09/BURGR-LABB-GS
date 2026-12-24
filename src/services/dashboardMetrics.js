import { getInventoryAlerts } from "./inventoryAlerts.js";

const dateOf = value => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value?.toDate) return value.toDate();
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};


const localDayKey = value => {
  const d = dateOf(value);
  if (!d) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function calculateDailyBusinessSummary(records = {}, now = new Date()) {
  const today = localDayKey(now);
  const yesterdayDate = new Date(now);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = localDayKey(yesterdayDate);
  const completed = (records.sales || []).filter(x => x.status === "completed");
  const salesFor = day => completed.filter(x =>
    localDayKey(x.completedAt || x.createdAt) === day
  );
  const summarize = list => list.reduce((sum, sale) => {
    const discount = Math.max(0, Number(sale.discountAmount) || 0);
    const total = Math.max(0, Number(sale.total) || 0);
    const gross = Number.isFinite(Number(sale.subtotal))
      ? Math.max(0, Number(sale.subtotal)) : total + discount;
    sum.count++;
    sum.gross += gross;
    sum.discounts += discount;
    sum.total += total;
    return sum;
  }, { count: 0, gross: 0, discounts: 0, total: 0 });

  const expenses = (records.finance || []).filter(x =>
    localDayKey(x.incurredAt || x.createdAt) === today
  );
  const payments = (records.payments || []).filter(x =>
    localDayKey(x.paymentDate || x.createdAt) === today
  );
  const materials = (records.inventory || []).filter(x => x.recordType === "raw_material");
  const alerts = getInventoryAlerts(materials);

  return {
    todaySales: summarize(salesFor(today)),
    yesterdaySales: summarize(salesFor(yesterday)),
    expenses: expenses.reduce((n, x) => n + Math.max(0, Number(x.amount) || 0), 0),
    expenseCount: expenses.length,
    supplierPayments: payments.reduce((n, x) => n + Math.max(0, Number(x.amount) || 0), 0),
    supplierPaymentCount: payments.length,
    lowStockCount: alerts.filter(x => x.alertStatus === "low_stock").length,
    outOfStockCount: alerts.filter(x => x.alertStatus === "out_of_stock").length,
    activeKitchenCount: (records.kitchen || []).filter(x =>
      !["completed", "cancelled", "void"].includes(String(x.status || "").toLowerCase())
    ).length
  };
}


export function calculateBusinessInsights(records = {}, period = "30", now = new Date()) {
  const start = period === "all" ? null : new Date(now);
  if (start) {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - Number(period) + 1);
  }

  const sales = (records.sales || []).filter(sale => {
    if (sale.status !== "completed") return false;
    const date = dateOf(sale.completedAt || sale.createdAt);
    return date && (!start || date >= start) && date <= now;
  });

  const total = sales.reduce((n, x) => n + Math.max(0, Number(x.total) || 0), 0);
  const units = new Map();
  const customers = new Map();
  const hours = Array(24).fill(0);
  const weekdays = Array(7).fill(0);

  sales.forEach(sale => {
    const date = dateOf(sale.completedAt || sale.createdAt);
    if (date) {
      hours[date.getHours()]++;
      weekdays[date.getDay()]++;
    }
    if (sale.guestId) {
      const old = customers.get(sale.guestId) || {
        id: sale.guestId, name: sale.customerName || "Customer", orders: 0, spend: 0
      };
      old.orders++;
      old.spend += Math.max(0, Number(sale.total) || 0);
      customers.set(sale.guestId, old);
    }
    (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
      const id = item.id || item.productId;
      const quantity = Number(item.quantity);
      const price = Number(item.price);
      if (!id || !Number.isFinite(quantity) || quantity <= 0) return;
      const old = units.get(id) || {
        id, name: item.name || item.productName || id, quantity: 0, revenue: 0
      };
      old.quantity += quantity;
      old.revenue += quantity * (Number.isFinite(price) && price >= 0 ? price : 0);
      units.set(id, old);
    });
  });

  const products = [...units.values()].sort((a, b) =>
    b.quantity - a.quantity || b.revenue - a.revenue
  );
  const menu = (records.inventory || []).filter(x =>
    x.isMenuItem === true && x.active !== false
  );
  const soldIds = new Set(products.map(x => x.id));
  const slowMoving = menu.map(x => ({
    id: x.id,
    name: x.name || x.productName || x.id,
    quantity: units.get(x.id)?.quantity || 0
  })).sort((a, b) => a.quantity - b.quantity).slice(0, 5);

  const dayKey = d => localDayKey(d);
  const dailyTrend = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(now);
    day.setDate(day.getDate() - i);
    const key = dayKey(day);
    const amount = sales.filter(x => dayKey(x.completedAt || x.createdAt) === key)
      .reduce((n, x) => n + Math.max(0, Number(x.total) || 0), 0);
    dailyTrend.push({ label: key, total: amount });
  }

  const weekStart = d => {
    const result = new Date(d);
    result.setHours(0, 0, 0, 0);
    result.setDate(result.getDate() - ((result.getDay() + 6) % 7));
    return result;
  };
  const weeklyTrend = [];
  for (let i = 7; i >= 0; i--) {
    const from = weekStart(now);
    from.setDate(from.getDate() - i * 7);
    const to = new Date(from);
    to.setDate(to.getDate() + 7);
    const amount = sales.filter(x => {
      const d = dateOf(x.completedAt || x.createdAt);
      return d && d >= from && d < to;
    }).reduce((n, x) => n + Math.max(0, Number(x.total) || 0), 0);
    weeklyTrend.push({ label: dayKey(from), total: amount });
  }

  const monthlyTrend = [];
  for (let i = 5; i >= 0; i--) {
    const from = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    const amount = sales.filter(x => {
      const d = dateOf(x.completedAt || x.createdAt);
      return d && d >= from && d < to;
    }).reduce((n, x) => n + Math.max(0, Number(x.total) || 0), 0);
    monthlyTrend.push({
      label: `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}`,
      total: amount
    });
  }

  const customerList = [...customers.values()].sort((a, b) =>
    b.orders - a.orders || b.spend - a.spend
  );
  const repeatCustomers = customerList.filter(x => x.orders > 1).length;
  const peakHour = Math.max(...hours);
  const peakDay = Math.max(...weekdays);

  return {
    orderCount: sales.length,
    revenue: total,
    averageOrderValue: sales.length ? total / sales.length : 0,
    products: products.slice(0, 5),
    slowMoving,
    dailyTrend,
    weeklyTrend,
    monthlyTrend,
    peakHours: hours.map((count, hour) => ({ hour, count }))
      .filter(x => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 3),
    peakWeekdays: weekdays.map((count, day) => ({ day, count }))
      .filter(x => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 3),
    customerCount: customerList.length,
    repeatCustomers,
    repeatCustomerRate: customerList.length ? repeatCustomers / customerList.length * 100 : 0,
    topCustomers: customerList.slice(0, 5),
    unlinkedOrders: sales.filter(x => !x.guestId).length
  };
}

export function calculateDashboardMetrics(records = {}, period = "30", now = new Date()) {
  const start = period === "all" ? null : new Date(now);
  if (start) {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - Number(period) + 1);
  }

  const inPeriod = value => {
    const date = dateOf(value);
    return !!date && (!start || date >= start) && date <= now;
  };

  const sales = records.sales || [];
  const kitchen = records.kitchen || [];
  const inventory = records.inventory || [];
  const completed = sales.filter(x =>
    x.status === "completed" && inPeriod(x.completedAt || x.createdAt)
  );
  const revenue = completed.reduce(
    (sum, x) => sum + Math.max(0, Number(x.total) || 0), 0
  );

  const expenses = (records.finance || []).filter(x =>
    inPeriod(x.incurredAt || x.createdAt)
  );
  const expenseTotal = expenses.reduce(
    (sum, x) => sum + Math.max(0, Number(x.amount) || 0), 0
  );

  const bills = records.bills || [];
  const outstanding = bills.reduce((sum, x) => {
    const balance = x.balance ?? (Number(x.amount || 0) - Number(x.paidAmount || 0));
    return sum + Math.max(0, Number(balance) || 0);
  }, 0);

  const orders = records.purchasing || [];
  const openOrders = orders.filter(x =>
    !["received", "cancelled", "closed"].includes(String(x.status || "").toLowerCase())
  );

  const sessions = records.sessions || [];
  const openSessions = sessions.filter(x => x.status === "open");

  const activeKitchen = kitchen.filter(x =>
    !["completed", "cancelled", "void"].includes(String(x.status || "").toLowerCase())
  );

  const materials = inventory.filter(x => x.recordType === "raw_material");
  const menu = inventory.filter(x => x.isMenuItem === true && x.active !== false);
  const stockAlerts = getInventoryAlerts(materials);

  const availableMenu = menu.filter(x => {
    if (Array.isArray(x.recipe) && x.recipe.length) {
      return x.recipe.every(line => {
        const material = materials.find(m => m.id === line.ingredientId);
        return material && Number(material.stockOnHand) >= Number(line.quantity);
      });
    }
    return typeof x.stockOnHand !== "number" || x.stockOnHand > 0;
  });

  const shifts = (records.workforce || []).filter(x => inPeriod(x.date));
  const attendance = (records.attendance || []).filter(x =>
    inPeriod(x.createdAt || x.timestamp || x.eventAt || x.date)
  );

  const payroll = records.payroll || [];
  const recent = [...completed].sort((a, b) =>
    (dateOf(b.completedAt || b.createdAt)?.getTime() || 0) -
    (dateOf(a.completedAt || a.createdAt)?.getTime() || 0)
  ).slice(0, 5);

  return {
    completed, revenue, expenses, expenseTotal, outstanding, openOrders,
    openSessions, activeKitchen, materials, menu, stockAlerts,
    availableMenu, recent, shifts, attendance, payroll,
    dailySummary: calculateDailyBusinessSummary(records, now),
    businessInsights: calculateBusinessInsights(records, period, now)
  };
}
