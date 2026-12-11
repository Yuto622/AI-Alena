/** ふつうの文を「はむ語」にする（文末に「はむ」をつける） */
export function toHamu(text) {
  return text
    .split("\n")
    .map((line) =>
      line.replace(/([^。！？!?〜ー…\s]+)([。！？!?〜ー…]*)(\s*)/gu, (m, body, punct, space) => {
        // 絵文字だけ・すでに「はむ」で終わる文はそのまま
        if (!/[\p{L}\p{N}]/u.test(body)) return m;
        const tail = body.match(/[^\p{L}\p{N}]+$/u)?.[0] ?? "";
        const core = tail ? body.slice(0, -tail.length) : body;
        if (/(はむ|ハム)$/.test(core)) return m;
        return `${core}はむ${tail}${punct}${space}`;
      })
    )
    .join("\n");
}

/** 記念日から今日が何日目か（当日 = 1日目、端末のローカル日付） */
export function daysTogether(anniversary, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anniversary ?? "");
  if (!m) return null;
  const start = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.floor((today - start) / 86400000) + 1;
  return days >= 1 ? days : null;
}

/** 季節の日（月, 日 → テーマ） */
const SEASONAL = {
  "1-1": { id: "newyear", emoji: "🎍", title: "あけましておめでとう", sub: "今年もふたりでラブラブはむ" },
  "2-14": { id: "valentine", emoji: "🍫", title: "ハッピーバレンタイン", sub: "チョコよりあまい一日にするはむ" },
  "3-14": { id: "whiteday", emoji: "🍬", title: "ホワイトデー", sub: "ありがとうの気持ちを伝える日はむ" },
  "7-7": { id: "tanabata", emoji: "🎋", title: "七夕", sub: "ふたりの願いごとが叶いますようにはむ" },
  "10-31": { id: "halloween", emoji: "🎃", title: "ハッピーハロウィン", sub: "トリック・オア・ハムはむ" },
  "12-24": { id: "xmas", emoji: "🎄", title: "メリークリスマス", sub: "ふたりですてきな夜を過ごすはむ" },
  "12-25": { id: "xmas", emoji: "🎄", title: "メリークリスマス", sub: "ふたりですてきな一日を過ごすはむ" },
  "12-31": { id: "oomisoka", emoji: "🔔", title: "大晦日", sub: "今年もいっぱいありがとうはむ" },
};

/** メニューでテーマを試し見するための見本 */
export const SAMPLE_DAYS = [
  { id: "days", emoji: "🎉", title: "100日記念日", sub: "ふたりが付き合って 100日目はむ！", hero: true },
  { id: "month", emoji: "💗", title: "6ヶ月記念日", sub: "ふたりで過ごした半年に、ありがとうはむ", hero: true },
  { id: "year", emoji: "💍", title: "1周年記念日", sub: "ずっといっしょにいてくれてありがとうはむ", hero: true },
  { id: "birthday", emoji: "🎂", title: "お誕生日", sub: "生まれてきてくれてありがとうはむ！" },
  ...Object.values(SEASONAL).filter((v, i, a) => a.findIndex((x) => x.id === v.id) === i),
];

/**
 * 今日が「節目の日」ならその情報を返す（なければ null）。
 * 優先順位: 誕生日 > 周年 > 100日ごと > ◯ヶ月 > 季節の日
 * anniversary: "YYYY-MM-DD" / birthdays: [{ name, date: "YYYY-MM-DD" }]
 */
export function specialDay(anniversary, birthdays = [], now = new Date()) {
  const y = now.getFullYear(), mo = now.getMonth() + 1, d = now.getDate();
  for (const b of birthdays) {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(b.date ?? "");
    if (m && +m[1] === mo && +m[2] === d) {
      return { id: "birthday", emoji: "🎂", title: `${b.name}のお誕生日`, sub: "生まれてきてくれてありがとうはむ！" };
    }
  }
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anniversary ?? "");
  const days = daysTogether(anniversary, now);
  if (a && days && days > 1) {
    const lastDom = new Date(y, mo, 0).getDate();
    if (d === Math.min(+a[3], lastDom)) {       // 毎月の記念日（31日などは月末に）
      const months = (y - +a[1]) * 12 + (mo - +a[2]);
      if (months >= 12 && months % 12 === 0) {
        return { id: "year", emoji: "💍", title: `${months / 12}周年記念日`, sub: "ずっといっしょにいてくれてありがとうはむ" };
      }
      if (days % 100 !== 0 && months >= 1) {
        return { id: "month", emoji: "💗", title: `${months}ヶ月記念日`, sub: `ふたりで過ごした ${months}ヶ月に、ありがとうはむ` };
      }
    }
    if (days % 100 === 0) {
      return { id: "days", emoji: "🎉", title: `${days}日記念日`, sub: `ふたりが付き合って ${days}日目はむ！` };
    }
  }
  return SEASONAL[`${mo}-${d}`] ?? null;
}
