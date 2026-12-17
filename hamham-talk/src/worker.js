// ハムハムトーク 🐹 ふたり専用メッセージアプリ（Cloudflare Workers + Durable Object）
import { DurableObject } from "cloudflare:workers";
import { generateVapidKeys, sendPush } from "./push.js";
import { newGame as newOthello, applyMove as othelloMove } from "../public/othello.js";

const HISTORY_LIMIT = 1000;
const MAX_TEXT = 2000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

const MAX_IMAGE = 1_500_000; // 端末側で縮小してから送るので、ふつうは 数百KB
const IMAGE_BODY = /^([0-9a-f]{32})\|(\d{1,5})\|(\d{1,5})$/;

const RING_MS = 45000;   // 着信を保持する時間（相手がアプリを開きなおしても出られる）
const MAX_SDP = 20000;
const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];

const MIN_PASSWORD = 6;
const REACTIONS = ["👍", "❤️", "😆", "😮", "😢", "🙏"]; // メッセージにつけられるリアクション（1人1つ）
const GROUP_MAX = 30; // ハムハムトークグループの人数の上限
const MAX_FAILS = 5; // これ以上まちがえると、しばらくログインできなくなる

/** パスワードは PBKDF2 でハッシュ化して保存する（"salt:hash"） */
async function hashPassword(password, saltHex = randomHex(16)) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(saltHex.match(/../g), (h) => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return `${saltHex}:${hex(bits)}`;
}
async function checkPassword(password, stored) {
  if (!stored) return false;
  const again = await hashPassword(password, stored.split(":")[0]);
  let diff = again.length ^ stored.length;
  for (let i = 0; i < again.length; i++) diff |= again.charCodeAt(i) ^ stored.charCodeAt(i % stored.length);
  return diff === 0;
}
/** グループ名＋あいことば → 名簿の鍵（同じ名前・同じあいことばなら、同じグループにたどりつく） */
const groupKey = async (name, pass) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${String(name ?? "").trim().toLowerCase()}\n${pass}`)));
const validGroupPass = (p) => typeof p === "string" && p.length >= 4 && p.length <= 100;
const validPassword = (p) => typeof p === "string" && p.length >= MIN_PASSWORD && p.length <= 100;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // 「ふたりのおへや」はひとつだけ。グループは、ほかのおへやとは会話も写真も別（g- ではじまる名前ごとに別の部屋）
    const rid = url.searchParams.get("room") ?? "";
    const isGroupRoom = /^g-[0-9a-f]{16}$/.test(rid);
    const room = env.ROOM.get(env.ROOM.idFromName(isGroupRoom ? rid : "room"));
    // 部屋の種類は、ここ（Worker）だけが決める。外から同じ名前のヘッダーを送られても消す
    const toRoom = (req) => {
      const h = new Headers(req.headers);
      for (const k of ["x-room-kind", "x-room-id", "x-dir"]) h.delete(k);
      if (isGroupRoom) { h.set("x-room-kind", "group"); h.set("x-room-id", rid); }
      return room.fetch(new Request(req, { headers: h }));
    };
    // グループ名＋あいことばから、グループをさがす（見つからなければ null）
    if (url.pathname === "/api/dir/find" && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      if (!String(b.name ?? "").trim() || !validGroupPass(b.pass)) return json({ error: "グループ名と、4文字以上のあいことばを入れてほしいはむ" }, 400);
      const r = await env.ROOM.get(env.ROOM.idFromName("dir")).fetch(new Request("https://dir/dir/find", { method: "POST", headers: { "x-dir": "1" }, body: JSON.stringify({ key: await groupKey(b.name, b.pass) }) }));
      return json({ room: (await r.json()).room ?? null });
    }
    if (url.pathname.startsWith("/api/")) return toRoom(request);

    // ホーム画面に追加したアプリが、追加したときの部屋を、ログインしたまま開けるようにする
    if (url.pathname === "/manifest.webmanifest") {
      const m = await (await env.ASSETS.fetch(new Request(`${url.origin}/manifest.webmanifest`))).json();
      const q = new URLSearchParams();
      const g = url.searchParams.get("g") ?? "", login = url.searchParams.get("login") ?? "";
      if (/^g-[0-9a-f]{16}$/.test(g)) q.set("g", g);
      if (/^[0-9a-f]{48}$/.test(login)) q.set("login", login);
      if ([...q].length) m.start_url = `/?${q}`;
      return new Response(JSON.stringify(m), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store" } });
    }

    if (url.pathname.startsWith("/stickers/")) {
      const token = url.searchParams.get("token") ?? "";
      const who = await toRoom(new Request(`${url.origin}/api/state?token=${encodeURIComponent(token)}`)).then((r) => r.json());
      if (!who.me) return json({ error: "unauthorized" }, 401);
      const res = await env.ASSETS.fetch(new Request(`${url.origin}${url.pathname}`));
      const out = new Response(res.body, res);
      out.headers.set("Cache-Control", "private, max-age=31536000, immutable");
      return out;
    }
    return new Response("not found", { status: 404 });
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, read_id INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, member INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, data BLOB NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS albums (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS album_items (album INTEGER NOT NULL, image TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (album, image));
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, member INTEGER NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reactions (msg INTEGER NOT NULL, member INTEGER NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (msg, member));
      CREATE TABLE IF NOT EXISTS links (member INTEGER NOT NULL, room TEXT NOT NULL, title TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY (member, room));
      CREATE TABLE IF NOT EXISTS avatars (member INTEGER PRIMARY KEY, data BLOB NOT NULL, ts INTEGER NOT NULL);
    `);
    // ログイン制にする前に作られたおへや用の列追加（すでにあれば何もしない）
    for (const col of ["pass TEXT", "fails INTEGER NOT NULL DEFAULT 0", "lock_until INTEGER NOT NULL DEFAULT 0", "avatar TEXT"]) {
      try {
        this.sql.exec(`ALTER TABLE members ADD COLUMN ${col}`);
      } catch {}
    }
    // 生存確認の ping はおへやを起こさずに自動で返す（無料枠の節約）
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  get(key) {
    return this.sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
  }
  set(key, value) {
    this.sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }
  members() {
    return this.sql.exec("SELECT id, name, read_id, avatar FROM members ORDER BY id").toArray();
  }
  /** グループにすると、ふたり以外も招待リンクから入れる（ふだんはふたりだけ） */
  isGroup() { return this.get("group") === "1"; }
  cap() { return this.isGroup() ? GROUP_MAX : 2; }
  /** グループの名簿（"dir" という名前の部屋だけが持つ）：鍵 → 部屋。1 つの部屋に鍵は 1 つ */
  async dirApi(request, path) {
    const b = await request.json().catch(() => ({}));
    if (!/^[0-9a-f]{64}$/.test(b.key ?? "")) return json({ error: "bad key" }, 400);
    const cur = this.get(`d:${b.key}`);
    if (path === "/dir/find") return json({ room: cur });
    if (path === "/dir/claim" && /^g-[0-9a-f]{16}$/.test(b.room ?? "")) {
      if (cur && cur !== b.room) return json({ ok: false });
      const old = this.get(`r:${b.room}`);
      if (old && old !== b.key) this.sql.exec("DELETE FROM kv WHERE key = ?", `d:${old}`);
      this.set(`d:${b.key}`, b.room); this.set(`r:${b.room}`, b.key);
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  }
  dirCall(op, body) {
    return this.env.ROOM.get(this.env.ROOM.idFromName("dir"))
      .fetch(new Request(`https://dir/dir/${op}`, { method: "POST", headers: { "x-dir": "1" }, body: JSON.stringify(body) }))
      .then((r) => r.json());
  }
  /** この端末用のログイン状態（セッション）を作る */
  newSession(memberId) {
    const token = randomHex(24);
    this.sql.exec("INSERT INTO sessions (token, member, ts) VALUES (?, ?, ?)", token, memberId, Date.now());
    return token;
  }
  async vapid() {
    let keys = JSON.parse(this.get("vapid") ?? "null");
    if (!keys) {
      keys = await generateVapidKeys();
      this.set("vapid", JSON.stringify(keys));
    }
    return keys;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.headers.get("x-dir") === "1") return this.dirApi(request, path);                       // グループの名簿（専用の部屋）
    if (request.headers.get("x-room-kind") === "group" && !this.isGroup()) this.set("group", "1");   // この部屋はグループ
    const roomId = request.headers.get("x-room-id") ?? "";
    const token = url.searchParams.get("token") || (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
    const me = token
      ? this.sql
          .exec("SELECT id, name, pass FROM members WHERE token = ?1 OR id IN (SELECT member FROM sessions WHERE token = ?1)", token)
          .toArray()[0]
      : null;
    const members = this.members();

    if (path === "/api/state") {
      if (!me) return json({ me: null, members: members.length, group: this.isGroup(), title: this.get("title"), full: members.length >= this.cap() });
      return json({
        me: { id: me.id, name: me.name, needsPassword: !this.isGroup() && !me.pass },
        partner: members.find((m) => m.id !== me.id)?.name ?? null,
        group: this.isGroup(), cap: this.cap(), count: members.length, title: this.get("title"), hasGpass: !!this.get("gpass"),
        invite: members.length < this.cap() ? this.get("invite") : null,
        vapidKey: (await this.vapid()).publicKey,
      });
    }

    if (path === "/api/join" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const name = String(body.name ?? "").trim().slice(0, 20);
      if (!name) return json({ error: "なまえを入れてほしいはむ" }, 400);
      // パスワードがあるのは、ふたりのおへやだけ。グループは、なまえだけで入る
      if (!this.isGroup() && !validPassword(body.password)) return json({ error: `パスワードは${MIN_PASSWORD}文字以上にしてほしいはむ` }, 400);
      if (members.some((m) => sameName(m.name, name))) return json({ error: "そのなまえはもう使われてるはむ", code: "taken" }, 400);
      // グループは、招待リンクのかわりに「あいことば」でも入れる
      const gp = validGroupPass(body.gpass) ? body.gpass : "";
      const gpOk = !!gp && !!this.get("gpass") && (await checkPassword(gp, this.get("gpass")));
      if (members.length >= this.cap()) return json({ error: this.isGroup() ? "このグループはいっぱいはむ" : "ここはふたりだけのおへやはむ🔒" }, 403);
      // グループは、URL（リンク）を知っていれば、なまえを決めるだけで入れる。ふたりのおへやは招待リンクが必要
      if (!this.isGroup() && members.length >= 1 && body.invite !== this.get("invite")) {
        return json({ error: "招待リンクから開いてほしいはむ" }, 403);
      }
      if (members.length === 0) {
        if (this.isGroup()) {
          const title = String(body.title ?? "").trim().slice(0, 20) || "ハムハムトークグループ";
          if (gp && roomId) {
            if (!(await this.dirCall("claim", { key: await groupKey(title, gp), room: roomId })).ok) return json({ error: "同じグループ名とあいことばのグループがもうあるはむ" }, 409);
            this.set("gpass", await hashPassword(gp));
          }
          this.set("title", title);
        }
        if (!this.get("invite")) this.set("invite", randomHex(16));
      }
      const pass = this.isGroup() ? "" : await hashPassword(body.password);
      // 待っているあいだに先を越されていないか、もう一度たしかめる
      if (this.members().length !== members.length) return json({ error: "もういちど試してほしいはむ" }, 409);
      const { id } = this.sql
        .exec("INSERT INTO members (name, token, pass) VALUES (?, ?, ?) RETURNING id", name, randomHex(24), pass)
        .one();
      this.broadcast({ t: "partner", name, id });
      return json({ token: this.newSession(id) });
    }

    if (path === "/api/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const wrong = json({ error: "なまえかパスワードがちがうはむ" }, 401);
      const row = this.sql
        .exec("SELECT id, name, pass, fails, lock_until FROM members")
        .toArray()
        .find((m) => sameName(m.name, String(body.name ?? "")));
      if (this.isGroup()) return row ? json({ token: this.newSession(row.id) }) : json({ error: "そのなまえの人は、まだいないはむ" }, 401);
      if (!row) return wrong;
      if (row.lock_until > Date.now()) return json({ error: "まちがいが多いはむ。少し待ってからためしてね" }, 429);
      if (!(await checkPassword(String(body.password ?? ""), row.pass))) {
        const fails = row.fails + 1;
        const lock = fails >= MAX_FAILS ? Date.now() + Math.min(2 ** (fails - MAX_FAILS), 15) * 60000 : 0;
        this.sql.exec("UPDATE members SET fails = ?, lock_until = ? WHERE id = ?", fails, lock, row.id);
        return wrong;
      }
      this.sql.exec("UPDATE members SET fails = 0, lock_until = 0 WHERE id = ?", row.id);
      return json({ token: this.newSession(row.id) });
    }

    if (!me) return json({ error: "unauthorized" }, 401);

    if (path === "/api/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return json({ error: "websocket only" }, 426);
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ id: me.id, visible: true, seen: Date.now() });
      pair[1].send(JSON.stringify(this.initPayload(me.id)));
      // 電話が鳴っている最中に開いたら、そのまま着信画面を出す
      const ring = JSON.parse(this.get("ring") ?? "null");
      if (ring && ring.from !== me.id && Date.now() - ring.ts < RING_MS) pair[1].send(JSON.stringify({ t: "rtc", k: "offer", sdp: ring.sdp, video: !!ring.video, from: ring.from }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (path === "/api/password" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (this.isGroup()) return json({ error: "グループにパスワードはないはむ" }, 400);
      if (!validPassword(body.password)) return json({ error: `パスワードは${MIN_PASSWORD}文字以上にしてほしいはむ` }, 400);
      this.sql.exec("UPDATE members SET pass = ?, fails = 0, lock_until = 0 WHERE id = ?", await hashPassword(body.password), me.id);
      // ほかの端末は、新しいパスワードでログインしなおしてもらう
      this.sql.exec("DELETE FROM sessions WHERE member = ? AND token != ?", me.id, token);
      return json({ ok: true });
    }

    if (path === "/api/upload" && request.method === "POST") {
      const data = await request.arrayBuffer();
      if (data.byteLength > MAX_IMAGE) return json({ error: "画像が大きすぎるはむ" }, 413);
      const head = new Uint8Array(data.slice(0, 3));
      if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return json({ error: "JPEG だけ送れるはむ" }, 415);
      const id = randomHex(16);
      this.sql.exec("INSERT INTO images (id, data, ts) VALUES (?, ?, ?)", id, data, Date.now());
      return json({ id });
    }

    // ---- それぞれのアイコン（スタンプのイラスト or 写真）----
    if (path === "/api/avatar" && request.method === "POST") {   // 写真をアイコンにする（端末で正方形に切って縮小ずみ）
      const data = await request.arrayBuffer();
      if (data.byteLength > 300_000) return json({ error: "画像が大きすぎるはむ" }, 413);
      const head = new Uint8Array(data.slice(0, 3));
      if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return json({ error: "JPEG だけ送れるはむ" }, 415);
      const ts = Date.now();
      this.sql.exec("INSERT OR REPLACE INTO avatars (member, data, ts) VALUES (?, ?, ?)", me.id, data, ts);
      return this.setAvatar(me.id, `photo:${ts}`);
    }
    if (path === "/api/avatar/set" && request.method === "POST") {   // スタンプをアイコンにする／もとにもどす
      const body = await request.json().catch(() => ({}));
      const name = String(body.sticker ?? "");
      if (name && !/^[a-z]{2,16}$/.test(name)) return json({ error: "bad sticker" }, 400);
      this.sql.exec("DELETE FROM avatars WHERE member = ?", me.id);
      return this.setAvatar(me.id, name ? `sticker:${name}` : "");
    }
    const av = /^\/api\/avatar\/(\d+)$/.exec(path);
    if (av && request.method === "GET") {
      const row = this.sql.exec("SELECT data FROM avatars WHERE member = ?", Number(av[1])).toArray()[0];
      if (!row) return json({ error: "not found" }, 404);
      return new Response(row.data, { headers: { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" } });
    }

    const img = /^\/api\/img\/([0-9a-f]{32})$/.exec(path);
    if (img && request.method === "GET") {
      const row = this.sql.exec("SELECT data FROM images WHERE id = ?", img[1]).toArray()[0];
      if (!row) return json({ error: "not found" }, 404);
      return new Response(row.data, {
        headers: { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" },
      });
    }

    // ---- ハムハムアルバム（ふたりで作る共有アルバム。ぜんぶ = これまでの写真すべて）----
    if (path === "/api/albums" || path.startsWith("/api/albums/")) return this.albumApi(request, path, me);

    // グループのあいことばを決める・変える（グループ名＋あいことばで、どの端末からでも入れるようになる）
    if (path === "/api/gpass" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (!this.isGroup() || !roomId) return json({ error: "グループだけで使えるはむ" }, 400);
      if (!validGroupPass(body.pass)) return json({ error: "あいことばは4文字以上にしてほしいはむ" }, 400);
      if (!(await this.dirCall("claim", { key: await groupKey(this.get("title"), body.pass), room: roomId })).ok) {
        return json({ error: "同じグループ名とあいことばのグループがもうあるはむ。別のあいことばにしてね" }, 409);
      }
      this.set("gpass", await hashPassword(body.pass));
      return json({ ok: true });
    }

    // この端末とは別の端末（ホーム画面アプリなど）用に、ログイン状態をもうひとつ作る
    if (path === "/api/session" && request.method === "POST") return json({ token: this.newSession(me.id) });

    // 自分が入っているグループの一覧（ふたりの部屋のアカウントにひもづけて、どの端末からでも開けるようにする）
    if (path === "/api/links") {
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        if (!/^g-[0-9a-f]{16}$/.test(b.room ?? "") || !/^[0-9a-f]{48}$/.test(b.token ?? "")) return json({ error: "bad link" }, 400);
        if (this.sql.exec("SELECT COUNT(*) AS n FROM links WHERE member = ?", me.id).one().n >= 20) this.sql.exec("DELETE FROM links WHERE member = ? AND room != ?", me.id, b.room);
        this.sql.exec("INSERT OR REPLACE INTO links (member, room, title, token) VALUES (?, ?, ?, ?)", me.id, b.room, String(b.title ?? "").slice(0, 20) || "ハムハムトークグループ", b.token);
        return json({ ok: true });
      }
      return json({ links: this.sql.exec("SELECT room, title, token FROM links WHERE member = ?", me.id).toArray() });
    }

    if (path === "/api/logout" && request.method === "POST") {
      this.sql.exec("DELETE FROM sessions WHERE token = ?", token);
      return json({ ok: true });
    }

    // 通話用の中継サーバー情報。TURN の鍵があれば Cloudflare の無料 TURN も使う（なくても STUN だけで動く）
    if (path === "/api/ice") {
      const iceServers = [...STUN];
      const { TURN_KEY_ID: id, TURN_KEY_API_TOKEN: key } = this.env ?? {};
      if (id && key) {
        try {
          const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ttl: 3600 }),
          });
          if (r.ok) iceServers.push(...((await r.json()).iceServers ?? []));
        } catch {}
      }
      return json({ iceServers });
    }

    if (path === "/api/push" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const { endpoint } = body;
      if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) return json({ error: "bad endpoint" }, 400);
      this.sql.exec("INSERT OR REPLACE INTO subs (endpoint, member) VALUES (?, ?)", endpoint, me.id);
      this.set("origin", url.origin);
      // 登録できたかすぐ分かるように、この端末へお試し通知を 1 通送る
      const test = body.test ? await sendPush(endpoint, url.origin, await this.vapid()).catch((e) => `error ${e.message}`) : null;
      return json({ ok: true, test });
    }

    return json({ error: "not found" }, 404);
  }

  /** ふたりで交互に遊ぶゲーム（合体ゲーム / オセロ）。順番と勝敗はここで管理する */
  gameMsg(meId, data) {
    const g = data.g;
    if (g !== "suika" && g !== "othello") return;
    const all = this.members();
    const other = all.find((m) => m.id !== meId)?.id;
    if (!other || all.length !== 2) return;                     // 相手がまだ来ていない／グループではふたり用ゲームはお休み
    let st = JSON.parse(this.get(`game:${g}`) ?? "null");
    const finish = (winner) => {                               // 通算の勝ち数
      const tally = JSON.parse(this.get("tally") ?? "{}");
      tally[g] = tally[g] ?? {};
      if (winner) tally[g][winner] = (tally[g][winner] ?? 0) + 1;
      this.set("tally", JSON.stringify(tally));
    };
    if (data.a === "new") {
      st = g === "suika"
        ? { seed: crypto.getRandomValues(new Uint32Array(1))[0], drops: [], first: meId, over: false, scores: {}, winner: null }
        : newOthello(meId, other);
    } else if (!st) {
      return;
    } else if (g === "suika" && data.a === "drop") {
      const turn = st.drops.length % 2 === 0 ? st.first : st.first === meId ? other : meId;
      const x = Number(data.x);
      if (st.over || turn !== meId || !(x >= 0 && x <= 360) || st.drops.length >= 400) return;
      st.drops.push({ x: Math.round(x * 100) / 100, by: meId });
    } else if (g === "suika" && data.a === "end") {
      if (st.over) return;
      const ids = new Set(this.members().map((m) => m.id));
      const scores = {};
      for (const [k, v] of Object.entries(data.scores ?? {})) if (ids.has(Number(k))) scores[k] = Math.max(0, Math.min(10_000_000, Math.floor(Number(v) || 0)));
      const a = scores[meId] ?? 0, b = scores[other] ?? 0;
      st.over = true; st.scores = scores; st.winner = a === b ? null : a > b ? meId : other;
      finish(st.winner);
    } else if (g === "othello" && data.a === "move") {
      const next = othelloMove(st, meId, Number(data.i));
      if (!next) return;
      st = next;
      if (st.over) finish(st.winner);
    } else {
      return;
    }
    this.set(`game:${g}`, JSON.stringify(st));
    this.broadcast({ t: "game", g, state: st, tally: JSON.parse(this.get("tally") ?? "{}") });
    if (data.a !== "end") this.ctx.waitUntil(this.notifyPartner(meId));   // 相手の番になったらお知らせ
  }

  setAvatar(id, avatar) {
    this.sql.exec("UPDATE members SET avatar = ? WHERE id = ?", avatar, id);
    this.broadcast({ t: "avatar", id, avatar });
    return json({ ok: true, avatar });
  }

  albumApi(request, path, me) {
    const parts = path.split("/").slice(3); // ["12", "add"] など
    const [idPart, action] = parts;
    const cleanName = (v) => String(v ?? "").trim().slice(0, 30);
    const idsOf = (b) => (Array.isArray(b?.images) ? b.images : []).filter((i) => /^[0-9a-f]{32}$/.test(i)).slice(0, 200);
    const done = (extra = {}) => { this.broadcast({ t: "album" }); return json({ ok: true, ...extra }); };
    const exec = (q, ...a) => this.sql.exec(q, ...a).toArray();
    const run = async () => {
      if (!idPart) {
        if (request.method === "GET") {
          const albums = exec(`SELECT a.id, a.name, COUNT(i.image) AS count,
              (SELECT image FROM album_items WHERE album = a.id ORDER BY ts DESC LIMIT 1) AS cover
            FROM albums a LEFT JOIN album_items i ON i.album = a.id GROUP BY a.id ORDER BY a.id`);
          const all = exec("SELECT id FROM images ORDER BY ts DESC");
          return json({ albums, all: { count: all.length, cover: all[0]?.id ?? null, covers: all.slice(0, 4).map((r) => r.id) } });
        }
        if (request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          const name = cleanName(body.name);
          if (!name) return json({ error: "アルバムの名前をいれてね" }, 400);
          if (exec("SELECT COUNT(*) AS n FROM albums")[0].n >= 100) return json({ error: "アルバムが多すぎるはむ" }, 400);
          const { id } = this.sql.exec("INSERT INTO albums (name, ts) VALUES (?, ?) RETURNING id", name, Date.now()).one();
          const ids = idsOf(body);
          for (const img of ids) if (exec("SELECT 1 FROM images WHERE id = ?", img).length) this.sql.exec("INSERT OR IGNORE INTO album_items VALUES (?, ?, ?)", id, img, Date.now());
          return done({ id });
        }
        return json({ error: "method" }, 405);
      }
      if (idPart === "all" && !action && request.method === "GET") {
        return json({ name: "ぜんぶ", items: exec("SELECT id FROM images ORDER BY ts DESC LIMIT 1000").map((r) => r.id) });
      }
      const id = Number(idPart);
      const album = exec("SELECT id, name FROM albums WHERE id = ?", id)[0];
      if (!album) return json({ error: "not found" }, 404);
      if (!action && request.method === "GET") {
        return json({ name: album.name, items: exec("SELECT image FROM album_items WHERE album = ? ORDER BY ts DESC", id).map((r) => r.image) });
      }
      if (!action && request.method === "DELETE") {   // アルバムを消しても、写真そのものは残る
        this.sql.exec("DELETE FROM album_items WHERE album = ?", id);
        this.sql.exec("DELETE FROM albums WHERE id = ?", id);
        return done();
      }
      const body = await request.json().catch(() => ({}));
      if (!action && request.method === "POST") {      // 名前を変える
        const name = cleanName(body.name);
        if (!name) return json({ error: "アルバムの名前をいれてね" }, 400);
        this.sql.exec("UPDATE albums SET name = ? WHERE id = ?", name, id);
        return done();
      }
      if (action === "add" && request.method === "POST") {
        let n = 0;
        for (const img of idsOf(body)) {
          if (!exec("SELECT 1 FROM images WHERE id = ?", img).length) continue;
          if (exec("SELECT 1 FROM album_items WHERE album = ? AND image = ?", id, img).length) continue;
          this.sql.exec("INSERT INTO album_items VALUES (?, ?, ?)", id, img, Date.now());
          n++;
        }
        return done({ added: n });
      }
      if (action === "remove" && request.method === "POST") {
        for (const img of idsOf(body)) this.sql.exec("DELETE FROM album_items WHERE album = ? AND image = ?", id, img);
        return done();
      }
      return json({ error: "not found" }, 404);
    };
    return run();
  }

  initPayload(meId) {
    const members = this.members();
    const partner = members.find((m) => m.id !== meId);
    const messages = this.sql
      .exec("SELECT id, sender, kind, body, ts FROM messages ORDER BY id DESC LIMIT ?", HISTORY_LIMIT)
      .toArray()
      .reverse();
    return {
      t: "init",
      me: meId,
      partner: partner?.name ?? null,
      partnerRead: partner?.read_id ?? 0,
      reads: Object.fromEntries(members.filter((m) => m.id !== meId).map((m) => [m.id, m.read_id])),
      group: this.isGroup(), cap: this.cap(), title: this.get("title"),
      anniversary: this.get("anniversary"),
      members: members.map(({ id, name, avatar }) => ({ id, name, avatar: avatar ?? "" })),
      games: { suika: JSON.parse(this.get("game:suika") ?? "null"), othello: JSON.parse(this.get("game:othello") ?? "null") },
      tally: JSON.parse(this.get("tally") ?? "{}"),
      birthdays: JSON.parse(this.get("birthdays") ?? "{}"),
      reactions: this.sql.exec("SELECT msg, member, emoji FROM reactions WHERE msg >= ?", messages[0]?.id ?? 0).toArray(),
      messages,
    };
  }

  broadcast(data) {
    const text = JSON.stringify(data);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {}
    }
  }

  async webSocketMessage(ws, raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const att = ws.deserializeAttachment();
    const meId = att.id;

    if (data.t === "msg") {
      const kind = ["sticker", "image"].includes(data.kind) ? data.kind : "text";
      const body = String(data.body ?? "").slice(0, MAX_TEXT);
      if (kind === "image") {
        const m = IMAGE_BODY.exec(body);
        if (!m || !this.sql.exec("SELECT 1 FROM images WHERE id = ?", m[1]).toArray().length) return;
      }
      if (!body.trim()) return;
      const ts = Date.now();
      const { id } = this.sql
        .exec("INSERT INTO messages (sender, kind, body, ts) VALUES (?, ?, ?, ?) RETURNING id", meId, kind, body, ts)
        .one();
      this.broadcast({ t: "msg", m: { id, sender: meId, kind, body, ts }, cid: data.cid });
      this.ctx.waitUntil(this.notifyPartner(meId));
    } else if (data.t === "read") {
      const id = Number(data.id) || 0;
      this.sql.exec("UPDATE members SET read_id = MAX(read_id, ?) WHERE id = ?", id, meId);
      this.broadcast({ t: "read", by: meId, id });
    } else if (data.t === "react") {
      // リアクション：同じものをもう一度押すと消える。ちがうものを押すと入れかわる（1人1つ）
      const id = Number(data.id) || 0;
      const e = REACTIONS.includes(data.e) ? data.e : "";
      if (!this.sql.exec("SELECT 1 FROM messages WHERE id = ?", id).toArray().length) return;
      const cur = this.sql.exec("SELECT emoji FROM reactions WHERE msg = ? AND member = ?", id, meId).toArray()[0]?.emoji ?? "";
      const next = e === cur ? "" : e;
      if (next) this.sql.exec("INSERT OR REPLACE INTO reactions (msg, member, emoji) VALUES (?, ?, ?)", id, meId, next);
      else this.sql.exec("DELETE FROM reactions WHERE msg = ? AND member = ?", id, meId);
      this.broadcast({ t: "react", id, by: meId, e: next });
    } else if (data.t === "game") {
      this.gameMsg(meId, data);
    } else if (data.t === "rtc") {
      // 電話のやりとり（offer / answer / bye）を、相手の端末へ中継するだけ
      const k = data.k;
      if (!["offer", "answer", "bye"].includes(k) || this.members().length > 2) return;   // 通話はふたり用
      const sdp = typeof data.sdp === "string" && data.sdp.length <= MAX_SDP ? data.sdp : undefined;
      if (k !== "bye" && !sdp) return;
      const video = !!data.video;
      if (k === "offer") this.set("ring", JSON.stringify({ from: meId, sdp, video, ts: Date.now() }));
      else this.set("ring", "null");
      const text = JSON.stringify({ t: "rtc", k, sdp, video, from: meId });
      for (const other of this.ctx.getWebSockets()) {
        if (other.deserializeAttachment()?.id === meId) continue;
        try { other.send(text); } catch {}
      }
      if (k === "offer") this.ctx.waitUntil(this.notifyPartner(meId));
    } else if (data.t === "vis") {
      ws.serializeAttachment({ ...att, visible: !!data.v, seen: Date.now() });
    } else if (data.t === "bday") {
      // ふたりの誕生日（どちらのぶんも、どちらでも入力できる）
      const id = Number(data.id);
      if (!this.members().some((m) => m.id === id)) return;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : "";
      const all = JSON.parse(this.get("birthdays") ?? "{}");
      if (date) all[id] = date; else delete all[id];
      this.set("birthdays", JSON.stringify(all));
      this.broadcast({ t: "bday", id, date });
    } else if (data.t === "anniv") {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : "";
      this.set("anniversary", date);
      this.broadcast({ t: "anniv", date });
    }
  }

  webSocketClose(ws) {
    try {
      ws.close(1000);
    } catch {}
  }

  /** 相手がアプリを開いていないときだけ通知を送る */
  async notifyPartner(senderId) {
    // 「いま画面を見ている」= 表示中で、直近 25 秒以内に生存確認(ping)が来ている端末がある。
    // スマホはアプリを閉じた瞬間に連絡が途切れることがあるので、ping が止まったら見ていない扱いにする。
    // グループでは、見ている人にだけ送らず、見ていない人みんなに送る
    const now = Date.now();
    const watching = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a || a.id === senderId || !a.visible) continue;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (now - Math.max(a.seen ?? 0, lastPing) < 25000) watching.add(a.id);
    }
    const subs = this.sql.exec("SELECT endpoint, member FROM subs WHERE member != ?", senderId).toArray().filter((s) => !watching.has(s.member));
    if (!subs.length) return;
    const keys = await this.vapid();
    const subject = this.get("origin") ?? "https://hamham-talk.invalid";
    await Promise.all(
      subs.map(async ({ endpoint }) => {
        const result = await sendPush(endpoint, subject, keys).catch((e) => `error ${e.message}`);
        if (result === "gone") this.sql.exec("DELETE FROM subs WHERE endpoint = ?", endpoint);
        else if (result !== "ok") console.error("push failed:", result);
      })
    );
  }
}
