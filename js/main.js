// 学習アプリの画面。教材（ノート・問題）は GitHub の非公開リポジトリから読み込むだけで、このアプリには含めない。
import { GitHub } from './github.js';
import { parseFrontMatter, parseQuestionSet, noteOrderFromIndex, resolvePath } from './parse.js';
import { Store, latestAnswers, lastRead } from './store.js';
import { enrich, sectionStats, overall, todayPlan } from './plan.js';
import { needsClaude, STAGE_LABEL } from './weak.js';

const CDN = 'https://cdn.jsdelivr.net/npm';
const KEY_SETTINGS = 'azc.settings';
const KEY_CONTENT = 'azc.content';

const $view = document.getElementById('view');
const $sync = document.getElementById('sync');

let config;          // config.json ＋ この端末の設定
let gh;              // GitHub の API
let branch;          // 教材のブランチ
let content;         // ノートと問題
let session = null;  // ドリルの進行中のセッション
const store = new Store();
const blobUrls = new Map();

// ---------- 小さな道具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
const short = (n) => n.title.split(' — ')[0];
const reinforceFor = (pred) => content.notes.filter((n) => n.kind === 'reinforce' && pred(n));
const noteHref = (p, from) => `#/note/${encodeURIComponent(p)}${from ? `?from=${from}` : ''}`;
const ICON_BOOK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/></svg>';
const ICON_Q = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14"/><path d="M12 17h.01"/></svg>';

function settings() {
  return JSON.parse(localStorage.getItem(KEY_SETTINGS) || '{}');
}

function issueUrl(note, section) {
  const u = new URL(`https://github.com/${config.owner}/${config.repo}/issues/new`);
  u.searchParams.set('template', 'note-question.yml');
  u.searchParams.set('title', `[わからない] ${note.title.split(' — ')[0]}${section ? ` / ${section}` : ''}`);
  u.searchParams.set('note', `${note.path}（${note.title}）`);
  if (section) u.searchParams.set('section', section);
  return u.toString();
}

