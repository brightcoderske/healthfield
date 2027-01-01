import type { RowDataPacket } from "mysql2";
import { addDays, addFigures, bucketKeys, dayStart, daysBetween, figures, isDay, kenyaDay, naturalGroup, noFigures, type RawFigures, type ReportGroup } from "../../lib/sales-report";
import { canSeeProfit } from "../../lib/staff-permissions";
import type { Session } from "./auth";
import { getPool } from "./db";
import { json } from "./http";
import { requireTeamPermission } from "./staff-permissions";

/** The day a sale was made: past sales and sales made without internet carry it, others are made when recorded. */
export const SALE_DATE = "coalesce(o.transacted_at, o.created_at)";
/** Money that came in and stayed a sale. What was given back is subtracted from sale_returns. */
export const SOLD = "o.payment_status = 'PAID' and o.status <> 'CANCELLED'";
/** Made at a till, as opposed to on the website. */
export const AT_TILL = "o.cashier_id is not null";
const FORMATS = { hour: "%H", day: "%Y-%m-%d", month: "%Y-%m", year: "%Y" } as const;
const step = (at: string, group: keyof typeof FORMATS) => `date_format(convert_tz(${at}, '+00:00', '+03:00'), '${FORMATS[group]}')`;

export async function rows<T>(query: string, values: unknown[] = []) {
  return (await getPool().query<RowDataPacket[]>(query, values))[0] as unknown as T[];
}

/** Staff see their own shop; administrators see all shops, or the one they choose. */
export function shopScope(session: Session, request: Request): { branchId: number | null } | { response: Response } {
  if (session.role === "STAFF") return session.homeBranchId ? { branchId: session.homeBranchId } : { response: json({ error: "This staff account is not assigned to a shop." }, { status: 409 }) };
  const asked = Number(new URL(request.url).searchParams.get("branchId") || 0);
  return { branchId: Number.isInteger(asked) && asked > 0 ? asked : null };
}

type Range = { from: Date; to: Date; branchId: number | null };
const shop = (column: string, range: Range) => range.branchId ? ` and ${column} = ${Number(range.branchId)}` : "";

/** Sales, returns, cost and expenses of a period, step by step. `to` itself is not included. */
async function stepFigures(range: Range, group: keyof typeof FORMATS) {
  const between = [range.from, range.to];
  const inPeriod = `${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)}`;
  // What one cost when it sold, else what the product costs now. Goods without either are left out of profit.
  const cost = "coalesce(nullif(i.unit_cost, 0), nullif(p.cost_price, 0))";
  const [sales, goods, returned, returnedGoods, expenses] = await Promise.all([
    rows<{ k: string; orders: number; gross: string }>(`select ${step(SALE_DATE, group)} k, count(*) orders, sum(o.total) gross from orders o where ${inPeriod} group by k`, between),
    rows<{ k: string; priced: string; cost: string; unpriced: string }>(`select ${step(SALE_DATE, group)} k, sum(if(${cost} is null, 0, i.line_total)) priced, sum(coalesce(${cost}, 0) * i.quantity) cost, sum(if(${cost} is null, i.line_total, 0)) unpriced from order_items i join orders o on o.id = i.order_id left join products p on p.id = i.product_id where ${inPeriod} group by k`, between),
    rows<{ k: string; total: string }>(`select ${step("r.created_at", group)} k, sum(r.total_amount) total from sale_returns r where r.created_at >= ? and r.created_at < ?${shop("r.branch_id", range)} group by k`, between),
    // Goods that did not go back on the shelf are a loss of their whole price: their cost is not recovered.
    rows<{ k: string; goods: string; profit: string }>(`select ${step("r.created_at", group)} k, sum(if(ri.unit_cost is null, 0, ri.amount)) goods, sum(if(ri.unit_cost is null, 0, ri.amount - if(ri.restocked, ri.unit_cost * ri.quantity, 0))) profit from sale_return_items ri join sale_returns r on r.id = ri.return_id where r.created_at >= ? and r.created_at < ?${shop("r.branch_id", range)} group by k`, between),
    rows<{ k: string; total: string }>(`select ${step("e.incurred_at", group)} k, sum(e.amount) total from pos_expenses e where e.incurred_at >= ? and e.incurred_at < ?${shop("e.branch_id", range)} group by k`, between),
  ]);
  const steps = new Map<string, RawFigures>();
  const at = (key: string) => { let found = steps.get(key); if (!found) steps.set(key, found = noFigures()); return found; };
  for (const row of sales) { at(row.k).gross += Number(row.gross); at(row.k).orders += Number(row.orders); }
  for (const row of goods) { at(row.k).pricedGoods += Number(row.priced); at(row.k).cost += Number(row.cost); }
  for (const row of returned) at(row.k).returns += Number(row.total);
  for (const row of returnedGoods) { at(row.k).returnedGoods += Number(row.goods); at(row.k).returnedProfit += Number(row.profit); }
  for (const row of expenses) at(row.k).expenses += Number(row.total);
  return { steps, unpriced: goods.reduce((sum, row) => sum + Number(row.unpriced), 0) };
}

