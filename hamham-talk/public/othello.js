// はむはむオセロ 🐹（ふたりで交互に打つ）
// ルール部分は DOM に触らないので、サーバー（Durable Object）でも画面でも同じコードを使う。

const DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

/** 盤面は 64 文字の文字列（"." 空き / "b" ピンク / "w" しろ）。index = 行*8 + 列 */
export function newBoard() {
  const b = Array(64).fill(".");
  b[27] = "w"; b[28] = "b"; b[35] = "b"; b[36] = "w";
  return b.join("");
}
export const other = (c) => (c === "b" ? "w" : "b");

export function flipsFor(board, i, color) {
  if (!Number.isInteger(i) || i < 0 || i > 63 || board[i] !== ".") return [];
  const r0 = Math.floor(i / 8), c0 = i % 8, out = [];
  for (const [dr, dc] of DIRS) {
    const line = [];
    let r = r0 + dr, c = c0 + dc;
    while (r >= 0 && r < 8 && c >= 0 && c < 8 && board[r * 8 + c] === other(color)) { line.push(r * 8 + c); r += dr; c += dc; }
    if (line.length && r >= 0 && r < 8 && c >= 0 && c < 8 && board[r * 8 + c] === color) out.push(...line);
  }
  return out;
}
export function legalMoves(board, color) {
  const out = [];
  for (let i = 0; i < 64; i++) if (flipsFor(board, i, color).length) out.push(i);
  return out;
}
export function count(board) {
  let b = 0, w = 0;
  for (const ch of board) { if (ch === "b") b++; else if (ch === "w") w++; }
  return { b, w };
}

export function newGame(blackId, whiteId) {
  return { board: newBoard(), black: blackId, white: whiteId, turn: "b", over: false, last: -1, passed: null, winner: null, flipped: [] };
}

/** by(メンバーID) が i に打つ。ルール違反なら null。パス・終局も処理した新しい状態を返す */
export function applyMove(st, by, i) {
  const color = by === st.black ? "b" : by === st.white ? "w" : null;
  if (!color || st.over || st.turn !== color) return null;
  const flipped = flipsFor(st.board, i, color);
  if (!flipped.length) return null;
  const cells = st.board.split("");
  cells[i] = color; for (const f of flipped) cells[f] = color;
  const board = cells.join(""), opp = other(color);
  let turn = opp, passed = null, over = false;
  if (!legalMoves(board, opp).length) {
    if (legalMoves(board, color).length) { turn = color; passed = opp; }   // 相手は打てない → もう一度
    else over = true;
  }
  const n = count(board);
  const winner = over ? (n.b === n.w ? null : n.b > n.w ? st.black : st.white) : null;
  return { ...st, board, turn, over, passed, winner, last: i, flipped };
}

// ひとりで遊ぶときの相手「ハムくん」。角を取り、角のとなりを避け、多く返せる手をえらぶ（少しだけ迷う）
const WEIGHT = [
  100, -20, 10, 5, 5, 10, -20, 100,
  -20, -50, -2, -2, -2, -2, -50, -20,
  10, -2, 3, 1, 1, 3, -2, 10,
  5, -2, 1, 0, 0, 1, -2, 5,
  5, -2, 1, 0, 0, 1, -2, 5,
  10, -2, 3, 1, 1, 3, -2, 10,
  -20, -50, -2, -2, -2, -2, -50, -20,
  100, -20, 10, 5, 5, 10, -20, 100,
];
export function cpuPick(board, color, rand = Math.random) {
  const moves = legalMoves(board, color);
  if (!moves.length) return -1;
  let bestMove = moves[0], bestScore = -Infinity;
  for (const m of moves) {
    const f = flipsFor(board, m, color).length;
    const sc = WEIGHT[m] + f * 1.5 + rand() * 6;
    if (sc > bestScore) { bestScore = sc; bestMove = m; }
  }
  return bestMove;
}
export const CPU_ID = 0;   // メンバー ID は 1 から始まるので、0 は「ハムくん」