function setTab(tab) {
  document.querySelectorAll('[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
}

function render(html, tab) {
  $view.innerHTML = html;
  setTab(tab);
  window.scrollTo(0, 0);
}

function showSync() {
  const p = store.pending;
  const n = p.answers.length + p.reads.length;
  const text = { local: 'この端末だけに記録', syncing: '同期中…', synced: n ? `未送信 ${n}件` : '同期済み', error: `同期できません（未送信 ${n}件）` }[store.status];
  $sync.textContent = text;
  $sync.classList.toggle('error', store.status === 'error');
}
store.onChange(showSync);

// ---------- 教材の読み込み ----------
async function loadContent(force = false) {
  const ref = await gh.req(`/git/ref/heads/${encodeURIComponent(branch)}`);
  const sha = ref.object.sha;
  const cached = JSON.parse(localStorage.getItem(KEY_CONTENT) || 'null');
  if (!force && cached && cached.sha === sha && cached.owner === config.owner && cached.repo === config.repo) return cached.data;

  const files = await gh.listFiles(sha);
  const indexMd = await gh.text('knowledge/_index.md', sha);
  const order = noteOrderFromIndex(indexMd);
  const notePaths = files.filter((p) => (p.startsWith('knowledge/topics/') || p.startsWith('knowledge/reinforce/'))
    && p.endsWith('.md') && !p.endsWith('/README.md'));
  notePaths.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
  const notes = await Promise.all(notePaths.map(async (path) => {
    const { meta, body } = parseFrontMatter(await gh.text(path, sha));
    return { path, title: meta.title || path, objectives: meta.objectives || [], status: meta.status, last_verified: meta.last_verified, skill_area: meta.skill_area, kind: meta.kind, base_note: meta.base_note, body };
  }));
  const dir = config.exam.questionsDir.replace(/\/$/, '');
  const qFiles = files.filter((p) => p.startsWith(dir + '/') && p.endsWith('_設問.md')).sort();
  const sets = [];
  const questions = [];
  await Promise.all(qFiles.map(async (qp) => {
    const ep = qp.replace(/_設問\.md$/, '_回答解説.md');
    if (!files.includes(ep)) return;
    const id = qp.slice(0, -'_設問.md'.length).replace(/^questions\//, '');
    const s = parseQuestionSet(await gh.text(qp, sha), await gh.text(ep, sha), id);
    sets.push({ id, title: s.title, count: s.questions.length });
    questions.push(...s.questions);
  }));
  sets.sort((a, b) => a.id.localeCompare(b.id));
  questions.sort((a, b) => a.set.localeCompare(b.set) || a.n - b.n);
  const data = { notes, sets, questions, loadedAt: new Date().toISOString() };
  try {
    localStorage.setItem(KEY_CONTENT, JSON.stringify({ sha, owner: config.owner, repo: config.repo, data }));
  } catch { /* 容量が足りなければ毎回読み込む */ }
  return data;
}

// ---------- 今日 ----------
function viewToday() {
  const recs = store.all;
  const plan = todayPlan(content, recs, config);
  const ov = overall(content, recs);
  const weak = plan.stats.filter((s) => s.rate != null).sort((a, b) => a.rate - b.rate).slice(0, 3);
  const d = new Date();
  const date = `${d.getMonth() + 1}月${d.getDate()}日（${'日月火水木金土'[d.getDay()]}）`;
  const ready = ov.rate != null && ov.rate >= config.exam.passTarget && ov.answered >= ov.total * 0.8;
  render(`
    <div class="row"><div class="grow"><div class="muted small">${date}</div><h1>今日の60分</h1></div>
      <div class="muted small" style="text-align:right">${esc(config.exam.id)}<br>${ov.answered}/${ov.total}問 解いた</div></div>
    <section class="card" aria-label="今日やること">
      ${plan.note ? `
      <a class="task" href="${noteHref(plan.note.path, 'today')}"><span class="ic">${ICON_BOOK}</span>
        <span class="grow"><span class="muted small">① 読む・40分 ─ ${esc(plan.reason)}</span><b>${esc(plan.note.title.split(' — ')[0])}</b></span></a>
      <div class="sep"></div>` : ''}
      <a class="task" href="#/drill"><span class="ic o">${ICON_CHECK}</span>
        <span class="grow"><span class="muted small">② 解く・20分</span><b>${plan.questions.length}問${plan.wrongCount ? `（前回まちがえた問題 ${Math.min(plan.wrongCount, plan.questions.length)}問を含む）` : ''}${plan.reviewCount ? `（弱点克服の問題 ${plan.reviewCount}問を含む）` : ''}</b></span></a>
      <a class="btn block" style="margin-top:10px" href="${plan.note ? noteHref(plan.note.path, 'today') : '#/drill'}">始める</a>
    </section>
    ${weakCard(plan.weak)}
    ${ready ? `<section class="card ok">正答率が ${pct(ov.rate)} になりました。<a href="${esc(config.exam.practiceAssessment)}" target="_blank" rel="noopener">公式の模擬試験（Practice Assessment）</a>を受けてみましょう。</section>` : ''}
    <section class="card">
      <b>苦手なところ（最新の回答から）</b>
      ${weak.length ? weak.map((s) => `
        <div class="row" style="margin-top:8px"><span class="grow">${esc(s.id)} ${esc(s.name)}</span><b class="${s.rate < 0.7 ? 'rate-w' : ''}">${pct(s.rate)}</b></div>
        <div class="bar ${s.rate < 0.7 ? 'w' : ''}"><i style="width:${Math.round(s.rate * 100)}%"></i></div>`).join('')
        : '<p class="muted small">まだ問題を解いていません。ドリルを解くと、ここに苦手な範囲が出ます。</p>'}
      <p class="muted small" style="margin:10px 0 0">全体の正答率 ${pct(ov.rate)}。${Math.round(config.exam.passTarget * 100)}% を超えたら公式の模擬試験へ。<a href="#/map">学習マップ</a></p>
    </section>`, 'today');
}

// 弱点の克服：まちがえた項目ごとの段階（2周目・3周目・卒業）
function weakCard(items) {
  if (!items.length) return '';
  const ask = needsClaude(items);
  return `<section class="card"><b>弱点の克服</b>
    ${items.slice(0, 5).map((i) => `<div class="row small" style="margin-top:8px">
      <span class="grow">${i.section ? `<span class="chip">${esc(i.section)}</span>` : ''}${esc(i.objective)}</span>
      <b class="${['make-round2', 'make-round3', 'rethink'].includes(i.stage) ? 'rate-w' : ''}">${esc(STAGE_LABEL[i.stage])}</b></div>`).join('')}
    ${items.length > 5 ? `<p class="muted small">ほか ${items.length - 5}項目</p>` : ''}
    ${ask.length ? `<p class="small" style="margin:10px 0 0">${ask.length}項目で、新しい問題か補強ノートが必要です。Claude Code に「<b>弱点を補強して</b>」と頼むと、2周目・3周目の問題と補強ノートを作ります。</p>` : ''}
  </section>`;
}

// ---------- ノート ----------
function viewNotes() {
  const stats = sectionStats(content, store.all, config);
  const reads = lastRead(store.all);
  const item = (n) => `<a class="item" href="${noteHref(n.path)}">${esc(n.title.split(' — ')[0])}
      <span class="muted small"> ${reads.has(n.path) ? '・読んだ' : ''}</span></a>`;
  const others = content.notes.filter((n) => !n.sections.length && n.kind !== 'reinforce');
  const rein = reinforceFor(() => true);
  render(`<h1>ノート</h1>
    ${rein.length ? `<section class="card list"><b>補強ノート（まちがえた所をもう一度）</b>${rein.map(item).join('')}</section>` : ''}
    ${stats.map((s) => s.notes.length ? `<section class="card list"><b>${esc(s.id)} ${esc(s.name)}</b>${s.notes.map(item).join('')}</section>` : '').join('')}
    ${others.length ? `<section class="card list"><b>実務（試験の範囲外）</b>${others.map(item).join('')}</section>` : ''}`, 'notes');
}

async function viewNote(path, from) {
  const note = content.notes.find((n) => n.path === path);
  if (!note) return render('<p>ノートが見つかりません。</p>', 'notes');
  const [{ marked }, { default: DOMPurify }] = await Promise.all([
    import(`${CDN}/marked@18.4.0/lib/marked.esm.js`),
    import(`${CDN}/dompurify@3.5.1/dist/purify.es.mjs`),
  ]);
  const html = DOMPurify.sanitize(marked.parse(note.body, { gfm: true }));
  const hasQ = content.questions.some((q) => q.note === path);
  const next = from === 'today' ? `#/drill?focus=${encodeURIComponent(path)}` : hasQ ? `#/drill/note/${encodeURIComponent(path)}` : '#/';
  render(`
    <div class="row small"><a href="${from === 'today' ? '#/' : '#/notes'}">← 戻る</a>
      <span class="grow"></span>${note.sections.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}
      <span class="muted">確認日 ${esc(note.last_verified || '—')}</span></div>
    ${reinforceFor((n) => n.base_note === path).map((n) => `<p class="card small">このノートには補強ノートがあります：<a href="${noteHref(n.path)}">${esc(short(n))}</a></p>`).join('')}
    <article class="note">${html}</article>
    <div class="sticky-foot row">
      <a class="btn sub" href="${esc(issueUrl(note))}" target="_blank" rel="noopener" aria-label="このノートでわからないところを書く">${ICON_Q.replace('<svg', '<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"')}わからない</a>
      <button class="btn grow" data-action="read" data-next="${esc(next)}">読んだ → ${from === 'today' || hasQ ? '問題へ' : '今日へ'}</button>
    </div>`, 'notes');

  const art = $view.querySelector('.note');
  // 見出しごとの「わからない」
  art.querySelectorAll('h2').forEach((h) => {
    const a = document.createElement('a');
    a.className = 'q';
    a.href = issueUrl(note, h.textContent.trim());
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('aria-label', `「${h.textContent.trim()}」でわからないところを書く`);
    a.innerHTML = `${ICON_Q}わからない`;
    h.appendChild(a);
  });
  // リンク：ほかのノートはアプリの中で開く。それ以外のリポジトリのファイルは GitHub で開く
  art.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (a.classList.contains('q')) return;
    if (/^https?:/.test(href)) { a.target = '_blank'; a.rel = 'noopener'; return; }
    if (href.startsWith('#')) return;
    const p = resolvePath(path, href.split('#')[0]);
    if (content.notes.some((n) => n.path === p)) a.href = noteHref(p);
    else { a.href = `https://github.com/${config.owner}/${config.repo}/blob/${encodeURIComponent(branch)}/${p}`; a.target = '_blank'; a.rel = 'noopener'; }
  });
  // 画像（イメージ図の SVG など）は API で取り出して表示する
  art.querySelectorAll('img[src]').forEach(async (img) => {
    const src = img.getAttribute('src');
    if (/^(https?:|blob:|data:)/.test(src)) return;
    const p = resolvePath(path, src);
    try {
      if (!blobUrls.has(p)) {
        const b = await gh.blob(p, branch);
        const type = p.endsWith('.svg') ? 'image/svg+xml' : b.type;
        blobUrls.set(p, URL.createObjectURL(new Blob([b], { type })));
      }
      img.src = blobUrls.get(p);
    } catch { img.alt = `（画像を読み込めません：${p}）`; }
  });
  // Mermaid の図
  const blocks = art.querySelectorAll('pre > code.language-mermaid');
  if (blocks.length) {
    const { default: mermaid } = await import(`${CDN}/mermaid@12.4.1/dist/mermaid.esm.min.mjs`);
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' });
    let i = 0;
    for (const code of blocks) {
      const box = document.createElement('div');
      box.className = 'mermaid';
      try {
        const { svg } = await mermaid.render(`mmd-${Date.now()}-${i++}`, code.textContent);
        box.innerHTML = svg;
        code.parentElement.replaceWith(box);
      } catch { /* 描けない図はコードのまま表示する */ }
    }
  }
}

