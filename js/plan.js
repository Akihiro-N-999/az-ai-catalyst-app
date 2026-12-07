// 出題範囲ごとの正答率と「今日の60分」を決める。DOM を使わない（Node でテストできる）。
import { latestAnswers, lastRead } from './store.js';
import { weakItems } from './weak.js';

export function sectionIndex(config) {
  const m = new Map();
  for (const s of config.exam.sections) for (const o of s.objectives) m.set(o, s.id);
  return m;
}

export function enrich(content, config) {
  const idx = sectionIndex(config);
  for (const n of content.notes) {
    n.sections = [...new Set(n.objectives.map((o) => idx.get(o)).filter(Boolean))].sort();
  }
  for (const q of content.questions) q.section = idx.get(q.objective) || null;
  return content;
}

export function sectionStats(content, records, config) {
  const latest = latestAnswers(records);
  return config.exam.sections.map((s) => {
    const qs = content.questions.filter((q) => q.section === s.id);
    const done = qs.filter((q) => latest.has(q.id));
    const correct = done.filter((q) => latest.get(q.id).correct).length;
    return {
      ...s,
      total: qs.length,
      answered: done.length,
      correct,
      rate: done.length ? correct / done.length : null,
      notes: content.notes.filter((n) => n.sections.includes(s.id) && n.kind !== 'reinforce'),
      sets: [...new Set(qs.map((q) => q.set))],
    };
  });
}

export function overall(content, records) {
  const latest = latestAnswers(records);
  const done = content.questions.filter((q) => latest.has(q.id));
  const correct = done.filter((q) => latest.get(q.id).correct).length;
  return { total: content.questions.length, answered: done.length, correct, rate: done.length ? correct / done.length : null };
}

// 弱い順：まだ解いていない範囲 → 正答率の低い範囲
function weakOrder(stats) {
  return [...stats].sort((a, b) => (a.rate ?? -1) - (b.rate ?? -1));
}

export function todayPlan(content, records, config, size = 10, focusPath = null) {
  const stats = sectionStats(content, records, config);
  const reads = lastRead(records);
  const latest = latestAnswers(records);
  const examNotes = content.notes.filter((n) => n.sections.length && n.kind !== 'reinforce');
  const weak = weakItems(content, records).filter((i) => !i.mastered);

  // 読むノート：まだ読んでいない補強ノート → まだ読んでいないノートを目次の順に。全部読んだら、いちばん弱い範囲のノートのうち、読んでから最も時間がたったもの
  let note = content.notes.find((n) => n.kind === 'reinforce' && !reads.has(n.path)
    && weak.some((i) => i.reinforce.includes(n.path)));
  let reason = '補強ノート（まちがえた所をもう一度）';
  if (!note) {
    note = examNotes.find((n) => !reads.has(n.path));
    reason = 'まだ読んでいないノート（目次の順）';
  }
  if (!note) {
    for (const s of weakOrder(stats)) {
      const cands = examNotes.filter((n) => n.sections.includes(s.id));
      if (cands.length) {
        note = cands.sort((a, b) => (reads.get(a.path) || '').localeCompare(reads.get(b.path) || ''))[0];
        reason = s.rate == null ? `${s.id} はまだ解いていない` : `${s.id} の正答率が低い（${Math.round(s.rate * 100)}%）`;
        break;
      }
    }
  }

  // 解く問題：前回まちがえた問題 → 弱点克服（2周目・3周目）のまだ解いていない問題 → 今日のノートのまだ解いていない問題
  //   → ほかのまだ解いていない問題 → 卒業していない弱点の、正解した問題 → 正解した問題の古い順
  const rank = new Map(weakOrder(stats).map((s, i) => [s.id, i]));
  const wrong = content.questions.filter((q) => latest.has(q.id) && !latest.get(q.id).correct)
    .sort((a, b) => (rank.get(a.section) ?? 99) - (rank.get(b.section) ?? 99));
  const fresh = content.questions.filter((q) => !latest.has(q.id));
  const target = focusPath || note?.path;
  const freshReview = fresh.filter((q) => q.round);
  const freshNote = fresh.filter((q) => q.note === target);
  const freshOther = fresh.filter((q) => !freshNote.includes(q));
  const old = content.questions.filter((q) => latest.has(q.id) && latest.get(q.id).correct)
    .sort((a, b) => latest.get(a.id).at.localeCompare(latest.get(b.id).at));
  const weakObj = new Set(weak.map((i) => i.objective));
  const recheck = old.filter((q) => weakObj.has(q.objective));
  const picked = [];
  const order = focusPath
    ? [...freshNote, ...wrong, ...freshReview, ...freshOther, ...recheck, ...old]
    : [...wrong, ...freshReview, ...freshNote, ...freshOther, ...recheck, ...old];
  for (const q of order) {
    if (!picked.includes(q)) picked.push(q);
    if (picked.length >= size) break;
  }
  return { note, reason, questions: picked, wrongCount: wrong.length, reviewCount: picked.filter((q) => freshReview.includes(q)).length, stats, weak };
}
