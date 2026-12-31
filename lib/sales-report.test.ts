import assert from "node:assert/strict";
import test from "node:test";
import { addFigures, bucketKeys, bucketLabel, figures, isDay, kenyaDay, naturalGroup, noFigures, periodDays } from "./sales-report.ts";

test("a day is a Kenyan day", () => {
  assert.equal(kenyaDay(new Date("2026-12-31T21:30:00Z")), "2027-01-01");
  assert.equal(kenyaDay(new Date("2026-12-31T20:59:00Z")), "2026-12-31");
  assert.equal(isDay("2026-02-30"), false); assert.equal(isDay("2026-02-28"), true); assert.equal(isDay("x"), false);
});

test("periods", () => {
  assert.deepEqual(periodDays("lastMonth", "2027-01-15"), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(periodDays("lastYear", "2027-01-15"), { from: "2026-01-01", to: "2026-12-31" });
  assert.deepEqual(periodDays("last7", "2027-01-03"), { from: "2026-12-28", to: "2027-01-03" });
  assert.equal(periodDays("all", "2027-01-03").from, "");
});

test("steps cover the period without gaps", () => {
  assert.deepEqual(bucketKeys("2026-12-30", "2027-01-02", "day"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.deepEqual(bucketKeys("2026-11-30", "2027-01-02", "month"), ["2026-11", "2026-12", "2027-01"]);
  assert.deepEqual(bucketKeys("2025-11-30", "2027-01-02", "year"), ["2025", "2026", "2027"]);
  assert.equal(naturalGroup("2026-12-01", "2026-12-31"), "day"); assert.equal(naturalGroup("2026-01-01", "2026-12-31"), "month"); assert.equal(naturalGroup("2020-01-01", "2026-12-31"), "year");
  assert.equal(bucketLabel("2026-12", "month"), "Dec 2026"); assert.equal(bucketLabel("2026-12-03", "day"), "3 Dec");
});

test("returns lower sales and profit; expenses lower only net profit", () => {
  // Goods of 1,000 that cost 700, plus 160 VAT. One of them, 100 that cost 70, came back to the shelf.
  const day = { ...noFigures(), gross: 1160, orders: 2, pricedGoods: 1000, cost: 700, returns: 116, returnedGoods: 100, returnedProfit: 30, expenses: 50 };
  assert.deepEqual(figures(day, true), { sales: 1044, orders: 2, returns: 116, expenses: 50, grossProfit: 270, netProfit: 220, marginPercent: 30 });
  assert.deepEqual(figures(addFigures([day, day]), false), { sales: 2088, orders: 4, returns: 232, expenses: 100, grossProfit: null, netProfit: null, marginPercent: null });
});