// ---------- ドリル ----------
function startSession(key, list, title) {
  if (session && session.key === key) return;
  const latest = latestAnswers(store.all);
  const wrongBefore = new Set(list.filter((q) => latest.has(q.id) && !latest.get(q.id).correct).map((q) => q.id));
  session = { key, ids: list.map((q) => q.id), i: 0, picked: new Map(), title, wrongBefore };
}

function viewDrill(key, focus) {
  const recs = store.all;
  if (key === 'today') {
    const plan = todayPlan(content, recs, config, 10, focus);
    startSession('today', plan.questions, '今日の問題');
  } else if (key.startsWith('set/')) {
    const id = key.slice(4);
    const set = content.sets.find((s) => s.id === id);
    startSession(key, content.questions.filter((q) => q.set === id), set ? set.title : id);
  } else if (key.startsWith('note/')) {
    const p = key.slice(5);
    const note = content.notes.find((n) => n.path === p);
    startSession(key, content.questions.filter((q) => q.note === p), `ノート「${note ? note.title.split(' — ')[0] : p}」の問題`);
  } else if (key === 'wrong') {
    const latest = latestAnswers(recs);
    startSession(key, content.questions.filter((q) => latest.has(q.id) && !latest.get(q.id).correct), 'まちがえた問題');
  }
  if (!session || !session.ids.length) {
    return render(`<h1>ドリル</h1><p>この条件の問題はありません。</p><a class="btn" href="#/sets">問題セットから選ぶ</a>`, 'drill');
  }
  if (session.i >= session.ids.length) return viewDrillEnd();
  const q = content.questions.find((x) => x.id === session.ids[session.i]);
  const picked = session.picked.get(q.id);
  const sec = config.exam.sections.find((s) => s.id === q.section);
  const opts = q.options.map((o) => {
    let cls = '', mark = '';
    if (picked) {
      if (o.key === q.answer) { cls = 'right'; mark = '正解'; }
      else if (o.key === picked) { cls = 'wrong'; mark = 'あなたの回答'; }
    }
    return `<button class="opt ${cls}" data-action="answer" data-key="${o.key}" ${picked ? 'disabled' : ''}>
      <span class="k">${o.key}</span><span class="grow">${esc(o.text)}</span><span class="mark">${mark}</span></button>`;
  }).join('');
  const stem = q.stem.map((p) => (p.type === 'code' ? `<pre><code>${esc(p.lines.join('\n'))}</code></pre>` : `<p>${esc(p.text)}</p>`)).join('');
  const note = content.notes.find((n) => n.path === q.note);
  render(`
    <div class="row small"><a href="#/">← やめる</a><span class="grow muted">${esc(session.title)}</span><b>${session.i + 1} / ${session.ids.length}</b></div>
    <div class="progress" style="margin:8px 0"><i style="width:${(session.i / session.ids.length) * 100}%"></i></div>
    <section class="card">
      <div>${sec ? `<span class="chip">${esc(sec.id)} ${esc(sec.name)}</span>` : ''}${session.wrongBefore.has(q.id) ? '<span class="chip w">前回まちがい</span>' : ''}${q.round ? `<span class="chip">${q.round}周目</span>` : ''}<span class="muted small">${esc(q.setTitle)} 問${q.n}</span></div>
      <div class="stem">${stem}</div>
      ${opts}
    </section>
    ${picked ? `
    <section class="card">
      <b style="color:${picked === q.answer ? 'var(--accent)' : 'var(--warn)'}">${picked === q.answer ? '正解です' : `不正解：正解は ${q.answer}`}</b>
      <ul class="exp">${q.options.map((o) => `<li><b>${o.key}.</b> ${esc(q.explanations[o.key] || '')}</li>`).join('')}</ul>
      ${q.hint ? `<p class="small"><b>考え方：</b>${esc(q.hint)}</p>` : ''}
      ${note ? `<p class="small"><a href="${noteHref(note.path)}">根拠ノート「${esc(note.title.split(' — ')[0])}」を開く →</a></p>` : ''}
      ${reinforceFor((n) => n.path !== q.note && n.objectives.includes(q.objective)).map((n) => `<p class="small"><a href="${noteHref(n.path)}">補強ノート「${esc(short(n))}」を開く →</a></p>`).join('')}
    </section>
    <button class="btn block" data-action="next">${session.i + 1 < session.ids.length ? '次の問題' : '結果を見る'}</button>` : ''}`, 'drill');
}

