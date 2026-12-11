import test from "node:test";
import assert from "node:assert/strict";
import { toHamu, daysTogether } from "./public/hamu.js";
import { generateVapidKeys, vapidAuthHeader } from "./src/push.js";

test("はむ語変換", () => {
  assert.equal(toHamu("今日は楽しかった。また行こうね！"), "今日は楽しかったはむ。また行こうねはむ！");
  assert.equal(toHamu("幸せはむ"), "幸せはむ");
  assert.equal(toHamu("ね☺️"), "ねはむ☺️");
  assert.equal(toHamu("おはよう\nおやすみ"), "おはようはむ\nおやすみはむ");
});

test("記念日カウント", () => {
  assert.equal(daysTogether("2026-01-01", new Date(2026, 0, 1, 12)), 1);
  assert.equal(daysTogether("2026-01-01", new Date(2026, 3, 10, 12)), 100);
  assert.equal(daysTogether("bad"), null);
});

test("VAPID 署名が公開鍵で検証できる", async () => {
  const keys = await generateVapidKeys();
  const header = await vapidAuthHeader("https://push.example.com/send/abc", "https://app.example.com", keys);
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, keys.publicKey);
  const [h, b, s] = jwt.split(".");
  const dec = (x) => Buffer.from(x, "base64url");
  assert.equal(JSON.parse(dec(b)).aud, "https://push.example.com");
  const pub = await crypto.subtle.importKey("raw", dec(k), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, dec(s), Buffer.from(`${h}.${b}`)));
});

import { specialDay } from "./public/hamu.js";
test("節目の日", () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12);
  // 付き合った日 2026-01-01: 100日目 = 4/10
  assert.equal(specialDay("2026-01-01", [], at(2026, 4, 10)).title, "100日記念日");
  assert.equal(specialDay("2026-01-01", [], at(2026, 4, 9)), null);
  assert.equal(specialDay("2026-01-01", [], at(2026, 3, 1)).title, "2ヶ月記念日");
  assert.equal(specialDay("2026-01-01", [], at(2027, 1, 1)).title, "1周年記念日");
  assert.equal(specialDay("2026-01-01", [], at(2026, 1, 1)).id, "newyear"); // 付き合った初日は季節の日だけ
  // 月末の記念日: 1/31 → 2月は 28日
  assert.equal(specialDay("2026-01-31", [], at(2026, 2, 28)).title, "1ヶ月記念日");
  // 誕生日が最優先
  assert.equal(specialDay("2026-01-01", [{ name: "ゆうと", date: "2000-04-10" }], at(2026, 4, 10)).title, "ゆうとのお誕生日");
  // 季節の日
  assert.equal(specialDay(null, [], at(2026, 12, 25)).id, "xmas");
  assert.equal(specialDay(null, [], at(2026, 2, 14)).id, "valentine");
  assert.equal(specialDay(null, [], at(2026, 5, 5)), null);
});
