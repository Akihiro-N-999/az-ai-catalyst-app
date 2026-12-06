// 回答の記録。端末の中（localStorage）に置き、GitHub の記録用ブランチと同期して PC と iPhone で共有する。

const KEY_CACHE = 'azc.records';
const KEY_PENDING = 'azc.pending';
export const RECORD_PATH = 'progress/records.json';

const empty = () => ({ version: 1, answers: [], reads: [] });
const keyOf = (kind, e) => `${kind}|${kind === 'answers' ? e.id : e.note}|${e.at}`;

export function mergeRecords(a, b) {
  const out = empty();
  for (const kind of ['answers', 'reads']) {
    const seen = new Map();
    for (const e of [...(a?.[kind] || []), ...(b?.[kind] || [])]) seen.set(keyOf(kind, e), e);
    out[kind] = [...seen.values()].sort((x, y) => x.at.localeCompare(y.at));
  }
  return out;
}

export class Store {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.gh = null;
    this.branch = 'progress';
    this.status = 'local'; // local | synced | syncing | error
    this.listeners = new Set();
  }

  get cache() { return JSON.parse(this.storage.getItem(KEY_CACHE) || 'null') || empty(); }
  set cache(v) { this.storage.setItem(KEY_CACHE, JSON.stringify(v)); }
  get pending() { return JSON.parse(this.storage.getItem(KEY_PENDING) || 'null') || empty(); }
  set pending(v) { this.storage.setItem(KEY_PENDING, JSON.stringify(v)); }

  // 画面で使う記録（同期済み＋まだ送っていないもの）
  get all() { return mergeRecords(this.cache, this.pending); }

  onChange(fn) { this.listeners.add(fn); }
  emit() { for (const fn of this.listeners) fn(this); }

  connect(gh, branch) { this.gh = gh; this.branch = branch; }

  addAnswer(id, choice, correct) {
    const p = this.pending;
    p.answers.push({ id, choice, correct, at: new Date().toISOString() });
    this.pending = p;
    this.emit();
    return this.sync();
  }

  addRead(note) {
    const p = this.pending;
    p.reads.push({ note, at: new Date().toISOString() });
    this.pending = p;
    this.emit();
    return this.sync();
  }

  async sync() {
    if (!this.gh) return;
    if (this._syncing) { this._again = true; return this._syncing; }
    this.status = 'syncing';
    this.emit();
    this._syncing = (async () => {
      try {
        if (!(await this.gh.branchExists(this.branch))) await this.gh.createEmptyBranch(this.branch);
        for (let i = 0; i < 4; i++) {
          const remote = await this.gh.readJson(RECORD_PATH, this.branch);
          const sent = this.pending;
          const merged = mergeRecords(remote?.data, sent);
          const changed = sent.answers.length || sent.reads.length || !remote;
          try {
            if (changed) await this.gh.writeJson(RECORD_PATH, this.branch, merged, remote?.sha, '回答の記録を追加');
            this.cache = merged;
            // 送っている間に増えた分だけを残す
            const now = this.pending;
            const sentKeys = new Set([...sent.answers.map((e) => keyOf('answers', e)), ...sent.reads.map((e) => keyOf('reads', e))]);
            this.pending = {
              version: 1,
              answers: now.answers.filter((e) => !sentKeys.has(keyOf('answers', e))),
              reads: now.reads.filter((e) => !sentKeys.has(keyOf('reads', e))),
            };
            this.status = 'synced';
            break;
          } catch (e) {
            if (e.status !== 409 && e.status !== 422) throw e; // 別の端末が先に書いた：読み直してやり直す
          }
        }
      } catch (e) {
        console.warn(e);
        this.status = 'error';
      } finally {
        this._syncing = null;
        this.emit();
        if (this._again) { this._again = false; this.sync(); }
      }
    })();
    return this._syncing;
  }
}

// 問題ごとの最新の回答
export function latestAnswers(records) {
  const m = new Map();
  for (const a of records.answers) m.set(a.id, a);
  return m;
}

export function lastRead(records) {
  const m = new Map();
  for (const r of records.reads) m.set(r.note, r.at);
  return m;
}
