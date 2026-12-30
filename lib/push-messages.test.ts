import assert from "node:assert/strict";
import test from "node:test";
import { isPushEndpoint, pushNote } from "./push-messages.ts";
import { customerNotificationEvents } from "./notification-events.ts";

test("only real browser notification services are contacted", () => {
  for (const good of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-am3p.notify.windows.com/w/?token=x"]) assert.equal(isPushEndpoint(good), true, good);
  for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://evilpush.apple.com/x", "", "x"]) assert.equal(isPushEndpoint(bad), false, bad);
});

test("a note names the order and opens its page", () => {
  assert.deepEqual(pushNote("ORDER_OUT_FOR_DELIVERY", "/account/orders/7", "HF-WEB-0007"), { title: "Out for delivery", body: "HF-WEB-0007 is on its way to you.", path: "/account/orders/7", tag: "/account/orders/7" });
});

test("every note is short, complete and says nothing medical", () => {
  let count = 0;
  for (const { id } of customerNotificationEvents) {
    const note = pushNote(id, "/account");
    if (!note) continue;
    count += 1;
    assert.ok(note.title.length <= 40 && note.body.length <= 90, id);
    assert.doesNotMatch(note.title + note.body, /[{}]|medicine|prescription|doctor|symptom|declined/i, id);
  }
  assert.equal(count, 17);
  assert.equal(pushNote("ORDER_PLACED", "/account"), null);
});
