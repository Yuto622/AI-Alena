// はむはむ合体ゲーム 🐹（スイカゲーム風）
// 同じスタンプどうしをぶつけて合体させ、いちばん大きい「大好き」をめざす。
// 物理は円どうしの当たり判定だけの自前実装（外部ライブラリなし）。このファイルは DOM に触らないので Node でもテストできる。

export const W = 360;          // 箱の幅
export const H = 560;          // 箱の高さ
export const LINE = 100;       // この線より上にあふれ続けたらおしまい
export const SPAWN_Y = 46;     // 落とす前の待機位置

/** 小さい順。最後の「大好き」が最大（これ同士がぶつかると消えて大ボーナス） */
export const TIERS = [
  { n: "onigiri",   r: 15, c: "#ffe9c7" },
  { n: "sushi",     r: 21, c: "#e9e4e0" },
  { n: "sandwich",  r: 27, c: "#fff0b8" },
  { n: "bee",       r: 33, c: "#ffe38a" },
  { n: "bunnyback", r: 40, c: "#ffd9e4" },
  { n: "bunny",     r: 47, c: "#ffeef2" },
  { n: "surprised", r: 55, c: "#d8f0ff" },
  { n: "doctor",    r: 63, c: "#dff5e3" },
  { n: "sleep",     r: 72, c: "#ffd0e0" },
  { n: "hug",       r: 81, c: "#ffc2d6" },
  { n: "daisuki",   r: 92, c: "#ffb3cd" },
];
export const POINTS = [0, 1, 3, 6, 10, 15, 21, 28, 36, 45, 55]; // 合体してできた段（index）ごとの点数
export const TOP_BONUS = 100;
export const DROP_WEIGHTS = [0.32, 0.28, 0.2, 0.13, 0.07]; // 落ちてくるのは小さい 5 種だけ

const G = 1900, BOUNCE = 0.12, SUB = 4, ITER = 3;

/** 種をそろえれば、ふたりの端末で同じ乱数の列になる */
export function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function pickTier(rand) {
  let r = rand(), i = 0;
  for (; i < DROP_WEIGHTS.length - 1; i++) { if ((r -= DROP_WEIGHTS[i]) < 0) break; }
  return i;
}

/**
 * ふたりで交互に落とすための「決定的な」シミュレーション。
 * 種と落とした位置の記録(drops)だけから、どちらの端末でも同じ盤面を再現できる。
 * 1 回落としたら、ぜんぶ静かになるまで同じ手順で進めて、次の人の番になる。
 */
export class Sim {
  constructor(seed) {
    this.world = new World(); this.rnd = mulberry32(seed); this.tiers = [];
    this.n = 0; this.scores = {}; this.busy = false; this.by = null; this.before = 0; this.calm = 0; this.steps = 0;
  }
  tier(n) { while (this.tiers.length <= n) this.tiers.push(pickTier(this.rnd)); return this.tiers[n]; }
  applyDrop(x, by) {
    this.before = this.world.score; this.by = by;
    const b = this.world.spawn(this.tier(this.n), x); b.age = 0; b.vy = 40;
    this.n++; this.calm = 0; this.steps = 0; this.busy = true;
  }
  /** 1/60 秒ぶん進める。止まったら busy=false にして、その人の点数をつける */
  stepOnce() {
    if (!this.busy) return;
    this.world.step(1 / 60); this.steps++;
    const calm = this.world.bodies.every((b) => b.vx * b.vx + b.vy * b.vy < 100);
    this.calm = calm ? this.calm + 1 : 0;
    if (this.calm >= 20 || this.steps >= 900 || this.world.over) {
      this.busy = false;
      this.scores[this.by] = (this.scores[this.by] ?? 0) + (this.world.score - this.before);
    }
  }
  fastForward(drops) { for (const d of drops) { this.applyDrop(d.x, d.by); while (this.busy) this.stepOnce(); if (this.world.over) break; } }
}

export class World {
  constructor(rand = Math.random) {
    this.rand = rand;
    this.bodies = [];
    this.score = 0;
    this.over = false;
    this.dangerT = 0;
    this.events = [];     // { type: "merge" | "vanish", x, y, tier }
    this._id = 1;
  }

  randomTier() { return pickTier(this.rand); }