function viewDrillEnd() {
  const qs = session.ids.map((id) => content.questions.find((q) => q.id === id));
  const done = qs.filter((q) => session.picked.has(q.id));
  const right = done.filter((q) => session.picked.get(q.id) === q.answer);
  const wrong = done.filter((q) => session.picked.get(q.id) !== q.answer);
  render(`<h1>おつかれさまでした</h1>
    <section class="card"><b style="font-size:22px">${right.length} / ${done.length} 問 正解</b>
      ${wrong.length ? `<p class="small">まちがえた問題は、次の「今日の問題」で先に出ます。</p><div class="list">${wrong.map((q) => {
        const n = content.notes.find((x) => x.path === q.note);
        return `<a class="item" href="${n ? noteHref(n.path) : '#/notes'}">${esc(q.setTitle)} 問${q.n} → ${esc(n ? n.title.split(' — ')[0] : q.noteTitle)}</a>`;
      }).join('')}</div>` : '<p class="small">全問正解です。</p>'}
    </section>
    <div class="row"><a class="btn" href="#/">今日へ戻る</a><a class="btn sub" href="#/map">学習マップ</a><button class="btn sub" data-action="restart">もう一度</button></div>`, 'drill');
}

function viewSets() {
  const latest = latestAnswers(store.all);
  render(`<h1>問題セット</h1>
    <section class="card list">
      <a class="item" href="#/drill">今日の問題（おすすめ）</a>
      <a class="item" href="#/drill/wrong">まちがえた問題だけ</a>
      ${content.sets.map((s) => {
        const qs = content.questions.filter((q) => q.set === s.id);
        const d = qs.filter((q) => latest.has(q.id));
        const c = d.filter((q) => latest.get(q.id).correct).length;
        return `<a class="item" href="#/drill/set/${encodeURIComponent(s.id)}">${esc(s.title)}<span class="muted small">　${s.count}問・解いた ${d.length}・正答率 ${pct(d.length ? c / d.length : null)}</span></a>`;
      }).join('')}
    </section>`, 'drill');
}

