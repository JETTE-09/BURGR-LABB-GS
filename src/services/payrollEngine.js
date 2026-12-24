// Payroll calculations use server-created attendance timestamps and explicit owner review records.
export function buildApprovedTimecards({ attendance = [], reviews = [], members = [], periodStart, periodEnd }) {
  const memberByUid = new Map(members.map(member => [member.uid, member]));
  const reviewByKey = new Map(reviews.map(review => [review.key, review]));
  const eventsByEmployee = new Map();
  for (const event of attendance) {
    const date = event.createdAt?.toDate ? event.createdAt.toDate() : null;
    if (!date || !event.employeeUid) continue;
    const day = [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
    if (day < periodStart || day > periodEnd) continue;
    if (!eventsByEmployee.has(event.employeeUid)) eventsByEmployee.set(event.employeeUid, []);
    eventsByEmployee.get(event.employeeUid).push({ ...event, _date: date, _day: day });
  }
  const rows = [];
  for (const [employeeUid, events] of eventsByEmployee) {
    events.sort((a,b) => a._date - b._date);
    let clockIn = null, breakStart = null;
    const days = new Map();
    for (const event of events) {
      const key = employeeUid + "_" + event._day;
      const day = days.get(event._day) || { employeeUid, date:event._day, minutes:0, sessions:0, complete:true };
      if (event.type === "clock_in") clockIn = event._date;
      else if (event.type === "break_start" && clockIn) { day.minutes += Math.max(0, (event._date - clockIn) / 60000); clockIn = null; breakStart = event._date; }
      else if (event.type === "break_end" && breakStart && !clockIn) {
        if (event.breakKind !== "unpaid_meal") day.minutes += Math.max(0, (event._date - breakStart) / 60000);
        clockIn = event._date;
        breakStart = null;
      } else if (event.type === "clock_out" && clockIn) {
        day.minutes += Math.max(0, (event._date - clockIn) / 60000);
        day.sessions += 1;
        clockIn = null; breakStart = null;
      }
      days.set(event._day, day);
    }
    for (const day of days.values()) {
      if (day.sessions < 1) continue;
      const key = employeeUid + "_" + day.date;
      const review = reviewByKey.get(key);
      day.reviewStatus = review?.status || "Pending";
      day.overtimeApproved = review?.overtimeApproved === true;
      day.hours = Math.round((day.minutes / 60) * 100) / 100;
      day.regularHours = Math.min(8, day.hours);
      day.overtimeHours = Math.max(0, day.hours - 8);
      day.payableOvertimeHours = day.overtimeApproved ? day.overtimeHours : 0;
      day.unapprovedOvertimeHours = day.overtimeApproved ? 0 : day.overtimeHours;
      day.employee = memberByUid.get(employeeUid) || {};
      rows.push(day);
    }
  }
  return rows.sort((a,b) => a.date.localeCompare(b.date) || String(a.employee.displayName || "").localeCompare(String(b.employee.displayName || "")));
}

export function summarizePayrollTimecards(rows) {
  const byEmployee = new Map();
  for (const row of rows.filter(item => item.reviewStatus === "Approved")) {
    const rate = row.employee.payType === "hourly" ? Number(row.employee.baseRate || 0) : 0;
    const current = byEmployee.get(row.employeeUid) || {
      employeeUid:row.employeeUid, employeeName:row.employee.displayName || row.employee.email || row.employeeUid,
      regularHours:0, approvedOvertimeHours:0, unapprovedOvertimeHours:0, regularPay:0, overtimePay:0
    };
    current.regularHours += row.regularHours;
    current.approvedOvertimeHours += row.payableOvertimeHours;
    current.unapprovedOvertimeHours += row.unapprovedOvertimeHours;
    current.regularPay += row.regularHours * rate;
    current.overtimePay += row.payableOvertimeHours * rate * Number(row.employee.payMultipliers?.overtime || 1.25);
    byEmployee.set(row.employeeUid, current);
  }
  return [...byEmployee.values()].map(item => ({
    ...item,
    regularHours:Number(item.regularHours.toFixed(2)),
    approvedOvertimeHours:Number(item.approvedOvertimeHours.toFixed(2)),
    unapprovedOvertimeHours:Number(item.unapprovedOvertimeHours.toFixed(2)),
    regularPay:Number(item.regularPay.toFixed(2)),
    overtimePay:Number(item.overtimePay.toFixed(2)),
    grossTimePay:Number((item.regularPay + item.overtimePay).toFixed(2))
  }));
}