  spawn(tier, x, y = SPAWN_Y) {
    const r = TIERS[tier].r;
    const b = { id: this._id++, x: Math.max(r, Math.min(W - r, x)), y, vx: 0, vy: 0, r, t: tier, age: 0, pop: 0 };
    this.bodies.push(b);
    return b;
  }

  step(dt) {
    if (this.over) return;
    const h = dt / SUB;
    this._pairs = [];
    for (let s = 0; s < SUB; s++) this._sub(h);
    this._merge();
    let danger = false;
    for (const b of this.bodies) {
      b.age += dt; b.pop = Math.max(0, b.pop - dt * 4);
      if (b.age > 1.2 && b.y - b.r < LINE && b.vx * b.vx + b.vy * b.vy < 4900) danger = true;
    }
    this.dangerT = danger ? this.dangerT + dt : Math.max(0, this.dangerT - dt * 2);
    if (this.dangerT > 2.2) this.over = true;
  }

  _sub(h) {
    const bodies = this.bodies;
    for (const b of bodies) {
      b.vy += G * h; b.x += b.vx * h; b.y += b.vy * h;
      b.vx *= 0.9996; b.vy *= 0.9996;
    }
    for (let k = 0; k < ITER; k++) {
      for (const b of bodies) this._walls(b);
      for (let i = 0; i < bodies.length; i++) {
        const a = bodies[i];
        for (let j = i + 1; j < bodies.length; j++) {
          const c = bodies[j];
          const dx = c.x - a.x, dy = c.y - a.y, rr = a.r + c.r;
          if (Math.abs(dx) > rr + 1.5 || Math.abs(dy) > rr + 1.5) continue;
          const d2 = dx * dx + dy * dy;
          if (a.t === c.t && k === 0 && d2 < (rr + 1.5) * (rr + 1.5)) this._pairs.push([a, c]);   // ふれあったら合体の候補
          if (d2 >= rr * rr) continue;
          const d = Math.sqrt(d2) || 0.0001, nx = dx / d, ny = dy / d;
          const ma = a.r * a.r, mc = c.r * c.r, over = rr - d;
          a.x -= nx * over * (mc / (ma + mc)); a.y -= ny * over * (mc / (ma + mc));
          c.x += nx * over * (ma / (ma + mc)); c.y += ny * over * (ma / (ma + mc));
          const vn = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
          if (vn < 0) {
            const imp = (-(1 + BOUNCE) * vn) / (1 / ma + 1 / mc);
            a.vx -= (imp * nx) / ma; a.vy -= (imp * ny) / ma;
            c.vx += (imp * nx) / mc; c.vy += (imp * ny) / mc;
            const tx = -ny, ty = nx, vt = (c.vx - a.vx) * tx + (c.vy - a.vy) * ty;   // 横ずべりを少しおさえる
            const f = (vt * 0.06) / (1 / ma + 1 / mc);
            a.vx += (f * tx) / ma; a.vy += (f * ty) / ma; c.vx -= (f * tx) / mc; c.vy -= (f * ty) / mc;
          }
        }
      }
    }
    for (const b of bodies) {
      this._walls(b, true);
      if (Math.abs(b.vx) < 2) b.vx = 0;   // ごく小さなブルブルを止める
    }
  }

  _walls(b, final = false) {
    if (b.x < b.r) { b.x = b.r; if (final && b.vx < 0) b.vx *= -BOUNCE; }
    if (b.x > W - b.r) { b.x = W - b.r; if (final && b.vx > 0) b.vx *= -BOUNCE; }
    if (b.y > H - b.r) { b.y = H - b.r; if (final) { if (b.vy > 0) b.vy *= -BOUNCE; b.vx *= 0.985; } }
  }