// ---------- 学習マップ ----------
function viewMap() {
  const recs = store.all;
  const stats = sectionStats(content, recs, config);
  const ov = overall(content, recs);
  const plan = todayPlan(content, recs, config);
  const others = content.notes.filter((n) => !n.sections.length && n.kind !== 'reinforce');
  const issues = `https://github.com/${config.owner}/${config.repo}/issues?q=${encodeURIComponent('is:open label:わからない')}`;
  render(`<h1>${esc(config.exam.id)} 学習マップ</h1>
    <p class="muted small">出題範囲ごとに、読むノートと解く問題を並べています。正答率は各問題の最新の回答から計算します。</p>
    <div class="grid2">
      <div class="main">
        <section class="card tablebox"><table>
          <thead><tr><th>出題範囲</th><th>配点</th><th>ノート</th><th>問題</th><th>正答率</th></tr></thead>
          <tbody>${stats.map((s) => `<tr class="${s.rate != null && s.rate < 0.7 ? 'weak' : ''}">
            <td><b>${esc(s.id)}</b> ${esc(s.name)}</td><td class="small">${esc(s.weight)}</td>
            <td class="small">${s.notes.map((n) => `<a href="${noteHref(n.path)}">${esc(n.title.split(' — ')[0])}</a>`).join('<br>') || '—'}</td>
            <td class="small">${s.answered}/${s.total}</td>
            <td class="${s.rate != null && s.rate < 0.7 ? 'rate-w' : ''}">${pct(s.rate)}</td></tr>`).join('')}</tbody>
        </table><p class="muted small">全体：${ov.answered}/${ov.total}問を解き、正答率 ${pct(ov.rate)}。出題範囲：${esc(config.exam.source)}</p></section>
        ${others.length ? `<section class="card list"><b>実務ノート（試験の範囲外）</b>${others.map((n) => `<a class="item" href="${noteHref(n.path)}">${esc(n.title.split(' — ')[0])}</a>`).join('')}</section>` : ''}
      </div>
      <div class="side">
        <section class="card"><b>次にやること</b>
          <ol class="small">
            ${plan.note ? `<li><a href="${noteHref(plan.note.path, 'today')}">${esc(plan.note.title.split(' — ')[0])}</a> を読む（${esc(plan.reason)}）</li>` : ''}
            <li><a href="#/drill">今日の問題</a>を解く（${plan.questions.length}問）</li>
            <li>全体が ${Math.round(config.exam.passTarget * 100)}% を超えたら、<a href="${esc(config.exam.practiceAssessment)}" target="_blank" rel="noopener">公式の模擬試験</a>を受ける</li>
          </ol></section>
        <section class="card"><b>わからないところ</b>
          <p class="small">ノートの「わからない」から GitHub の Issue に書きます。たまったら Claude Code に「わからない Issue を直して」と頼みます。</p>
          <a class="small" href="${esc(issues)}" target="_blank" rel="noopener">開いている Issue を見る →</a></section>
        <section class="card"><b>教材を増やすとき（Claude Code に言うこと）</b>
          <ul class="small">
            <li>「〇〇のノートを作って」：公式ページで調べてノートを作り、セルフレビューまで行う</li>
            <li>「2.4 の問題を10問作って」：ノートから問題を作る。このアプリに自動で出る</li>
            <li>「ノートが最新か見直して」：公式の更新を確かめる</li>
            <li>「弱点を補強して」：まちがえた項目について、2周目・3周目の問題と補強ノートを作る</li>
          </ul></section>
      </div>
    </div>`, 'map');
}