async function paymentMethods(range: Range) {
  const list = await rows<{ method: string; amount: string }>(`select t.method, sum(t.amount) amount from payment_transactions t join orders o on o.id = t.order_id where t.status = 'PAID' and ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)} group by t.method order by amount desc`, [range.from, range.to]);
  return list.map((row) => ({ method: row.method, amount: Number(row.amount) }));
}
async function byShop(range: Range) {
  const list = await rows<{ shop: string | null; orders: number; sales: string; returns: string }>(`select b.name shop, sum(x.orders) orders, sum(x.sales) sales, sum(x.returns) returns from (
      select o.suggested_branch_id branch_id, 1 orders, o.total sales, 0 returns from orders o where ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)}
      union all select r.branch_id, 0, 0, r.total_amount from sale_returns r where r.created_at >= ? and r.created_at < ?${shop("r.branch_id", range)}
    ) x left join branches b on b.id = x.branch_id group by x.branch_id, b.name order by sales desc`, [range.from, range.to, range.from, range.to]);
  return list.map((row) => ({ shop: row.shop || "No shop yet", orders: Number(row.orders), sales: Number(row.sales) - Number(row.returns) }));
}
const shopList = (session: Session) => rows<{ id: number; name: string }>(`select id, name from branches where is_active = 1${session.role === "STAFF" ? ` and id = ${Number(session.homeBranchId)}` : ""} order by name`);
const iso = (unix: number | string) => new Date(Number(unix) * 1000).toISOString();

/** What has been sold so far today, with every till still open. */
export async function handleLiveSales(request: Request) {
  const auth = await requireTeamPermission(request, "SALES_LIVE_VIEW");
  if ("response" in auth) return auth.response;
  const scope = shopScope(auth.session, request);
  if ("response" in scope) return scope.response;
  const now = new Date();
  const today = kenyaDay(now);
  const range: Range = { from: dayStart(today), to: dayStart(addDays(today, 1)), branchId: scope.branchId };
  const before: Range = { ...range, from: dayStart(addDays(today, -1)), to: new Date(now.getTime() - 86_400_000) };
  const profit = canSeeProfit(auth.session.role, auth.session.permissions);
  const [hours, yesterday, methods, shops, channel, sessions, latest, branches] = await Promise.all([
    stepFigures(range, "hour"), stepFigures(before, "day"), paymentMethods(range), byShop(range),
    rows<{ till: string | null; website: string | null }>(`select sum(if(${AT_TILL}, o.total, 0)) till, sum(if(${AT_TILL}, 0, o.total)) website from orders o where ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)}`, [range.from, range.to]),
    rows<{ id: number; cashier: string; till: string; shop: string; opened: number; orders: number; sales: string }>(`select s.id, concat_ws(' ', u.first_name, u.last_name) cashier, t.name till, b.name shop, unix_timestamp(s.opened_at) opened, count(o.id) orders, coalesce(sum(o.total), 0) sales from pos_sessions s join users u on u.id = s.user_id join pos_tills t on t.id = s.till_id join branches b on b.id = s.branch_id left join orders o on o.pos_session_id = s.id and ${SOLD} where s.status = 'OPEN'${shop("s.branch_id", range)} group by s.id, u.first_name, u.last_name, t.name, b.name, s.opened_at order by s.opened_at`),
    rows<{ id: number; number: string; total: string; method: string; sold: number; shop: string | null; cashier: string | null; returned: string }>(`select o.id, o.order_number number, o.total, o.payment_method method, unix_timestamp(${SALE_DATE}) sold, b.name shop, if(${AT_TILL}, u.first_name, null) cashier, (select coalesce(sum(r.total_amount), 0) from sale_returns r where r.order_id = o.id) returned from orders o left join branches b on b.id = o.suggested_branch_id left join users u on u.id = o.cashier_id where ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)} order by ${SALE_DATE} desc, o.id desc limit 12`, [range.from, range.to]),
    shopList(auth.session),
  ]);
  const hourKeys = [...hours.steps.keys()].map(Number);
  const first = Math.min(8, ...hourKeys);
  const last = Math.max(Number(new Date(now.getTime() + 3 * 3_600_000).getUTCHours()), ...hourKeys, first);
  return json({
    at: now.toISOString(), day: today, branchId: scope.branchId, shops: branches,
    total: figures(addFigures([...hours.steps.values()]), profit),
    yesterdayByNow: figures(addFigures([...yesterday.steps.values()]), false).sales,
    tillSales: Number(channel[0]?.till || 0), websiteSales: Number(channel[0]?.website || 0),
    hours: Array.from({ length: last - first + 1 }, (_, index) => { const hour = String(first + index).padStart(2, "0"); return { hour: `${hour}:00`, ...figures(hours.steps.get(hour) ?? noFigures(), profit) }; }),
    methods, byShop: shops,
    sessions: sessions.map((row) => ({ ...row, orders: Number(row.orders), sales: Number(row.sales), opened: iso(row.opened) })),
    latest: latest.map((row) => ({ ...row, total: Number(row.total), returned: Number(row.returned), sold: iso(row.sold) })),
  }, { headers: { "Cache-Control": "no-store" } });
}

