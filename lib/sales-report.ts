/** Periods and sums of the sales reports. Days are Kenyan days, written YYYY-MM-DD. */
export type ReportGroup = "day" | "month" | "year";
export const PERIODS = [
  { id: "today", label: "Today" }, { id: "yesterday", label: "Yesterday" }, { id: "last7", label: "Last 7 days" }, { id: "month", label: "This month" }, { id: "lastMonth", label: "Last month" },
  { id: "year", label: "This year" }, { id: "lastYear", label: "Last year" }, { id: "all", label: "All years" }, { id: "custom", label: "Choose dates" },
] as const;
export type Period = typeof PERIODS[number]["id"];

export const kenyaDay = (at: Date) => new Date(at.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export const addDays = (day: string, count: number) => new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10);
/** The moment a Kenyan day begins. */
export const dayStart = (day: string) => new Date(`${day}T00:00:00+03:00`);

/** `from` is empty for all years: the server starts at the first sale. */
export function periodDays(period: Exclude<Period, "custom">, today: string): { from: string; to: string } {
  const year = Number(today.slice(0, 4));
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (period) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "last7": return { from: addDays(today, -6), to: today };
    case "month": return { from: monthStart, to: today };
    case "lastMonth": { const end = addDays(monthStart, -1); return { from: `${end.slice(0, 7)}-01`, to: end }; }
    case "year": return { from: `${year}-01-01`, to: today };
    case "lastYear": return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case "all": return { from: "", to: today };
  }
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
/** Few enough steps to read: days up to about two months, months up to about three years, then years. */
export function naturalGroup(from: string, to: string): ReportGroup {
  const days = daysBetween(from, to);
  return days <= 62 ? "day" : days <= 1100 ? "month" : "year";
}

const KEY_LENGTH = { day: 10, month: 7, year: 4 } as const;
/** Every step of the period, so a day without sales shows as zero instead of disappearing. */
export function bucketKeys(from: string, to: string, group: ReportGroup) {
  const keys = new Set<string>();
  for (let day = from; day <= to; day = addDays(day, 1)) keys.add(day.slice(0, KEY_LENGTH[group]));
  return [...keys];
}
export function bucketLabel(key: string, group: ReportGroup) {
  if (group === "year") return key;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...(group === "day" ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }) }).format(new Date(group === "day" ? key : `${key}-01`));
}

export type Figures = { sales: number; orders: number; returns: number; expenses: number; grossProfit: number | null; netProfit: number | null; marginPercent: number | null };
/** Raw sums of one step. `pricedGoods` and `cost` cover only goods whose buying price is known. */
export type RawFigures = { gross: number; orders: number; returns: number; expenses: number; pricedGoods: number; cost: number; returnedGoods: number; returnedProfit: number };
export const noFigures = (): RawFigures => ({ gross: 0, orders: 0, returns: 0, expenses: 0, pricedGoods: 0, cost: 0, returnedGoods: 0, returnedProfit: 0 });

const cents = (value: number) => Math.round(value * 100) / 100;
/**
 * Sales are what customers paid less what was given back. Gross profit is the price of the goods less
 * what they cost (VAT and delivery are not profit); net profit also takes off the expenses.
 */
export function figures(raw: RawFigures, withProfit: boolean): Figures {
  const grossProfit = cents(raw.pricedGoods - raw.cost - raw.returnedProfit);
  const goods = raw.pricedGoods - raw.returnedGoods;
  return {
    sales: cents(raw.gross - raw.returns), orders: raw.orders, returns: cents(raw.returns), expenses: cents(raw.expenses),
    grossProfit: withProfit ? grossProfit : null, netProfit: withProfit ? cents(grossProfit - raw.expenses) : null,
    marginPercent: withProfit && goods > 0 ? Math.round(grossProfit / goods * 1000) / 10 : null,
  };
}
export function addFigures(list: RawFigures[]) {
  return list.reduce((sum, row) => { for (const key of Object.keys(sum) as Array<keyof RawFigures>) sum[key] += row[key]; return sum; }, noFigures());
}
