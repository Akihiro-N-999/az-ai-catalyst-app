# AZ AI Catalyst 学習アプリ

iPhone と PC で使う、AI-901 の学習アプリ。ノートを読み、演習問題を解き、回答の記録を端末どうしで共有する。

- **教材はこのアプリに含めない**。ノートと問題は、非公開のリポジトリから GitHub の API で読み込む（正本はリポジトリの Markdown）
- **回答の記録**は、同じ非公開リポジトリの `progress` ブランチの `progress/records.json` に保存する（アプリが自動で作る）
- **わからないところ**は、ノートの「わからない」から GitHub の Issue に書く
- Azure は使わない。サーバーもいらない（静的なページだけ）

```mermaid
flowchart LR
    R["非公開リポジトリ<br/>ノート・問題・記録"] -- "GitHub API（トークン）" --> A["学習アプリ<br/>（公開用リポジトリの Pages）"]
    A --> P["iPhone・PC"]
    S["非公開リポジトリの app/"] -- "GitHub Actions で<br/>app/ だけをコピー" --> A
```

## ファイル
| パス | 内容 |
|---|---|
| `index.html`・`style.css` | 画面 |
| `js/main.js` | 画面の切り替えと表示 |
| `js/parse.js` | ノートと問題の Markdown を読む |
| `js/plan.js` | 正答率と「今日の60分」を決める |
| `js/weak.js` | 弱点の克服の段階（2周目・3周目・卒業）を決める。補強ノート（`kind: reinforce`）と弱点克服の問題（`review-NN`）を扱う |
| `js/store.js` | 回答の記録と同期 |
| `js/github.js` | GitHub の API |
| `config.json` | リポジトリ名、出題範囲と objective の対応、合格の目安 |

外部のライブラリ（marked、DOMPurify、Mermaid）は、版を固定して jsDelivr から読み込む。

## はじめに一度だけやること（公開の準備）

1. **公開用のリポジトリを作る**：GitHub で新しいリポジトリ `az-ai-catalyst-app` を **Public** で作る（中身は空でよい）。
2. **送るための鍵を作る**：手元の PC（WSL）で次を実行する。
   ```bash
   ssh-keygen -t ed25519 -C "az-ai-catalyst-app deploy" -f app_deploy_key -N ""
   ```
3. **公開鍵を公開用のリポジトリに登録する**：`az-ai-catalyst-app` の Settings → Deploy keys → Add deploy key。`app_deploy_key.pub` の中身を貼り、**Allow write access** にチェックする。
4. **秘密鍵を非公開リポジトリに登録する**：`az-ai-catalyst` の Settings → Secrets and variables → Actions。
   - Secrets に `APP_DEPLOY_KEY` を作り、`app_deploy_key`（拡張子なし）の中身を貼る
   - （任意）送り先の名前を `az-ai-catalyst-app` 以外にした場合だけ、Variables に `APP_REPO` を作り、値を `<持ち主>/<リポジトリ名>` にする
   - 登録が終わったら、手元の鍵のファイルは2つとも削除する
5. **送る**：`az-ai-catalyst` の Actions →「アプリを公開用のリポジトリに送る」→ Run workflow。以後は `app/` を変更して push するたびに自動で送られる。
6. **Pages を有効にする**：`az-ai-catalyst-app` の Settings → Pages で、ブランチ `main`、フォルダー `/ (root)` から公開する。
7. **開く**：`https://<持ち主>.github.io/az-ai-catalyst-app/` を iPhone の Safari で開き、共有ボタン →「ホーム画面に追加」。

## 端末ごとにやること（トークン）

アプリの「設定」に、**このリポジトリだけ・Contents の読み書きだけ**に絞ったトークンを入れる。作り方は設定の画面にも書いてある。

1. GitHub の Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
2. 有効期限を決める（例：90日）
3. Repository access で Only select repositories を選び、`az-ai-catalyst` だけを選ぶ
4. Repository permissions の **Contents** を Read and write にする（ほかは付けない）

### トークンの扱いで気をつけること
- トークンは、その端末のブラウザーの保存領域（localStorage）にだけ置く。サーバーには送らない（通信先は api.github.com だけ）
- 同じ持ち主のほかの GitHub Pages のサイト（`<持ち主>.github.io` の下）とは保存領域を共有する。ほかのサイトに他人の作ったスクリプトを載せない
- 端末をなくしたら、GitHub でそのトークンを削除する（Settings → Developer settings → Fine-grained tokens）
- 共用の端末では、使い終わったら設定の「トークンと端末の記録を消す」を押す

## 開発するとき
- 形式の確認：`node tools/test_app.mjs`（リポジトリのノートと問題を、アプリと同じ規則で読めるか）
- 画面の確認：仮の GitHub API を立てて、ブラウザーで動かす（実際の GitHub は使わない）
- 問題を追加したら、`config.json` の objectives に、その objective が載っているか確かめる（載っていないと「範囲外」になる）
