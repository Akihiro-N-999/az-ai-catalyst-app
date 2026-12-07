// Markdown の正本（ノート・問題）を読み取る。ブラウザーと Node の両方で動く（DOM を使わない）。

const ANY_HEAD = /^#{1,2}\s+.+$/gm;
const Q_HEAD = /^##\s*(?:練習問題|設問)\s*(\d+)\s*[.．]?\s*$/gm;
const E_HEAD = /^##\s*問\s*(\d+)\s*[：:]\s*([A-F])\s*$/gm;
const OPT = /^-\s*\*\*([A-F])[.．]\*\*\s*(.+)$/;
const META = /<!--\s*exam:\s*(.+?)\|\s*objective:\s*(.+?)\|\s*area:\s*(.+?)\|\s*note:\s*(\S+)\s*-->/;
// 弱点克服の問題（review-NN）だけに付ける：<!-- review: round=2 | base=ai-901/set-01#6 -->
const REVIEW = /<!--\s*review:\s*round=(\d+)\s*\|\s*base=(\S+)\s*-->/;

function blocks(text, headRe) {
  const heads = [...text.matchAll(ANY_HEAD)].map((m) => m.index);
  const out = new Map();
  for (const m of text.matchAll(headRe)) {
    const next = heads.find((h) => h > m.index);
    out.set(Number(m[1]), { m, body: text.slice(m.index + m[0].length, next ?? text.length) });
  }
  return out;
}

// フロントマター（このリポジトリで使う項目だけ）
export function parseFrontMatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: md };
  const y = m[1];
  const pick = (k) => {
    const r = y.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'));
    return r ? r[1].replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '') : undefined;
  };
  const objectives = [...y.matchAll(/^\s+objective:\s*"?(.*?)"?\s*$/gm)].map((r) => r[1]);
  return {
    meta: {
      id: pick('id'),
      title: pick('title'),
      skill_area: pick('skill_area'),
      status: pick('status'),
      kind: pick('kind'),
      base_note: pick('base_note'),
      last_verified: pick('last_verified'),
      objectives,
    },
    body: md.slice(m[0].length),
  };
}

// 段落の配列にする。行全体がバッククォートの行が続く所はコードのまとまりにする
export function stemParts(text) {
  const parts = [];
  let para = [];
  let code = [];
  const flush = () => {
    if (para.length) parts.push({ type: 'p', text: para.join('') });
    if (code.length) parts.push({ type: 'code', lines: code });
    para = [];
    code = [];
  };
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const isCode = /^`.*`$/.test(l) && l.length > 1;
    if (!l || l === '---') { flush(); continue; }
    if (isCode) {
      if (para.length) { parts.push({ type: 'p', text: para.join('') }); para = []; }
      code.push(l.slice(1, -1));
    } else {
      if (code.length) { parts.push({ type: 'code', lines: code }); code = []; }
      para.push(l);
    }
  }
  flush();
  return parts;
}

// 設問ファイルと回答解説ファイルから、問題の配列を作る
export function parseQuestionSet(qText, eText, setId) {
  const title = (qText.match(/^#\s+(.+)$/m) || [, setId])[1].replace(/\s*設問\s*$/, '');
  const qb = blocks(qText, Q_HEAD);
  const eb = blocks(eText, E_HEAD);
  const questions = [];
  for (const [n, { body }] of qb) {
    const lines = body.split('\n');
    const options = [];
    const stemLines = [];
    for (const l of lines) {
      const o = l.trim().match(OPT);
      if (o) options.push({ key: o[1], text: o[2].trim() });
      else stemLines.push(l);
    }
    const e = eb.get(n);
    let answer = null, meta = {}, explanations = {}, hint = '', noteTitle = '';
    if (e) {
      answer = e.m[2];
      const mm = e.body.match(META);
      if (mm) meta = { exam: mm[1].trim(), objective: mm[2].trim(), area: mm[3].trim(), note: mm[4].trim() };
      const rv = e.body.match(REVIEW);
      if (rv) meta = { ...meta, round: Number(rv[1]), base: rv[2].split(',') };
      for (const l of e.body.split('\n')) {
        const o = l.trim().match(OPT);
        if (o) explanations[o[1]] = o[2].trim();
        const h = l.match(/^考え方[：:]\s*(.+)$/);
        if (h) hint = h[1].trim();
        const t = l.match(/^根拠ノート[：:]\s*(.+)$/);
        if (t) noteTitle = t[1].trim();
      }
    }
    questions.push({
      id: `${setId}#${n}`, set: setId, setTitle: title, n,
      stem: stemParts(stemLines.join('\n')), options, answer, explanations, hint, noteTitle, ...meta,
    });
  }
  return { id: setId, title, questions };
}

// _index.md の「ノート一覧」の表から、ノートの順番を読む（topics/ と reinforce/ へのリンクの出現順）
export function noteOrderFromIndex(indexMd) {
  const order = [];
  for (const m of indexMd.matchAll(/\]\(((?:topics|reinforce)\/[^)\s]+\.md)\)/g)) {
    const p = 'knowledge/' + m[1];
    if (!order.includes(p)) order.push(p);
  }
  return order;
}

// ノートの h2 見出しを並べる（「わからない」ボタン用）
export function headings(body) {
  return [...body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());
}

// 相対パスを、リポジトリのルートからのパスにする
export function resolvePath(fromFile, rel) {
  const base = fromFile.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '..') base.pop();
    else if (seg !== '.' && seg !== '') base.push(seg);
  }
  return base.join('/');
}
