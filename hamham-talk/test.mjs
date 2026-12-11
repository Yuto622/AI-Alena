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

// ---- ふたりで遊ぶゲーム ----
import { Sim, World, TIERS, LINE } from "./public/game.js";
import { newGame, applyMove, legalMoves, count, cpuPick, CPU_ID } from "./public/othello.js";

test("合体ゲーム: 同じ記録からは、どの端末でも同じ盤面になる", () => {
  const drops = Array.from({ length: 70 }, (_, i) => ({ x: 25 + ((i * 97) % 310), by: (i % 2) + 1 }));
  const a = new Sim(4242), b = new Sim(4242);
  a.fastForward(drops); b.fastForward(drops);
  assert.equal(JSON.stringify(a.world.bodies), JSON.stringify(b.world.bodies));
  assert.deepEqual(a.scores, b.scores);
  assert.ok(a.world.bodies.every((x) => x.x >= x.r - 0.5 && x.x <= 360 - x.r + 0.5 && x.y <= 560 - x.r + 0.5), "箱の外に出ない");
});
test("合体ゲーム: 同じスタンプは合体し、「大好き」どうしは消えてボーナス、あふれるとおしまい", () => {
  const w = new World(); w.spawn(3, 100, 500); w.spawn(3, 102, 500);
  for (let i = 0; i < 30; i++) w.step(1 / 60);
  assert.deepEqual(w.bodies.map((b) => b.t), [4]);
  const top = new World(); top.spawn(TIERS.length - 1, 100, 400); top.spawn(TIERS.length - 1, 110, 400);
  for (let i = 0; i < 30; i++) top.step(1 / 60);
  assert.equal(top.bodies.length, 0); assert.equal(top.score, 100);
  const full = new World(), pat = [10, 8, 6, 4];   // 合体しにくい大きさをどんどん積むと、あふれる
  for (let i = 0; i < 60 && !full.over; i++) { full.spawn(pat[i % 4], 40 + ((i * 131) % 280), 120); for (let k = 0; k < 40; k++) full.step(1 / 60); }
  for (let k = 0; k < 400 && !full.over; k++) full.step(1 / 60);
  assert.ok(full.over, "あふれ線を越えたままだとおしまい");
});
test("オセロ: 最初の打てる場所・ひっくり返し・交互・反則", () => {
  const g = newGame(1, 2);
  assert.deepEqual(legalMoves(g.board, "b").sort((a, b) => a - b), [19, 26, 37, 44]);
  assert.equal(applyMove(g, 2, 19), null, "白の番ではない");
  assert.equal(applyMove(g, 1, 0), null, "ひっくり返せない場所");
  const g2 = applyMove(g, 1, 19);
  assert.deepEqual(count(g2.board), { b: 4, w: 1 }); assert.equal(g2.turn, "w");
  assert.equal(applyMove(g2, 1, 18), null, "同じ人は 2 回続けて打てない");
});
test("オセロ: ランダムに最後まで打つとちゃんと終わり、勝者が決まる", () => {
  let s = newGame(1, 2), seed = 7, rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < 120 && !s.over; n++) {
    const moves = legalMoves(s.board, s.turn);
    assert.ok(moves.length, "打てる場所がないのに自分の番になっていない");
    s = applyMove(s, s.turn === "b" ? 1 : 2, moves[Math.floor(rnd() * moves.length)]);
  }
  assert.ok(s.over); const c = count(s.board);
  assert.equal(s.winner, c.b === c.w ? null : c.b > c.w ? 1 : 2);
});

test("オセロ: ハムくん(CPU)はいつも打てる場所を選び、ランダムな相手より強い", () => {
  let cpuWins = 0, n = 40;
  for (let g = 0; g < n; g++) {
    let st = newGame(1, CPU_ID);
    for (let i = 0; i < 200 && !st.over; i++) {
      const moves = legalMoves(st.board, st.turn);
      const mv = st.turn === "w" ? cpuPick(st.board, "w") : moves[Math.floor(Math.random() * moves.length)];
      if (st.turn === "w") assert.ok(moves.includes(mv));
      st = applyMove(st, st.turn === "b" ? 1 : CPU_ID, mv);
      assert.ok(st);
    }
    assert.ok(st.over);
    if (st.winner === CPU_ID) cpuWins++;
  }
  assert.ok(cpuWins >= n * 0.7, `CPU won only ${cpuWins}/${n}`);
  assert.equal(cpuPick(".".repeat(64), "w"), -1);
});