  _merge() {
    const used = new Set();
    for (const [a, c] of this._pairs) {
      if (used.has(a.id) || used.has(c.id)) continue;
      used.add(a.id); used.add(c.id);
      const x = (a.x * a.r + c.x * c.r) / (a.r + c.r), y = (a.y * a.r + c.y * c.r) / (a.r + c.r);
      this.bodies = this.bodies.filter((b) => b !== a && b !== c);
      if (a.t >= TIERS.length - 1) {                     // 「大好き」どうし → 消えて大ボーナス
        this.score += TOP_BONUS; this.events.push({ type: "vanish", x, y, tier: a.t });
      } else {
        const n = this.spawn(a.t + 1, x, y);
        n.x = x; n.y = y; n.vx = (a.vx + c.vx) / 2; n.vy = (a.vy + c.vy) / 2; n.age = 2; n.pop = 1;
        this.score += POINTS[a.t + 1];
        this.events.push({ type: "merge", x, y, tier: a.t + 1 });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// ここから画面まわり（ブラウザだけで使う）。ふたりで交互に落とす。
// ---------------------------------------------------------------------------

export function createGameUI({ stickerSrc, buzz = () => {}, send, ctxInfo }) {
  const $ = (id) => document.getElementById(id);
  const canvas = $("game-canvas"), ctx = canvas.getContext("2d");
  const imgs = TIERS.map((t) => { const i = new Image(); i.src = stickerSrc(t.n); return i; });
  // mode: null(えらぶ) / "solo"(ひとり) / "duo"(ふたりで交互)
  let mode = null, duoSt = null, solo = null, tally = null, sim = null, queue = [], aimX = W / 2, raf = 0, last = 0, acc = 0, running = false, sparks = [], endSent = false, newBest = false;
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  let best = Number(store.get("suikaBest") ?? 0) || 0;
  const cur = () => (mode === "solo" ? solo : mode === "duo" ? duoSt : null);

  function fit() {                  // 画面の大きさに合わせて、箱をいっぱいに拡大・縮小
    const box = $("game-field"), s = Math.min(box.clientWidth / W, box.clientHeight / H) || 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.style.width = `${Math.floor(W * s)}px`; canvas.style.height = `${Math.floor(H * s)}px`;
    canvas.width = Math.floor(W * s * dpr); canvas.height = Math.floor(H * s * dpr);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  }
  function renderEvo() {
    const evo = $("game-evo"); if (evo.childElementCount) return;
    TIERS.forEach((t) => { const im = new Image(); im.src = stickerSrc(t.n); im.alt = ""; evo.append(im); });
  }
  const turnOf = () => {
    const st = cur(), c = ctxInfo();
    if (!st || st.over) return null;
    if (mode === "solo") return c.meId;
    return st.drops.length % 2 === 0 ? st.first : st.first === c.meId ? c.partnerId : c.meId;
  };
  const myTurn = () => ctxInfo().meId === turnOf();

  function rebuild() {              // 記録から盤面を作りなおす（開いたとき・新しいゲームのとき）
    sparks = []; queue = []; endSent = false; newBest = false;
    const st = cur();
    if (!st) { sim = null; return; }
    sim = new Sim(st.seed); sim.fastForward(st.drops);
  }
  // ひとりのときは、サーバーを通さず自分の端末の中だけで進める
  function dispatch(msg) {
    if (mode !== "solo") return send(msg);
    if (msg.a === "drop") { const d = { x: msg.x, by: ctxInfo().meId }; solo.drops.push(d); queue.push(d); }
    else if (msg.a === "end" && !solo.over) {
      solo.over = true; solo.scores = msg.scores;
      const sc = msg.scores[ctxInfo().meId] ?? 0;
      if (sc > best) { best = sc; store.set("suikaBest", String(best)); newBest = true; }
      ui();
    }
  }
  function startSolo() {
    solo = { seed: crypto.getRandomValues(new Uint32Array(1))[0], drops: [], first: ctxInfo().meId, over: false, scores: {}, winner: null };
    mode = "solo"; rebuild(); ui();
  }
  function setState(next, nextTally) {
    const prev = duoSt; duoSt = next; tally = nextTally ?? tally;
    if (mode === "solo") { ui(); return; }
    mode = next ? "duo" : null;
    if (!next) { sim = null; ui(); return; }
    if (!sim || !prev || prev.seed !== next.seed) rebuild();
    else for (let i = sim.n + queue.length; i < next.drops.length; i++) queue.push(next.drops[i]);   // 新しい手は、いまの動きが止まってから再生
    ui();
  }
  function ui() {
    const c = ctxInfo(), me = c.meId, you = c.partnerId, st = cur(), t = turnOf(), solom = mode === "solo";
    $("game-me-name").textContent = solom ? "あなた" : c.nameOf(me);
    $("game-you-name").textContent = solom ? "ベスト" : c.nameOf(you);
    $("game-me-score").textContent = sim?.scores[me] ?? 0;
    $("game-you-score").textContent = solom ? best : sim?.scores[you] ?? 0;
    $("game-me").classList.toggle("turn", t === me && !solom); $("game-you").classList.toggle("turn", !!t && t === you);
    const falling = !!sim && (sim.busy || queue.length > 0);   // 落ちている間は、まだ次を落とせない
    $("game-turn").textContent = !st ? "" : st.over ? "おしまい" : falling ? "ころころ…" : solom ? "おとしてね" : t === me ? "あなたのばん！" : `${c.nameOf(t)}のばん…`;
    $("game-tally").textContent = !solom && tally?.suika ? `通算 ${c.nameOf(me)} ${tally.suika[me] ?? 0}勝 - ${c.nameOf(you)} ${tally.suika[you] ?? 0}勝` : "";
    const msg = $("game-msg");
    if (!st || st.over) {
      msg.hidden = false;
      $("game-solo").textContent = st?.over && solom ? "もういちど" : "ひとりでやる";
      $("game-act").textContent = st?.over && !solom ? "もういちど" : "ふたりでやる";
      $("game-act").disabled = !you;
      if (!st) { $("game-msg-title").textContent = "はむはむ合体ゲーム"; $("game-msg-text").textContent = "同じスタンプをぶつけて合体！\nいちばん大きい「大好き」をめざすはむ💕\nふたりなら交互に落として、点数が高い人のかち！"; }
      else if (solom) { const sc = sim?.scores[me] ?? 0; $("game-msg-title").textContent = newBest ? "ベスト更新！🎉" : "おしまい！"; $("game-msg-text").textContent = `${sc}点\nベスト ${best}点`; }
      else {
        const w = st.winner, sc = st.scores ?? {};
        $("game-msg-title").textContent = w ? (w === me ? "あなたのかち！🎉" : `${c.nameOf(w)}のかち！`) : "ひきわけ🤝";
        $("game-msg-text").textContent = `${c.nameOf(me)} ${sc[me] ?? 0}点 - ${c.nameOf(you)} ${sc[you] ?? 0}点`;
      }
    } else msg.hidden = true;
    const n = sim && st ? sim.tier(sim.n + (queue.length ? 0 : 1)) : 0; $("game-next").src = stickerSrc(TIERS[n].n);
  }
  function drop() {
    const st = cur();
    if (!st || st.over || !sim || sim.busy || queue.length || sim.n !== st.drops.length || !myTurn()) return;
    const r = TIERS[sim.tier(sim.n)].r, x = Math.round(Math.max(r, Math.min(W - r, aimX)) * 100) / 100;
    dispatch({ t: "game", g: "suika", a: "drop", x });
  }
  const xOf = (e) => { const r = canvas.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * W; };
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture?.(e.pointerId); aimX = xOf(e); e.preventDefault(); });
  canvas.addEventListener("pointermove", (e) => { aimX = xOf(e); });
  canvas.addEventListener("pointerup", (e) => { aimX = xOf(e); drop(); });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  function drawBall(c, x, y, r, tier, scl = 1, alpha = 1) {
    const t = TIERS[tier], rr = r * scl;
    c.save(); c.translate(x, y); c.globalAlpha = alpha;
    const g = c.createRadialGradient(-rr * 0.3, -rr * 0.35, rr * 0.1, 0, 0, rr);
    g.addColorStop(0, "#fff"); g.addColorStop(1, t.c);
    c.beginPath(); c.arc(0, 0, rr, 0, Math.PI * 2); c.fillStyle = g; c.fill();
    c.lineWidth = Math.max(1.5, rr * 0.05); c.strokeStyle = "rgba(255,255,255,.95)"; c.stroke();
    const im = imgs[tier];
    if (im.complete && im.naturalWidth) {                 // スタンプを円の中におさめて描く
      const side = rr * 2 * 0.98, k = Math.min(side / im.naturalWidth, side / im.naturalHeight);
      c.drawImage(im, (-im.naturalWidth * k) / 2, (-im.naturalHeight * k) / 2, im.naturalWidth * k, im.naturalHeight * k);
    }
    c.restore();
  }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgba(255,255,255,.55)"; ctx.fillRect(0, 0, W, H);
    const w = sim?.world, st = cur();
    const hot = w && w.dangerT > 0.2;
    ctx.save(); ctx.setLineDash([8, 7]); ctx.lineWidth = 2; ctx.strokeStyle = hot ? "#ff4d6d" : "rgba(255,120,150,.55)";
    ctx.beginPath(); ctx.moveTo(0, LINE); ctx.lineTo(W, LINE); ctx.stroke(); ctx.restore();
    if (!w) return;
    if (st && !st.over && !sim.busy && !queue.length) {          // 落とす前の 1 個（自分の番は位置をえらべる）
      const r = TIERS[sim.tier(sim.n)].r, mine = myTurn(), x = Math.max(r, Math.min(W - r, mine ? aimX : W / 2));
      if (mine) { ctx.save(); ctx.strokeStyle = "rgba(255,120,150,.35)"; ctx.setLineDash([4, 8]); ctx.beginPath(); ctx.moveTo(x, SPAWN_Y + r); ctx.lineTo(x, H); ctx.stroke(); ctx.restore(); }
      drawBall(ctx, x, SPAWN_Y, r, sim.tier(sim.n), 1, mine ? 1 : 0.45);
    }
    for (const b of w.bodies) drawBall(ctx, b.x, b.y, b.r, b.t, 1 + 0.28 * Math.sin(b.pop * Math.PI));
    for (const s of sparks) { ctx.globalAlpha = Math.max(0, s.life); ctx.font = `${s.size}px serif`; ctx.textAlign = "center"; ctx.fillText(s.ch, s.x, s.y); }
    ctx.globalAlpha = 1;
  }
  function tick(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; acc += dt;
    if (sim) {
      while (acc >= 1 / 60) {
        acc -= 1 / 60;
        if (!sim.busy && queue.length && !sim.world.over) { const d = queue.shift(); sim.applyDrop(d.x, d.by); ui(); }
        const wasBusy = sim.busy; sim.stepOnce();
        for (const ev of sim.world.events.splice(0)) {
          buzz(ev.type === "vanish" ? [20, 30, 40] : 10);
          for (let i = 0; i < (ev.type === "vanish" ? 18 : 6); i++) sparks.push({ x: ev.x, y: ev.y, vx: (Math.random() - 0.5) * 160, vy: -40 - Math.random() * 120, life: 1, size: 14 + Math.random() * 10, ch: ["✨", "💕", "⭐"][i % 3] });
        }
        if (wasBusy && !sim.busy) {
          const st = cur(); ui();
          if (sim.world.over && st && !st.over && !endSent) { endSent = true; dispatch({ t: "game", g: "suika", a: "end", scores: sim.scores }); }
        }
      }
    } else acc = 0;
    for (const s of sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 260 * dt; s.life -= dt * 1.6; }
    sparks = sparks.filter((s) => s.life > 0);
    draw();
    raf = requestAnimationFrame(tick);
  }
  function open() {
    $("game").hidden = false; renderEvo(); fit();
    if (mode === "solo" && solo && !solo.over) { /* ひとりの途中ならそのまま */ } else { mode = duoSt ? "duo" : null; rebuild(); }
    ui();
    running = true; last = performance.now(); acc = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
  }
  function close() { running = false; cancelAnimationFrame(raf); $("game").hidden = true; }
  $("game-back").addEventListener("click", close);
  $("game-solo").addEventListener("click", startSolo);
  $("game-act").addEventListener("click", () => { if (ctxInfo().partnerId) { mode = "duo"; send({ t: "game", g: "suika", a: "new" }); } });
  $("game-restart").addEventListener("click", () => {
    const st = cur();
    if (st && !st.over && !confirm("いまのゲームをやめて、はじめからにするはむ？")) return;
    if (mode === "solo") startSolo(); else if (ctxInfo().partnerId) send({ t: "game", g: "suika", a: "new" });
  });
  window.addEventListener("resize", () => { if (!$("game").hidden) fit(); });
  return { open, close, setState, isOpen: () => !$("game").hidden };
}
