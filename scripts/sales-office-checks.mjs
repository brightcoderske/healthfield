// The sales office end to end: live sales, period reports, returns, past sales, customer history and
// several open tills. Run by test-offline-till.mjs --office, which gives it the made-up shop and Chrome.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export async function officeChecks({ q, one, page, press, type, sees, until, goto, signIn, sell, check, picture, stock, product, people }) {
  const PANADOL = "Panadol Extra Tablets", VITAMIN = "Vitamin C 1000mg";
  const DRAWER = '[class*="drawer"]';
  /** As the signed-in person, through the website itself. */
  const api = (path, body, method = body === undefined ? "GET" : "POST") => page(async (path, body, method) => {
    const response = await fetch(path, { method, ...(body === null ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, path, body ?? null, method);
  const good = async (...asked) => { const answer = await api(...asked); assert.ok(answer.status >= 200 && answer.status < 300, `${asked[0]} answered ${answer.status}: ${JSON.stringify(answer.body)}`); return answer.body; };
  const choose = (label, value) => until(`the choice ${label}`, () => page((label, value) => {
    const field = [...document.querySelectorAll("label")].filter((item) => item.innerText.startsWith(label)).at(-1)?.querySelector("select");
    if (!field || ![...field.options].some((option) => option.value === value)) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("change", { bubbles: true })); return true;
  }, label, value));
  const kenya = (offsetDays = 0) => new Date(Date.now() + 3 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
  const today = kenya(), yesterday = kenya(-1), lastYear = kenya(-300);
  const openTill = async () => { await type("form label:nth-of-type(3) input", "100"); await type("form label:nth-of-type(4) input", "1000"); await press("Open session"); await sees("Start a new sale"); };
  const report = (from, to, group) => good(`/api/reports/sales?from=${from}&to=${to}${group ? `&group=${group}` : ""}`);
  let session, first;

  // Known buying price for one product only, so that goods without one can be seen left out of the profit.
  await q("UPDATE products SET cost_price = NULL"); await q("UPDATE products SET cost_price = 80 WHERE id = ?", [product[PANADOL]]);
  const panadol = Number((await one("SELECT COALESCE(discount_price, price) AS price FROM products WHERE id = ?", [product[PANADOL]])).price);
  const vitamin = Number((await one("SELECT COALESCE(discount_price, price) AS price FROM products WHERE id = ?", [product[VITAMIN]])).price);
  for (const permission of ["POS_MULTI_TILL", "SALES_BACKDATE", "SALES_LIVE_VIEW", "SALES_REPORTS_VIEW", "PROFIT_VIEW", "SALES_RETURN", "SALES_REVERSE", "CUSTOMER_HISTORY_VIEW"]) await q("INSERT INTO staff_permissions (user_id, permission) VALUES (?, ?)", [people.amina, permission]);

  await check("the day's sales show live in the till, with the session still open", async () => {
    await signIn("amina@example.test"); await goto("/staff/sales"); await sees("Open your cashier session"); await openTill();
    session = await one("SELECT * FROM pos_sessions WHERE status = 'OPEN'");
    assert.match(session.session_number, new RegExp(`^POS-AMINA-${today.replaceAll("-", "")}-[0-9A-F]{5}$`), "named after the cashier and the day");
    await sell([PANADOL, PANADOL, PANADOL], { customer: ["Wanjiku Test", "0712 345 678"] }); await sees("Sale complete"); await press("New sale");
    await sell([VITAMIN]); await sees("Sale complete"); await press("New sale");
    first = (await one("SELECT id FROM orders ORDER BY id LIMIT 1")).id;
    await press("Today, live"); await sees("Sold so far today"); await sees(`KES ${(3 * panadol + vitamin).toLocaleString("en-KE")}`); await sleep(300); await picture("office-live");
    const live = await good("/api/reports/live");
    assert.equal(live.total.sales, 3 * panadol + vitamin); assert.equal(live.total.orders, 2);
    assert.equal(live.total.grossProfit, 3 * (panadol - 80), "goods without a buying price are left out");
    assert.equal(live.sessions.length, 1); assert.equal(live.sessions[0].sales, live.total.sales);
    // A sale in the list opens, and the way back leads to the list.
    await press(`Open sale ${(await one("SELECT order_number AS n FROM orders WHERE id = ?", [first])).n}`); await sees("Wanjiku Test"); await sees(PANADOL); await sleep(200); await picture("office-sale-opened");
    await press("All sales"); await sees("Sold so far today");
    await press("Close", DRAWER);
  });

  await check("paying: customer and method are in the payment window, which can fill the screen", async () => {
    const saleSide = () => page(() => document.querySelector('[class*="sale"] [class*="cart"]').closest("aside,section").innerText);
    assert.ok(!/Walk-in customer|Add details|M-PESA prompt/.test(await saleSide()), "the current sale has only the sale");
    await until("a product", () => page((name) => { const tile = [...document.querySelectorAll('[aria-label="Products"] button')].find((item) => item.querySelector("strong")?.innerText === name); tile?.click(); return Boolean(tile); }, PANADOL));
    await sleep(200); await picture("office-current-sale");
    await press("Pay Now"); await sleep(200); await picture("office-pay");
    const width = () => page(() => Math.round(document.querySelector('form[class*="sheet"]').getBoundingClientRect().width));
    const small = await width(); await press("Make this window fill the screen"); const big = await width(); assert.ok(small < 600 && big > 1300, `${small} then ${big}`);
    await picture("office-pay-big"); await press("Make this window compact"); assert.equal(await width(), small);
    await press("Close", "form"); await press("Clear"); await sees("Start a new sale");
  });

  await check("goods brought back: money out of the drawer, the original sale untouched, never twice", async () => {
    await press("Returns"); await sees("Latest sales");
    await until("the first sale", () => page(() => { const open = [...document.querySelectorAll("tr")].find((row) => row.innerText.includes("Wanjiku Test"))?.querySelector("button"); open?.click(); return Boolean(open); }));
    await press("Return goods"); await type('input[aria-label^="How many of"]', "1"); await type('input[placeholder="e.g. Wrong strength"]', "Wrong strength"); await sleep(200); await picture("office-return");
    await press("Record return"); await sees("This cannot be undone"); await press("Yes, record this return"); await sees("Return RET-TST-");
    const row = await one("SELECT * FROM sale_returns");
    assert.equal(Number(row.total_amount), panadol); assert.equal(row.refund_method, "CASH"); assert.equal(row.session_id, session.id);
    assert.deepEqual(await stock(product[PANADOL]), { available: 17, reserved: 0 }, "not ticked, so not back on the shelf");
    assert.equal(Number((await one("SELECT total FROM orders WHERE id = ?", [first])).total), 3 * panadol);
    await press("Close", DRAWER);
    assert.equal((await good("/api/pos/state")).totals.expectedCash, 1000 + 2 * panadol + vitamin);
    const live = await good("/api/reports/live");
    assert.equal(live.total.sales, 2 * panadol + vitamin); assert.equal(live.total.grossProfit, 3 * (panadol - 80) - panadol, "a thrown away box is a loss of its whole price");
    const line = (await one("SELECT id FROM order_items WHERE order_id = ?", [first])).id;
    const ask = { kind: "RETURN", token: randomUUID(), reason: "Changed mind", refundMethod: "OTHER", items: [{ id: line, quantity: 1, restock: true }], expectedTotal: panadol };
    const many = await Promise.all(Array.from({ length: 5 }, () => api(`/api/sales/${first}/returns`, ask)));
    assert.ok(many.every(({ status }) => status === 200 || status === 201), JSON.stringify(many));
    assert.equal((await one("SELECT COUNT(*) AS n FROM sale_returns")).n, 2, "five requests, one return");
    assert.deepEqual(await stock(product[PANADOL]), { available: 18, reserved: 0 });
    assert.equal((await api(`/api/sales/${first}/returns`, { ...ask, token: randomUUID(), items: [{ id: line, quantity: 2, restock: true }], expectedTotal: 2 * panadol })).status, 409, "more than is left");
  });

  await check("a whole sale is reversed once, and its goods go back on the shelf", async () => {
    const order = await one("SELECT o.id, i.id AS line FROM orders o JOIN order_items i ON i.order_id = o.id WHERE i.product_id = ?", [product[VITAMIN]]);
    const ask = () => ({ kind: "REVERSAL", token: randomUUID(), reason: "Entered by mistake", refundMethod: "CASH", drawerId: session.id, items: [{ id: order.line, quantity: 1, restock: true }], expectedTotal: vitamin });
    const both = await Promise.all([api(`/api/sales/${order.id}/returns`, ask()), api(`/api/sales/${order.id}/returns`, ask())]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409], "two people at once: only one gives the money back");
    assert.deepEqual(await stock(product[VITAMIN]), { available: 20, reserved: 0 });
    assert.equal((await good("/api/reports/live")).total.sales, panadol);
    assert.equal((await good("/api/pos/state")).totals.expectedCash, 1000 + 2 * panadol);
  });

  await check("a past sale counts on the day it was made, and keeps the day it was entered", async () => {
    const before = await good("/api/reports/live");
    await press("Past sale"); await sees("Sold on (Kenya time)");
    await type('input[type="datetime-local"]', `${yesterday}T10:30`); await type('input[placeholder="e.g. Power cut"]', "Power cut");
    await page(() => document.querySelector('[class*="pastCash"] input').click());
    await sleep(200); for (const name of [PANADOL, PANADOL]) await until("the product", () => page((name) => { const tile = [...document.querySelectorAll('[aria-label="Products"] button')].find((item) => item.querySelector("strong")?.innerText === name); tile?.click(); return Boolean(tile); }, name));
    await sleep(200); await picture("office-past-sale");
    await press("Pay Now"); await press("Cash", "form"); await press("Exact"); await press("Record past sale"); await sees("Past sale recorded"); await press("New sale");
    await sees("Sold on (Kenya time)"); await press("End past sales"); await sees("Current sale");
    const past = await one("SELECT o.*, DATE_FORMAT(CONVERT_TZ(o.transacted_at, @@session.time_zone, '+03:00'), '%Y-%m-%d %H:%i') AS sold, p.reason, p.cash_session_id, p.cash_amount, TIMESTAMPDIFF(SECOND, p.entered_at, NOW()) AS age FROM pos_backdated_sales p JOIN orders o ON o.id = p.order_id");
    assert.equal(past.sold, `${yesterday} 10:30`); assert.ok(past.age < 60); assert.equal(past.reason, "Power cut"); assert.equal(past.pos_session_id, null); assert.equal(past.payment_status, "PAID");
    assert.equal(past.cash_session_id, session.id);
    assert.deepEqual(await stock(product[PANADOL]), { available: 16, reserved: 0 });
    assert.equal((await good("/api/reports/live")).total.sales, before.total.sales, "today's sales did not change");
    assert.equal((await report(yesterday, yesterday)).total.sales, 2 * panadol);
    const state = await good("/api/pos/state");
    assert.equal(state.totals.expectedCash, 1000 + 4 * panadol, "the drawer holds its cash"); assert.equal(state.totals.sales, 3 * panadol + vitamin, "the session's own sales did not change");
    const sale = { id: randomUUID(), sessionId: session.id, reason: "Power cut", cashInDrawer: false, discountAmount: 0, vatRate: 0, prescriptionSeen: false, items: [{ productId: product[VITAMIN], name: VITAMIN, quantity: 1, unitPrice: vitamin, shelfPrice: vitamin }], total: vitamin, payments: [{ method: "CASH", amount: vitamin }] };
    assert.equal((await api("/api/pos/backdated-sales", { ...sale, soldAt: new Date(Date.now() + 3_600_000).toISOString() })).status, 400, "not in the future");
    const old = { ...sale, soldAt: `${lastYear}T09:00:00+03:00` };
    const many = await Promise.all(Array.from({ length: 5 }, () => api("/api/pos/backdated-sales", old)));
    assert.ok(many.every(({ status }) => status === 200 || status === 201), JSON.stringify(many));
    assert.equal((await one("SELECT COUNT(*) AS n FROM pos_backdated_sales")).n, 2, "five requests, one sale");
    // A code Safaricom reported is matched; one it does not know does not count as money.
    await q("INSERT INTO mpesa_incoming_payments (receipt_number, amount, phone, payer_name) VALUES ('TLV4K7M2QA', ?, '254722000111', 'KAMAU TEST')", [vitamin]);
    const coded = (code) => good("/api/pos/backdated-sales", { ...sale, id: randomUUID(), soldAt: `${yesterday}T12:00:00+03:00`, payments: [{ method: "MANUAL_MPESA", amount: vitamin, code }] });
    assert.equal((await coded("TLV4K7M2QA")).paid, true); assert.equal((await coded("TLV4K7M2QX")).paid, false);
    assert.equal((await report(yesterday, yesterday)).total.sales, 2 * panadol + vitamin);
  });

  await check("reports for a day, months and years compare sales, expenses and profit", async () => {
    await good("/api/pos/expenses", { sessionId: session.id, category: "Transport", description: "Rider", amount: 50, paymentMethod: "CASH" });
    const all = await report("", today, "year");
    assert.equal(all.total.sales, panadol + 2 * panadol + 2 * vitamin); assert.equal(all.total.expenses, 50);
    assert.equal(all.total.netProfit, all.total.grossProfit - 50);
    assert.equal(all.steps.reduce((sum, step) => sum + step.sales, 0), all.total.sales, "the years add up");
    for (const [from, to, group] of [[yesterday, today, "day"], [lastYear, today, "month"], [`${Number(today.slice(0, 4)) - 4}-01-01`, today, "year"]]) { const part = await report(from, to, group); assert.equal(part.steps.reduce((sum, step) => sum + step.sales, 0), part.total.sales); assert.equal(part.group, group); }
    assert.equal((await api("/api/reports/sales?from=2020-01-01&to=2026-12-31&group=day")).status, 400, "too many days one by one");
    await goto("/staff/reports?tab=reports"); await sees("Profit after expenses"); await choose("Period", "all"); await sees("Goods sold without", 1).catch(() => {}); await sleep(600); await picture("office-report");
    await press("Profit and expenses"); await sees("Profit margin"); await press("Sales and profit"); await sleep(300); await picture("office-report-profit");
  });

  await check("a returning customer is found by phone, name or M-PESA message", async () => {
    const find = async (text) => (await good("/api/customers/history", { q: text })).people;
    for (const text of ["0712345678", "+254 712 345 678", "254712345678", "wanjiku"]) { const found = await find(text); assert.equal(found.length, 1, text); assert.equal(found[0].person, "p0712345678"); }
    const payer = await find("TLV4K7M2QA Confirmed. Ksh paid to HEALTHFIELD"); assert.equal(payer.length, 1); assert.equal(payer[0].phone, "0722000111");
    assert.equal((await find("0733999888")).length, 0); assert.equal((await find("%")).length, 0);
    const history = await good("/api/customers/history", { person: "p0712345678" });
    assert.equal(history.purchases.length, 1); assert.deepEqual(history.purchases[0].items.map(({ name, quantity, returned }) => [name, quantity, returned]), [[PANADOL, 3, 2]]);
    assert.equal((await one("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'CUSTOMER_HISTORY_VIEWED'")).n, 1);
    assert.equal((await one("SELECT COUNT(*) AS n FROM orders WHERE customer_id IS NOT NULL")).n, 0, "nothing was put in anyone's online account");
    await goto("/staff/sales"); await sees("Continue this cashier session?"); await press("Continue session"); await sees("Start a new sale");
    await press("Customers"); await type('input[aria-label="Find a customer"]', "0712345678"); await press("Find customer"); await press("See purchases"); await sees("sold by Amina"); await picture("office-history");
    await press("Use for this sale"); await sees("Wanjiku Test · 0712345678");
  });

  await check("another till opens while the first is still running, each with its own sales", async () => {
    await goto("/staff/sales"); await sees("Continue this cashier session?"); await press("Continue session"); await sees("Start a new sale");
    await press("Switch till"); await sees("Continue this cashier session?"); await press("Open another till"); await sees("The tills you already have open stay open"); await openTill(); await sees("Till 2");
    const open = await q("SELECT id, till_id FROM pos_sessions WHERE status = 'OPEN' ORDER BY id"); assert.deepEqual(open.map((row) => row.till_id), [1, 2]);
    await sell([VITAMIN]); await sees("Sale complete"); await press("New sale");
    assert.equal((await one("SELECT pos_session_id AS session FROM orders ORDER BY orders.id DESC LIMIT 1")).session, open[1].id);
    await press("Switch till"); await sees("Your other open tills"); await picture("office-tills"); await press("Use this till"); await sees("Start a new sale"); await sees("Test shop · Till 1");
    await sell([PANADOL]); await sees("Sale complete"); await press("New sale");
    assert.equal((await one("SELECT pos_session_id AS session FROM orders ORDER BY orders.id DESC LIMIT 1")).session, open[0].id);
    await goto("/pos"); await sees("Continue this cashier session?"); assert.equal(await page(() => document.querySelector('[class*="existingSessionDetails"]').innerText.includes("Till 1")), true, "this computer stays the till it was");
    assert.equal((await api("/api/pos/sessions", { branchId: 1, tillId: 1, openingFloat: 0, openingCash: 0 })).status, 409, "not the same till twice");
    assert.equal((await good("/api/reports/live")).sessions.length, 2);
    // Closing one leaves the other open, and never moves the cashier there unasked.
    const expected = (await good(`/api/pos/state?sessionId=${open[1].id}`)).totals.expectedCash; assert.equal(expected, 1000 + vitamin);
    await good(`/api/pos/sessions/${open[1].id}/close`, { actualCash: expected });
    // The drawer: opening cash, five boxes sold for cash of which two on an earlier day, one refund and one expense.
    await good(`/api/pos/sessions/${open[0].id}/close`, { actualCash: 1000 + 5 * panadol - 50 });
    const counted = await one("SELECT expected_cash, cash_difference FROM pos_sessions WHERE id = ?", [open[0].id]); assert.equal(Number(counted.expected_cash), 1000 + 5 * panadol - 50); assert.equal(Number(counted.cash_difference), 0);
  });

  await check("stock is listed by invoice, opens with its picture, and can be entered for an earlier day", async () => {
    const product2 = product[VITAMIN], png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await signIn("amina@example.test"); await goto("/staff/sales"); await sees("Open your cashier session"); await openTill();
    const open = (await one("SELECT id FROM pos_sessions WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1")).id, before = (await stock(product2)).available;
    const receive = (fields, picture) => page(async (fields, picture) => {
      const form = new FormData(); for (const [name, value] of Object.entries(fields)) form.set(name, value);
      if (picture) form.set("receiptImage", new File([Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))], "invoice.png", { type: "image/png" }));
      const answer = await fetch("/api/pos/stock-receipts", { method: "POST", body: form }); return { status: answer.status, body: await answer.json() };
    }, fields, picture ?? null);
    const goods = (price) => JSON.stringify([{ productId: product2, quantity: 5, buyingPrice: price, batchNumber: "B1", expiryDate: "2029-05-31" }, { productId: product[PANADOL], quantity: 2, buyingPrice: 70, batchNumber: "", expiryDate: null }]);
    const now = await receive({ sessionId: open, supplierName: "Dawa  Supplies", supplierPhone: "0700111222", supplierInvoice: "INV-9", items: goods(600) }, png); assert.equal(now.status, 201, JSON.stringify(now));
    for (const day of [kenya(1), "2020-01-01", "nonsense"]) assert.equal((await receive({ sessionId: open, receivedOn: day, supplierName: "X", items: goods(1) })).status, 400, day);
    // Typed in by hand, for yesterday, from the same supplier: the contact comes by itself.
    await press("Receive stock"); await sees("Expiry date"); await press("Refresh products"); await until("suppliers", () => page(() => document.querySelectorAll("#pos-suppliers option").length > 0));
    await type('input[list="pos-suppliers"]', "dawa supplies "); await until("the contact", () => page(() => document.querySelector(`[class*="drawer"] input[type="tel"]`).value === "0700111222"));
    await type(`${DRAWER} input[type="date"]:not([aria-label])`, yesterday); await sees("Recorded on this earlier day");
    await page((id) => { const field = document.querySelector('select[aria-label="Product 1"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(field, String(id)); field.dispatchEvent(new Event("change", { bubbles: true })); }, product2);
    await type('input[aria-label="Quantity 1"]', "3"); await type('input[aria-label="Buying price 1"]', "500"); await sleep(200); await picture("office-receive-stock");
    await page(() => document.querySelector('input[list="pos-suppliers"]').form.requestSubmit()); await sees("Stock is updated");
    assert.equal((await stock(product2)).available, before + 8);
    assert.equal(Number((await one("SELECT cost_price AS c FROM products WHERE id = ?", [product2])).c), 600, "an older delivery does not replace the newer price");
    const late = await one("SELECT DATE_FORMAT(CONVERT_TZ(received_at, @@session.time_zone, '+03:00'), '%Y-%m-%d') AS d, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM pos_stock_receipts ORDER BY id DESC LIMIT 1"); assert.equal(late.d, yesterday); assert.ok(late.age < 60, "the day it was entered is kept");
    await press("Close", DRAWER); await press("Reports"); await press("Cashiers, stock and sessions"); await sees("Stock received, by invoice"); await sees("INV-9");
    const rows = await page(() => [...document.querySelectorAll('[class*="invoices"] tbody tr')].map((row) => row.innerText)); assert.equal(rows.length, 2, "one row for each invoice"); assert.ok(rows[0].includes("INV-9"), "the latest received first");
    await sleep(200); await picture("office-invoices");
    await page(() => document.querySelector('[class*="invoices"] tbody tr button').click()); await sees("Supplier contact"); await sees("0700111222"); await sees("31 May 2029");
    await until("the picture", () => page(() => document.querySelector('[class*="invoicePaper"] img')?.naturalWidth > 0)); await sleep(200); await picture("office-invoice");
    await press("All invoices"); await sees("Stock received, by invoice"); await press("Close", DRAWER);
    await q("UPDATE pos_sessions SET status = 'CLOSED', closed_at = NOW() WHERE id = ?", [open]);
  });

  await check("the best-selling list opens to every product sold", async () => {
    const order = (await one("SELECT id FROM orders WHERE payment_status = 'PAID' ORDER BY id DESC LIMIT 1")).id;
    const columns = (await q("SHOW COLUMNS FROM order_items")).map(({ Field }) => Field).filter((name) => name !== "id" && name !== "product_id");
    for (let n = 1; n <= 12; n++) await q(`INSERT INTO order_items (${columns.join(", ")}) SELECT ${columns.map((name) => name === "product_name" ? "?" : name).join(", ")} FROM order_items WHERE order_id = ? ORDER BY id LIMIT 1`, [`Made-up product ${n}`, order]);
    const sold = (await report(today, today)).products.length; assert.ok(sold > 10, `${sold} products`);
    await goto("/staff/reports?tab=reports"); await sees("Best-selling products"); await choose("Period", "today"); await press(`See all ${sold}`); await sees(`All ${sold} products sold`); await sleep(200); await picture("office-see-all");
  });

  await check("a customer becomes staff with their own account; only administrators can do it", async () => {
    const hash = (await one("SELECT password_hash AS h FROM users WHERE id = ?", [people.brian])).h;
    const customer = async (email, first, phone) => (await q("INSERT INTO users (email, password_hash, role, first_name, last_name, phone, is_active, email_verified_at) VALUES (?, ?, 'CUSTOMER', ?, 'Buyer', ?, 1, NOW())", [email, hash, first, phone])).insertId;
    const carol = await customer("carol@example.test", "Carol", "0711222333"), dan = await customer("dan@example.test", "Dan", "0711222444");
    await signIn("amina@example.test"); assert.ok([401, 403].includes((await api("/api/staff/customers", { q: "carol" })).status)); assert.ok([401, 403].includes((await api("/api/staff", { customerId: carol, role: "STAFF", homeBranchId: 1 })).status));
    await signIn("carol@example.test"); assert.ok([401, 403].includes((await api("/api/staff", { customerId: carol, role: "STAFF", homeBranchId: 1 })).status), "not by themselves");
    await signIn("owner@example.test"); assert.equal((await api("/api/staff", { customerId: dan, role: "ADMIN" })).status, 403, "only the owner makes administrators");
    assert.equal((await api("/api/staff", { customerId: dan, role: "STAFF" })).status, 400, "a shop is needed");
    await goto("/admin/staff"); await press("Add staff"); await press("Existing customer"); await type(".staff-find input", "0711 222 333"); await press("Find");
    await until("Carol", () => page(() => { const found = [...document.querySelectorAll(".staff-find li button")]; found[0]?.click(); return found.length === 1; }));
    await sees("carol@example.test"); await choose("Assigned store", "1"); await sleep(200); await picture("office-make-staff"); await press("Make staff"); await sees("Carol Buyer is now staff");
    const person = await one("SELECT role, home_branch_id AS shop, password_hash AS h FROM users WHERE id = ?", [carol]); assert.deepEqual(person, { role: "STAFF", shop: 1, h: hash });
    assert.equal((await one("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL", [carol])).n, 0, "signed out everywhere");
    assert.equal((await api("/api/staff", { customerId: carol, role: "STAFF", homeBranchId: 1 })).status, 409, "not twice");
    await signIn("carol@example.test"); await goto("/staff"); await until("the staff area", () => page(() => location.pathname.startsWith("/staff")));
  });

  await check("every new feature is refused without its permission, and only the owner hands out profit", async () => {
    await signIn("brian@example.test");
    for (const [path, body] of [["/api/reports/live"], [`/api/reports/sales?from=${today}&to=${today}`], [`/api/pos/reports?from=${today}&to=${today}`], ["/api/sales", { q: "" }], [`/api/sales/${first}`], ["/api/customers/history", { q: "wanjiku" }], ["/api/pos/backdated-sales", {}]]) assert.equal((await api(path, body)).status, 403, path);
    for (const kind of ["RETURN", "REVERSAL"]) assert.equal((await api(`/api/sales/${first}/returns`, { kind, token: randomUUID(), reason: "Not allowed", refundMethod: "OTHER", items: [], expectedTotal: 1 })).status, 403, kind);
    await goto("/staff/reports"); await until("the refusal", () => page(() => location.pathname === "/unauthorized"));
    await goto("/pos"); await sees("Open your cashier session"); await openTill();
    for (const words of ["Today, live", "Past sale", "Returns", "Customers", "Switch till", "Reports"]) assert.equal(await page((words) => [...document.querySelectorAll('nav[aria-label="Point of sale"] button')].some((item) => item.innerText.trim() === words), words), false, words);
    assert.equal((await good("/api/pos/state")).totals.profit, null);
    assert.equal((await api("/api/pos/sessions", { branchId: 1, tillId: 2, openingFloat: 0, openingCash: 0 })).status, 409, "one till at a time without the permission");
    await signIn("owner@example.test"); await goto("/admin/reports"); await sees("Sold so far today");
    assert.equal((await good("/api/reports/live")).total.grossProfit, null, "administrators do not see profit");
    const give = (permissions) => api(`/api/staff/${people.brian}/permissions`, { permissions }, "PATCH");
    assert.equal((await give(["POS_USE", "PROFIT_VIEW"])).status, 403); assert.equal((await give(["POS_USE", "SALES_LIVE_VIEW"])).status, 200);
    await signIn("brian@example.test"); assert.equal((await api("/api/reports/live")).status, 200);
    const seen = await good(`/api/sales/${first}`); assert.equal(seen.phone, ""); assert.equal(seen.mayReturn, false); assert.equal(seen.mayReverse, false);
    const invoice = (await one("SELECT id FROM pos_stock_receipts ORDER BY id LIMIT 1")).id; for (const end of ["", "/image"]) assert.equal((await api(`/api/pos/stock-receipts/${invoice}${end}`)).status, 404, "another person's invoice"); assert.equal((await api("/api/customers/history", { q: "wanjiku" })).status, 403);
  });
}