// ---------- 設定 ----------
function viewSettings(message) {
  const s = settings();
  render(`<h1>設定</h1>
    ${message ? `<div class="notice">${esc(message)}</div>` : ''}
    <section class="card">
      <b>GitHub とつなぐ</b>
      <p class="small">教材と回答の記録は、非公開のリポジトリにあります。読み書きのために、<b>このリポジトリだけ・Contents の読み書きだけ</b>に絞ったトークンを入れてください。トークンはこの端末のブラウザーにだけ保存します。</p>
      <details class="small"><summary>トークンの作り方</summary><ol>
        <li>GitHub の Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</li>
        <li>Expiration（有効期限）を決める（例：90日）</li>
        <li>Repository access で Only select repositories を選び、<b>${esc(config.owner)}/${esc(config.repo)}</b> だけを選ぶ</li>
        <li>Permissions の Repository permissions で <b>Contents</b> を Read and write にする（ほかは付けない）</li>
        <li>作ったトークンを下に貼り付ける。期限が切れたら作り直す</li>
      </ol></details>
      <form data-form="settings">
        <label for="token">トークン</label><input id="token" type="password" autocomplete="off" value="${esc(s.token || '')}" placeholder="github_pat_…">
        <label for="owner">リポジトリの持ち主</label><input id="owner" type="text" value="${esc(s.owner || config.owner)}">
        <label for="repo">リポジトリ</label><input id="repo" type="text" value="${esc(s.repo || config.repo)}">
        <label for="cbranch">教材のブランチ（空欄なら既定のブランチ）</label><input id="cbranch" type="text" value="${esc(s.contentBranch || '')}">
        <div class="row" style="margin-top:14px"><button class="btn" type="submit">保存してつなぐ</button></div>
      </form>
    </section>
    ${gh ? `<section class="card"><b>回答の記録</b>
      <p class="small">記録は <code>${esc(config.progressBranch)}</code> ブランチの <code>progress/records.json</code> に保存し、PC と iPhone で共有します。回答 ${store.all.answers.length}件・既読 ${store.all.reads.length}件。</p>
      <div class="row"><button class="btn sub" data-action="sync">今すぐ同期</button><button class="btn sub" data-action="export">記録を書き出す</button><button class="btn sub" data-action="reload">教材を読み込み直す</button></div></section>` : ''}
    <section class="card"><b>この端末から消す</b>
      <p class="small">共用の端末で使ったあとや、トークンを作り直すときに使います。送っていない記録がある場合は先に同期してください。</p>
      <button class="btn sub" data-action="forget">トークンと端末の記録を消す</button></section>`, 'settings');
}

