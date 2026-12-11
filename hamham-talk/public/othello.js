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

// ---------------------------------------------------------------------------
// ここから画面まわり（ブラウザだけで使う）
// ---------------------------------------------------------------------------

export function createOthelloUI({ stickerSrc, buzz = () => {}, send, ctxInfo }) {
  const $ = (id) => document.getElementById(id);
  const boardEl = $("oth-board");
  let st = null, tally = null, prevBoard = null, cells = [];

  for (let i = 0; i < 64; i++) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "oc"; b.setAttribute("aria-label", `${Math.floor(i / 8) + 1}行${(i % 8) + 1}列`);
    b.addEventListener("click", () => place(i));
    boardEl.append(b); cells.push(b);
  }
  const colorOf = () => { const c = ctxInfo(); return !st ? null : st.black === c.meId ? "b" : st.white === c.meId ? "w" : null; };
  const myTurn = () => st && !st.over && colorOf() === st.turn;

  function place(i) {
    if (!myTurn() || !flipsFor(st.board, i, st.turn).length) return;
    send({ t: "game", g: "othello", a: "move", i });
  }
  function disc(color) {
    const d = document.createElement("div"); d.className = `disc ${color}`;
    const im = document.createElement("img"); im.src = stickerSrc(color === "b" ? "bunny" : "bee"); im.alt = ""; d.append(im);
    return d;
  }
  function render() {
    const c = ctxInfo();
    const nameOfColor = (col) => c.nameOf(col === "b" ? st?.black : st?.white);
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
    $("oth-tally").textContent = tally?.othello ? `通算 ${c.nameOf(me)} ${tally.othello[me] ?? 0}勝 - ${c.nameOf(you)} ${tally.othello[you] ?? 0}勝` : "";
    const msg = $("oth-msg");
    if (!st || st.over) {
      msg.hidden = false;
      if (!st) { $("oth-msg-title").textContent = "はむはむオセロ"; $("oth-msg-text").textContent = "ふたりで交互に打つはむ。はさんだコマをひっくり返して、多いほうがかち！"; $("oth-act").textContent = "はじめる"; }
      else {
        const w = st.winner, n = count(st.board);
        $("oth-msg-title").textContent = w ? (w === me ? "あなたのかち！🎉" : `${c.nameOf(w)}のかち！`) : "ひきわけ🤝";
        $("oth-msg-text").textContent = `${nameOfColor("b")} ${n.b} - ${n.w} ${nameOfColor("w")}`; $("oth-act").textContent = "もういちど";
      }
    } else msg.hidden = true;
  }
  function setState(next, nextTally) {
    const wasMine = myTurn(), prev = st;
    st = next; tally = nextTally ?? tally;
    if (!st || (prev && prev.board === st.board)) prevBoard = st ? st.board : null;
    render();
    if (st && !st.over && !wasMine && myTurn() && !$("oth").hidden) buzz(40);
  }
  function open() { $("oth").hidden = false; prevBoard = null; cells.forEach((el) => { el.dataset.c = "?"; }); render(); }
  function close() { $("oth").hidden = true; }
  $("oth-back").addEventListener("click", close);
  $("oth-act").addEventListener("click", () => { if (ctxInfo().partnerId) send({ t: "game", g: "othello", a: "new" }); });
  $("oth-restart").addEventListener("click", () => { if (st && !st.over && !confirm("いまのゲームをやめて、はじめからにするはむ？")) return; send({ t: "game", g: "othello", a: "new" }); });
  return { open, close, setState, isOpen: () => !$("oth").hidden };
}
