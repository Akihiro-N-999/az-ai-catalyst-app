// GitHub の REST API を、ブラウザーから直接呼ぶ（api.github.com は CORS に対応）。
// トークンは、このリポジトリだけ・Contents の読み書きだけに絞った fine-grained personal access token を使う。

export class GitHub {
  constructor({ token, owner, repo, apiBase = 'https://api.github.com' }) {
    this.token = token;
    this.owner = owner;
    this.repo = repo;
    this.api = apiBase.replace(/\/$/, '');
  }

  async req(path, { method = 'GET', body, accept = 'application/vnd.github+json', raw = false } = {}) {
    const res = await fetch(`${this.api}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      const err = new Error(`GitHub ${method} ${path}: ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (raw) return res;
    return res.status === 204 ? null : res.json();
  }

  async repoInfo() {
    return this.req('');
  }

  // ブランチのファイルの一覧（パスの配列）
  async listFiles(branch) {
    const t = await this.req(`/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    return t.tree.filter((x) => x.type === 'blob').map((x) => x.path);
  }

  async text(path, ref) {
    const res = await this.req(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`, {
      accept: 'application/vnd.github.raw+json', raw: true,
    });
    return res.text();
  }

  async blob(path, ref) {
    const res = await this.req(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`, {
      accept: 'application/vnd.github.raw+json', raw: true,
    });
    return res.blob();
  }

  // JSON のファイルを読む。なければ null。sha は更新に使う
  async readJson(path, ref) {
    try {
      const f = await this.req(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
      return { sha: f.sha, data: JSON.parse(b64decode(f.content)) };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  async writeJson(path, branch, data, sha, message) {
    return this.req(`/contents/${encPath(path)}`, {
      method: 'PUT',
      body: { message, branch, content: b64encode(JSON.stringify(data, null, 1) + '\n'), ...(sha ? { sha } : {}) },
    });
  }

  async branchExists(branch) {
    try {
      await this.req(`/git/ref/heads/${encodeURIComponent(branch)}`);
      return true;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }

  // 記録用のブランチを、教材の入っていない空のブランチ（親のないコミット）として作る
  async createEmptyBranch(branch) {
    const tree = await this.req('/git/trees', {
      method: 'POST',
      body: { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: '# 学習アプリの回答の記録\n\nアプリが自動で書き込む。手で編集しない。\n' }] },
    });
    const commit = await this.req('/git/commits', {
      method: 'POST', body: { message: '記録用のブランチを作成', tree: tree.sha, parents: [] },
    });
    await this.req('/git/refs', { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
  }
}

function encPath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