// ---------------------------------------------------------------------------
// ここから画面まわり（ブラウザだけで使う）
// ---------------------------------------------------------------------------

export function createOthelloUI({ stickerSrc, buzz = () => {}, send, ctxInfo }) {
  const $ = (id) => document.getElementById(id);
  const boardEl = $("oth-board");
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  // mode: null(えらぶ) / "cpu"(ひとり。ハムくんと) / "duo"(ふたり)
  let mode = null, duoSt = null, cpuSt = null, tally = null, prevBoard = null, cells = [], cpuTimer = 0;
  let record = (() => { try { return JSON.parse(store.get("othCpu") ?? "null") ?? { w: 0, l: 0, d: 0 }; } catch { return { w: 0, l: 0, d: 0 }; } })();
  const cur = () => (mode === "cpu" ? cpuSt : mode === "duo" ? duoSt : null);

  for (let i = 0; i < 64; i++) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "oc"; b.setAttribute("aria-label", `${Math.floor(i / 8) + 1}行${(i % 8) + 1}列`);
    b.addEventListener("click", () => place(i));
    boardEl.append(b); cells.push(b);
  }
  const nameOf = (id) => (id === CPU_ID ? "ハムくん" : ctxInfo().nameOf(id));
  const colorOf = () => { const c = ctxInfo(), st = cur(); return !st ? null : st.black === c.meId ? "b" : st.white === c.meId ? "w" : null; };
  const myTurn = () => { const st = cur(); return st && !st.over && colorOf() === st.turn; };

  function place(i) {
    const st = cur();
    if (!myTurn() || !flipsFor(st.board, i, st.turn).length) return;
    if (mode === "duo") return send({ t: "game", g: "othello", a: "move", i });
    cpuSt = applyMove(st, ctxInfo().meId, i); afterLocal();
  }
  function afterLocal() {
    render();
    if (cpuSt.over) return finishCpu();
    if (cpuSt.turn === "w") {                       // ハムくんの番（少し考えてから打つ）
      clearTimeout(cpuTimer);
      cpuTimer = setTimeout(() => {
        if (mode !== "cpu" || !cpuSt || cpuSt.over || cpuSt.turn !== "w") return;
        const mv = cpuPick(cpuSt.board, "w");
        const next = applyMove(cpuSt, CPU_ID, mv);
        if (next) { cpuSt = next; afterLocal(); }
      }, 650);
    }
  }
  function finishCpu() {
    const me = ctxInfo().meId;
    if (cpuSt.winner === me) record.w++; else if (cpuSt.winner === null) record.d++; else record.l++;
    store.set("othCpu", JSON.stringify(record)); render();
  }
  function startCpu() {
    clearTimeout(cpuTimer);
    cpuSt = newGame(ctxInfo().meId, CPU_ID); mode = "cpu"; prevBoard = null; cells.forEach((el) => { el.dataset.c = "?"; }); render();
  }
  function disc(color) {
    const d = document.createElement("div"); d.className = `disc ${color}`;
    const im = document.createElement("img"); im.src = stickerSrc(color === "b" ? "bunny" : "bee"); im.alt = ""; d.append(im);
    return d;
  }
  function render() {
    const c = ctxInfo(), st = cur();
    const nameOfColor = (col) => nameOf(col === "b" ? st?.black : st?.white);
    const cnt = st ? count(st.board) : { b: 2, w: 2 };
    for (const col of ["b", "w"]) {
      $(`oth-${col}-name`).textContent = st ? nameOfColor(col) : "";
      $(`oth-${col}-count`).textContent = cnt[col];
      $(`oth-${col}`).classList.toggle("turn", !!st && !st.over && st.turn === col);
    }
    const hints = st && myTurn() ? new Set(legalMoves(st.board, st.turn)) : new Set();
    const changed = new Set(st?.flipped ?? []);
    cells.forEach((el, i) => {
      const ch = st ? st.board[i] : ".";
      const had = el.dataset.c ?? ".";
      if (had !== ch) {
        el.replaceChildren();
        if (ch !== ".") {
          const d = disc(ch);
          if (prevBoard && prevBoard[i] === ".") d.classList.add("put");
          else if (prevBoard && changed.has(i)) d.classList.add("flip");
          el.append(d);
        }
        el.dataset.c = ch;
      }
      el.classList.toggle("hint", hints.has(i)); el.classList.toggle("last", !!st && st.last === i);
    });
    prevBoard = st?.board ?? null;
    $("oth-turn").textContent = !st ? "" : st.over ? "おしまい" : st.passed ? `${nameOfColor(st.passed)}は打てないのでパス！ ${nameOfColor(st.turn)}のばん` : myTurn() ? "あなたのばん！" : `${nameOfColor(st.turn)}のばん…`;
    const me = c.meId, you = c.partnerId;
    $("oth-tally").textContent = mode === "cpu" ? `ハムくんとの成績 ${record.w}勝 ${record.l}敗 ${record.d}分` : tally?.othello ? `通算 ${c.nameOf(me)} ${tally.othello[me] ?? 0}勝 - ${c.nameOf(you)} ${tally.othello[you] ?? 0}勝` : "";
    const msg = $("oth-msg");
    $("oth-act").disabled = !you;
    if (!st || st.over) {
      msg.hidden = false;
      $("oth-cpu").textContent = st?.over && mode === "cpu" ? "もういちど" : "ひとりでやる（ハムくんと）";
      $("oth-act").textContent = st?.over && mode === "duo" ? "もういちど" : "ふたりでやる";
      if (!st) { $("oth-msg-title").textContent = "はむはむオセロ"; $("oth-msg-text").textContent = "はさんだコマをひっくり返して、多いほうがかち！\nひとりならハムくんと、ふたりなら交互に対戦はむ🐹"; }
      else {
        const w = st.winner, n = count(st.board);
        $("oth-msg-title").textContent = w !== null && w !== undefined ? (w === me ? "あなたのかち！🎉" : `${nameOf(w)}のかち！`) : "ひきわけ🤝";
        $("oth-msg-text").textContent = `${nameOfColor("b")} ${n.b} - ${n.w} ${nameOfColor("w")}`;
      }
    } else msg.hidden = true;
  }
  function setState(next, nextTally) {
    const wasMine = mode === "duo" && myTurn(), prev = duoSt;
    duoSt = next; tally = nextTally ?? tally;
    if (mode === "cpu") { render(); return; }
    mode = next ? "duo" : null;
    if (!next || (prev && prev.board === next.board)) prevBoard = next ? next.board : null;
    render();
    if (next && !next.over && !wasMine && myTurn() && !$("oth").hidden) buzz(40);
  }
  function open() {
    $("oth").hidden = false; prevBoard = null; cells.forEach((el) => { el.dataset.c = "?"; });
    if (!(mode === "cpu" && cpuSt && !cpuSt.over)) mode = duoSt ? "duo" : null;
    render();
    if (mode === "cpu" && cpuSt && !cpuSt.over && cpuSt.turn === "w") afterLocal();   // 閉じている間に止まっていたら再開
  }
  function close() { $("oth").hidden = true; clearTimeout(cpuTimer); }
  $("oth-back").addEventListener("click", close);
  $("oth-cpu").addEventListener("click", startCpu);
  $("oth-act").addEventListener("click", () => { if (ctxInfo().partnerId) { mode = "duo"; send({ t: "game", g: "othello", a: "new" }); } });
  $("oth-restart").addEventListener("click", () => {
    const st = cur();
    if (st && !st.over && !confirm("いまのゲームをやめて、はじめからにするはむ？")) return;
    if (mode === "cpu") startCpu(); else if (ctxInfo().partnerId) send({ t: "game", g: "othello", a: "new" });
  });
  return { open, close, setState, isOpen: () => !$("oth").hidden };
}
