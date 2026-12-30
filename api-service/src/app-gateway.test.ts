import assert from "node:assert/strict";
import test from "node:test";
import { appRoute, shapeForApp } from "./app-gateway.ts";

const get = (path: string) => appRoute("GET", `/v1/app/${path}`);

test("customer routes map to the routes the website uses", () => {
  assert.equal(get("home")?.pathname, "/v1/views/home");
  assert.equal(get("products/12")?.pathname, "/v1/views/products/12");
  assert.equal(get("account/orders/7")?.pathname, "/v1/views/account/orders/7");
  assert.equal(appRoute("POST", "/v1/app/auth/login")?.pathname, "/v1/auth/login");
});

test("everything else does not exist", () => {
  for (const path of ["admin/orders", "admin/customers", "staff", "walk-in-sale", "merchant", "customers", "catalogue", "views/home", "home/../admin/orders", "products/1/variants", "", "auth/login"])
    assert.equal(get(path), null, path);
  for (const path of ["orders/1", "orders/1/received", "prescriptions/1", "prescriptions/1/checkout", "payments/manual", "delivery/bands", "products", "staff", "auth/two-factor", "auth/upload-token", "pos/sessions", "home"])
    assert.equal(appRoute("POST", `/v1/app/${path}`), null, path);
  for (const method of ["DELETE", "PATCH", "PUT"]) for (const path of ["account/orders/7", "orders", "orders/7", "prescriptions/7"]) assert.equal(appRoute(method, `/v1/app/${path}`), null);
});

test("private columns never reach the app, including ones nobody has listed", async () => {
  const secret = { costPrice: "10", costPriceEstimated: false, unitCost: "10", checkoutToken: "t", cashierId: 3, barcode: "b", addedLater: "x" };
  const row = { id: 1, name: "Panadol", price: "50.00", ...secret };
  const cases: Array<[string, unknown]> = [
    ["home", { catalog: [row], categories: [row], contact: { phone: "1", ...secret } }],
    ["search", { products: [row], similar: [row] }],
    ["browse", { products: [row] }],
    ["products/1", { product: row, variants: [row], related: [row], reviews: [row] }],
    ["account", { orders: [row], prescriptions: [row] }],
    ["account/orders/1", { order: row, items: [row] }],
    ["account/prescriptions/1", { request: { ...row, storageKey: "k" }, items: [row], order: row, customer: row }],
    ["checkout", { customer: row, vat: row, payment: row, delivery: { mapsApiKey: "k" }, catalog: [row] }],
  ];
  for (const [path, body] of cases) {
    const text = await (await shapeForApp(get(path)!, Response.json(body))).text();
    for (const field of Object.keys(secret)) assert.ok(!text.includes(`"${field}"`), `${path} leaked ${field}`);
  }
  const detail = await (await shapeForApp(get("products/1")!, Response.json({ product: row }))).json() as { product: { name: string } };
  assert.equal(detail.product.name, "Panadol");
});

test("errors pass through with their status", async () => {
  const response = await shapeForApp(get("products/1")!, Response.json({ error: "Product not found." }, { status: 404 }));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Product not found." });
});

test("the editor's own formatting marks are turned into plain markup", async () => {
  const body = { product: { id: 1, description: "{b|Dawa} is medicine\n1. One\n2. Two" } };
  const { product } = await (await shapeForApp(get("products/1")!, Response.json(body))).json() as { product: { description: string } };
  assert.equal(product.description, "<p><strong>Dawa</strong> is medicine</p><ol><li>One</li><li>Two</li></ol>");
});