// ---------- 画面の切り替え ----------
async function route() {
  const [hashPath, query] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query || '');
  const parts = (hashPath || '/').split('/').filter(Boolean);
  if (!gh) return viewSettings(parts[0] === 'settings' ? '' : 'はじめに GitHub とつないでください。');
  if (!content) return;
  try {
    switch (parts[0]) {
      case undefined: return viewToday();
      case 'notes': return viewNotes();
      case 'note': return viewNote(decodeURIComponent(parts.slice(1).join('/')), params.get('from'));
      case 'drill':
        if (parts[1] === 'set') return viewDrill(`set/${decodeURIComponent(parts.slice(2).join('/'))}`);
        if (parts[1] === 'note') return viewDrill(`note/${decodeURIComponent(parts.slice(2).join('/'))}`);
        if (parts[1] === 'wrong') return viewDrill('wrong');
        return viewDrill('today', params.get('focus'));
      case 'sets': return viewSets();
      case 'map': return viewMap();
      case 'settings': return viewSettings();
      default: return viewToday();
    }
  } catch (e) {
    console.error(e);
    render(`<div class="notice">表示できませんでした：${esc(e.message)}</div>`, '');
  }
}

document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'answer' && session) {
    const id = session.ids[session.i];
    if (session.picked.has(id)) return;
    const q = content.questions.find((x) => x.id === id);
    session.picked.set(id, el.dataset.key);
    store.addAnswer(id, el.dataset.key, el.dataset.key === q.answer);
    route();
  } else if (a === 'next' && session) {
    session.i += 1;
    route();
  } else if (a === 'restart') {
    session = null;
    route();
  } else if (a === 'read') {
    const path = decodeURIComponent(location.hash.split('?')[0].replace('#/note/', ''));
    store.addRead(path);
    session = null;
    location.hash = el.dataset.next;
  } else if (a === 'sync') {
    await store.sync();
    viewSettings(store.status === 'synced' ? '同期しました。' : '同期できませんでした。トークンと通信を確認してください。');
  } else if (a === 'export') {
    const url = URL.createObjectURL(new Blob([JSON.stringify(store.all, null, 1)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `records-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
  } else if (a === 'reload') {
    content = enrich(await loadContent(true), config);
    viewSettings('教材を読み込み直しました。');
  } else if (a === 'forget') {
    if (!confirm('この端末のトークンと記録を消します。よろしいですか。')) return;
    for (const k of Object.keys(localStorage)) if (k.startsWith('azc.')) localStorage.removeItem(k);
    location.hash = '#/settings';
    location.reload();
  }
});

document.addEventListener('submit', async (ev) => {
  if (ev.target.dataset.form !== 'settings') return;
  ev.preventDefault();
  const val = (id) => document.getElementById(id).value.trim();
  localStorage.setItem(KEY_SETTINGS, JSON.stringify({ token: val('token'), owner: val('owner'), repo: val('repo'), contentBranch: val('cbranch') }));
  localStorage.removeItem(KEY_CONTENT);
  location.hash = '#/';
  await boot();
});

window.addEventListener('hashchange', route);
// 同期のあと、記録を表示している画面だけ描き直す（読んでいるノートや解いている問題は動かさない）
const refreshDashboard = () => { if (/^#?\/?(map|sets)?$/.test(location.hash.replace(/^#\//, '').split('?')[0]) || location.hash === '' || location.hash === '#/') route(); };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && gh) store.sync().then(refreshDashboard); });

async function boot() {
  const base = await (await fetch('./config.json', { cache: 'no-store' })).json();
  const s = settings();
  config = { ...base, owner: s.owner || base.owner, repo: s.repo || base.repo };
  gh = null;
  content = null;
  session = null;
  showSync();
  if (!s.token) return route();
  render('<p class="muted">教材を読み込んでいます…</p>', '');
  try {
    const api = new GitHub({ token: s.token, owner: config.owner, repo: config.repo, apiBase: base.apiBase });
    const info = await api.repoInfo();
    gh = api;
    branch = s.contentBranch || base.contentBranch || info.default_branch;
    store.connect(gh, config.progressBranch);
    content = enrich(await loadContent(), config);
    route();
    store.sync().then(refreshDashboard);
  } catch (e) {
    console.error(e);
    gh = null;
    const why = e.status === 401 ? 'トークンが正しくないか、期限が切れています。'
      : e.status === 404 ? 'リポジトリが見つかりません。持ち主・リポジトリ名と、トークンの対象のリポジトリを確認してください。'
      : `GitHub につながりません（${e.message}）。`;
    viewSettings(why);
  }
}

boot();