/** Sales, expenses and profit of any period, by day, month or year. */
export async function handleSalesReport(request: Request) {
  const auth = await requireTeamPermission(request, "SALES_REPORTS_VIEW");
  if ("response" in auth) return auth.response;
  const scope = shopScope(auth.session, request);
  if ("response" in scope) return scope.response;
  const query = new URL(request.url).searchParams;
  const today = kenyaDay(new Date());
  const to = query.get("to") || today;
  let from = query.get("from") || "";
  if (!isDay(to) || (from && !isDay(from))) return json({ error: "Choose valid dates." }, { status: 400 });
  if (!from) {
    const [oldest] = await rows<{ first: number | null }>(`select unix_timestamp(min(${SALE_DATE})) first from orders o where ${SOLD}${scope.branchId ? ` and o.suggested_branch_id = ${Number(scope.branchId)}` : ""}`);
    from = oldest?.first ? kenyaDay(new Date(Number(oldest.first) * 1000)) : to;
    if (from > to) from = to;
  }
  if (from > to) return json({ error: "The first day must come before the last day." }, { status: 400 });
  if (daysBetween(from, to) > 36_600) return json({ error: "Choose a shorter period." }, { status: 400 });
  const asked = query.get("group");
  const group: ReportGroup = asked === "day" || asked === "month" || asked === "year" ? asked : naturalGroup(from, to);
  if (group === "day" && daysBetween(from, to) > 400) return json({ error: "That is too many days to show one by one. Choose months or years." }, { status: 400 });
  const range: Range = { from: dayStart(from), to: dayStart(addDays(to, 1)), branchId: scope.branchId };
  const profit = canSeeProfit(auth.session.role, auth.session.permissions);
  const [period, methods, shops, products, expenses, extra, branches] = await Promise.all([
    stepFigures(range, group), paymentMethods(range), byShop(range),
    rows<{ product: string; units: string; sales: string }>(`select i.product_name product, sum(i.quantity) units, sum(i.line_total) sales from order_items i join orders o on o.id = i.order_id where ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)} group by i.product_name order by sales desc limit 2000`, [range.from, range.to]),
    rows<{ category: string; amount: string }>(`select e.category, sum(e.amount) amount from pos_expenses e where e.incurred_at >= ? and e.incurred_at < ?${shop("e.branch_id", range)} group by e.category order by amount desc limit 10`, [range.from, range.to]),
    rows<{ till: string | null; website: string | null; discount: string | null; vat: string | null; delivery: string | null }>(`select sum(if(${AT_TILL}, o.total, 0)) till, sum(if(${AT_TILL}, 0, o.total)) website, sum(o.discount) discount, sum(o.vat) vat, sum(o.delivery_fee) delivery from orders o where ${SOLD} and ${SALE_DATE} >= ? and ${SALE_DATE} < ?${shop("o.suggested_branch_id", range)}`, [range.from, range.to]),
    shopList(auth.session),
  ]);
  return json({
    from, to, group, branchId: scope.branchId, shops: branches, showsProfit: profit,
    total: figures(addFigures([...period.steps.values()]), profit),
    // Goods sold without a known buying price: counted as sales, left out of profit.
    unpricedSales: profit ? Math.round(period.unpriced * 100) / 100 : null,
    steps: bucketKeys(from, to, group).map((key) => ({ key, ...figures(period.steps.get(key) ?? noFigures(), profit) })),
    methods, byShop: shops,
    products: products.map((row) => ({ product: row.product, units: Number(row.units), sales: Number(row.sales) })),
    expenses: expenses.map((row) => ({ category: row.category, amount: Number(row.amount) })),
    tillSales: Number(extra[0]?.till || 0), websiteSales: Number(extra[0]?.website || 0), discounts: Number(extra[0]?.discount || 0), vat: Number(extra[0]?.vat || 0), delivery: Number(extra[0]?.delivery || 0),
  });
}
