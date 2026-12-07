// 弱点の克服（2周目・3周目）の状態を決める。DOM を使わない（Node でテストできる）。
//
// 1周目：ふつうの問題セット（set-NN）
// 2周目：まちがえた出題範囲の項目（objective）について、状況を変えた問題（review-NN、round=2）
// 3周目：2周目でもまちがえた項目について、補強ノート（knowledge/reinforce/）と、角度を変えた問題（round=3）
// 卒業：その項目の最後の2回が正解で、そのうち1回は「一度もまちがえていない問題」での正解
//       （同じ問題の答えを覚えただけでは卒業にしない）

export const MASTER_STREAK = 2;

// 項目ごとの状態。まちがえたことのある項目だけを返す
export function weakItems(content, records) {
  const qById = new Map(content.questions.map((q) => [q.id, q]));
  const history = new Map(); // objective → 回答（古い順）
  for (const a of [...records.answers].sort((x, y) => x.at.localeCompare(y.at))) {
    const q = qById.get(a.id);
    if (!q || !q.objective) continue;
    if (!history.has(q.objective)) history.set(q.objective, []);
    history.get(q.objective).push({ ...a, q });
  }
  const answered = new Set(records.answers.map((a) => a.id));
  const items = [];
  for (const [objective, hist] of history) {
    const wrongs = hist.filter((a) => !a.correct);
    if (!wrongs.length) continue;
    const everWrong = new Set(wrongs.map((a) => a.id));
    const tail = hist.slice(-MASTER_STREAK);
    const mastered = tail.length === MASTER_STREAK && tail.every((a) => a.correct)
      && tail.some((a) => !everWrong.has(a.id));
    const qs = content.questions.filter((q) => q.objective === objective);
    const reviewQs = qs.filter((q) => q.round);
    const maxRound = Math.max(1, ...reviewQs.map((q) => q.round));
    const unanswered = reviewQs.filter((q) => !answered.has(q.id));
    const reinforce = content.notes.filter((n) => n.kind === 'reinforce' && n.objectives.includes(objective));
    // 2周目・3周目の問題でまちがえたか
    const wrongInRound = (r) => wrongs.some((a) => (a.q.round || 1) >= r);
    let stage;
    if (mastered) stage = 'mastered';
    else if (unanswered.length) stage = 'solve'; // 作った問題がまだ残っている → アプリで解く
    else if (maxRound < 2) stage = 'make-round2';
    else if (maxRound < 3 && wrongInRound(2)) stage = 'make-round3';
    else if (maxRound < 3) stage = 'solve-again'; // 2周目は正解したが、最後の2回がそろっていない
    else if (wrongInRound(3)) stage = 'rethink';
    else stage = 'solve-again';
    const last = hist[hist.length - 1];
    items.push({
      objective,
      section: qs[0]?.section || null,
      notePaths: [...new Set(qs.filter((q) => !q.round).map((q) => q.note))],
      wrongIds: [...everWrong],
      attempts: hist.length,
      wrongCount: wrongs.length,
      lastCorrect: last.correct,
      lastAt: last.at,
      maxRound,
      unanswered: unanswered.map((q) => q.id),
      reinforce: reinforce.map((n) => n.path),
      mastered,
      stage,
    });
  }
  const order = { 'make-round3': 0, rethink: 1, 'make-round2': 2, solve: 3, 'solve-again': 4, mastered: 9 };
  return items.sort((a, b) => order[a.stage] - order[b.stage] || b.wrongCount - a.wrongCount);
}

export const STAGE_LABEL = {
  'make-round2': '2周目の問題を作る',
  'make-round3': '補強ノートと3周目の問題を作る',
  rethink: '補強ノートを見直す（3周目でもまちがえた）',
  solve: '作った問題を解く',
  'solve-again': 'もう一度解いて確かめる',
  mastered: '卒業',
};

// Claude に頼むことがあるか（アプリの「今日」に出す）
export function needsClaude(items) {
  return items.filter((i) => ['make-round2', 'make-round3', 'rethink'].includes(i.stage));
}
