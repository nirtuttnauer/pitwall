<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <b>日本語</b> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.it.md">Italiano</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.uk.md">Українська</a> ·
  <a href="README.pl.md">Polski</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Pitwall のロゴ">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>セルフホストの GitHub Actions ランナーのためのピットウォール。</b>
</p>

<p align="center">
  自分の Kubernetes ランナー上のすべてのジョブを実行中に確認できます。どのベイにいるか、どのステップか、<br>
  いつ終わるか、そしてその後ろで何が待っているか。<br>
  Raspberry Pi 向けに作られ、Actions Runner Controller を動かすどのクラスターでも使えます。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="macOS と Linux 向けデスクトップアプリ">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="またはブラウザで">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="ライセンス: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">デモを試す</a> ·
  <a href="#what-you-get">できること</a> ·
  <a href="#set-up">セットアップ</a> ·
  <a href="#run">起動</a> ·
  <a href="#troubleshooting">トラブルシューティング</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now 画面: 3 つのジョブがそれぞれのベイで実行中で、ステップの進捗と残り時間、その横にキュー">
</picture>

<a name="try-it-in-a-minute"></a>

## 1 分で試す

クラスターは不要です。架空のデータでダッシュボードを開きます。

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

その後 http://localhost:4377 を開きます。

<a name="what-you-get"></a>

## できること

### Now: 何が実行中で、いつ終わるか

各ノードには**ベイ**が表示されます。ベイは同時に実行できるジョブ 1 つ分で、ノードの CPU と
ランナー Pod のリクエストから数が決まります。使用中のベイには、ジョブ名、各ステップを通常の
所要時間で描いたバー、そのジョブの典型的な実行時間から算出した残り時間、そして現在使用中の
CPU とメモリが表示されます。その下には、各ベイで何が実行されたかを示す 6 時間または 24 時間の
タイムラインがあります。

**キュー**（`Q` キー）には待機中のものが古い順に並び、push ごとに開始予定時刻が表示されます。
新しい push が古いものを置き換えた場合は、ボタン 1 つで古い実行をキャンセルできます。

### Pull requests: 変更ごとに 1 行

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests 画面: 状態つきの検索可能な変更一覧。1 件を開いて実行を表示している">
</picture>

すべての push とプルリクエストを、その実行とジョブとともに表示します。検索でき、状態で絞り込め
ます。各行から次の操作ができます。

- 失敗またはキャンセルされたジョブを**再実行**したり、実行を**キャンセル**したりできます。GitHub を開く必要はありません。
- 失敗した箇所から**ログを読む**。実行中のジョブはランナー Pod からライブでログを流します。
  ログ内を検索し、`N` と `P` でエラー間を移動できます。
- プルリクエストを**フォロー**する: メニューバーに移動し、実行が終わると通知が 1 回届きます。

### Insights: 時間がどこに使われているか

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights 画面: 記録されたジョブ数、成功率、典型的な待ち時間と実行時間、そして最もベイ時間を消費した失敗">
</picture>

90 日分の履歴を、あなたのマシンに保存します。

- **まず直すもの**: 最もベイ時間を消費した失敗。Pitwall が判断できる場合は失敗理由のタグが
  付きます: *flaky*（同じコミットで成功したことがある）、*broken*（1 つ前のコミットでも同じ
  ステップで失敗）、*runner starved*（実行中にホストが過負荷だった、または k3s が再起動した）。
- 成功率、待ち時間、実行時間を**日ごと**に。
- 最も遅いステップ、ジョブが待たされる時間帯、各ジョブが使う CPU とメモリ。

### その他の機能

- **メニューバー**: `running · queued` がひと目でわかり、クリックでパネルが開きます。ウィンドウを
  閉じても Pitwall はそこに残ります。
- フォロー中のジョブが終わると**通知**し、Dock のバッジにキューの長さを表示します。
- **ライトとダーク**。システムに合わせるか、手動で設定します。
- **キーボード中心**。アプリで `?` を押すと一覧が表示されます。

| キー | 動作 |
| --- | --- |
| `1` `2` `3` | Now、Pull requests、Insights |
| `Q` | キューの表示・非表示 |
| `/` | プルリクエストを検索、または開いているログを検索 |
| `J` `K` | 次の行・前の行 |
| `Enter` | 選択した行を開く・閉じる |
| `L` | 選択した行の最初のジョブのログを開く |
| `⌘ ,` | 設定 |

<a name="set-up"></a>

## セットアップ

クラスターがあれば 3 ステップです。

1. 下の[前提条件](#before-you-start)を確認します（runner controller、SSH、kubeconfig、`gh`）。
2. デスクトップアプリかブラウザ版を[起動](#run)します。
3. **Settings** でクラスターを追加します: SSH ホストと `runs-on` ラベルです。

まだランナーがない場合は、[`runner-setup/`](runner-setup/) に k3s クラスター用のスクリプトがあります。

<a name="before-you-start"></a>

### 始める前に

監視したい各クラスターで:

1. **Actions Runner Controller** と、少なくとも 1 つの runner scale set
   （[GitHub のガイド](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)）。
   Pitwall は scale set がどのリポジトリを担当しているかを読み取るので、手作業で列挙する必要はありません。
2. Mac からクラスターのコントロールプレーンホストへの、**パスワード入力なしの SSH**（鍵を使用）。
   Pitwall は `BatchMode` で接続するため、プロンプトに応答できません。
   `ssh -o BatchMode=yes my-pi kubectl get nodes` で確認してください。
3. **その SSH ユーザーが読める kubeconfig。** Pitwall は `$KUBECONFIG`、なければ `~/.kube/config`、
   さらになければ k3s の `/etc/rancher/k3s/k3s.yaml` を使います。k3s はこのファイルを root のみ読み取り可能にするので、コピーしてください。

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall は読み取り（`kubectl get`）しか行わないので、読み取り専用の kubeconfig で十分です。
4. *（任意）* ノードごとの CPU とメモリをリアルタイムで見るための **metrics-server**。k3s には同梱されています。

Mac 側: Node 22+ と、ログイン済み（`gh auth login`）でリポジトリの Actions にアクセスできる
[GitHub CLI](https://cli.github.com)。

### ターゲット

ターゲットとは、SSH で接続する 1 つのクラスターです。**Settings**（歯車アイコン、または `⌘,`）で
ターゲットを追加、編集、無効化できます。

| 項目          | 意味                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Name          | ダッシュボードでの表示名                                                |
| SSH hosts     | `~/.ssh/config` のエイリアスまたはホスト名。順番に試行されます（例: まず LAN、次に Tailscale）。コントロールプレーンホストを指定します |
| Runner label  | ワークフローがこれらのランナーに使う `runs-on` ラベル                   |
| Bays per node | 自動のままにするか、固定数を指定                                        |

同じクラスター内の他のマシンは、自動的に追加のノードとして表示されます。別のクラスターは別の
ターゲットになります。

デスクトップアプリはターゲットを `~/Library/Application Support/dev.pitwall.desktop/config.json` に、
ブラウザ版は `server.js` の隣の `config.json`（git では無視）に保存します。履歴はその横に
`history.jsonl` として保存されます。

<a name="run"></a>

## 起動

**デスクトップアプリ（ソースから、macOS または Linux）。** Node 22+ と [Rust](https://rustup.rs) が必要です。

```bash
npm install
npm run dev      # 起動する
npm run build    # src-tauri/target/release/bundle/macos に Pitwall.app を作成
```

**デスクトップアプリ（ダウンロード）。** ビルドは
[Releases](https://github.com/nirtuttnauer/pitwall/releases) で公開されており、アプリはそこから
自動でアップデートします（インストールはクリックで行います）。macOS 版は Apple の公証を受けて
いないため、初回はアプリを右クリックして**開く**を選ぶか、
`xattr -dr com.apple.quarantine /Applications/Pitwall.app` を実行してください。

**ブラウザで。** 一度 `npm install` してから:

```bash
npm start
```

その後 http://localhost:4377 を開き、Settings でターゲットを追加します。

**両方で 1 つの履歴を使う。** 特に指定しない限り、ブラウザ版とデスクトップアプリはそれぞれ別の
履歴を持ちます。アプリのファイルを共有するには、次のようにサーバーを起動します。
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`
同じフォルダーに対しては、どちらか一方だけを同時に実行してください。

<a name="troubleshooting"></a>

## トラブルシューティング

ダッシュボードには、各ターゲットのエラーがその名前の下に表示されます。よくあるもの:

| エラー | 対処 |
| ----- | --- |
| `Permission denied (publickey)` または `Host key verification failed` | 手動で一度 `ssh my-pi` を実行してホスト鍵を受け入れ、鍵が読み込まれているか確認します（`ssh-add -l`）。 |
| `… can't read /etc/rancher/k3s/k3s.yaml` | kubeconfig を `~/.kube/config` にコピーします（上の手順 3）。 |
| アプリでは `No route to host` になるが、ターミナルでは `ssh` が動く | macOS がアプリのローカルネットワークへのアクセスをブロックしています。システム設定 › プライバシーとセキュリティ › ローカルネットワーク で Pitwall をオンにします。 |
| `No runner scale sets … is Actions Runner Controller installed?` | ARC と scale set をインストールするか、ターゲットを正しいクラスターに向けます。 |
| ターゲットは動くがジョブが表示されない | ランナーラベルがワークフローの `runs-on` と一致している必要があり、`gh` がそれらのリポジトリにアクセスできる必要があります。 |
| ノードに CPU やメモリが表示されない | metrics-server が動いていません。それ以外はすべて動作します。 |

## Pitwall の開発

```bash
npm test          # lint、型チェック、ページのビルド、その後 JavaScript と Rust のテスト
npm run lint      # フォーマット、import 順、lint ルール（Biome）を、何も変更せずにチェック
npm run format    # 同じチェックを行い、直せるものは直す
```

CI は push のたびに `npm test` を実行します。すべてのファイルを再フォーマットしたコミットが
1 つあります。`git blame` が各行を書いた変更を指し続けるように、git にそのコミットを
スキップさせてください。

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) に基本ルールとリリース方法があります。

<details>
<summary><b>ファイル構成</b></summary>

<br>

- `src/` — ロジック。テスト付きのプレーンな JavaScript: `poller.js`（両バージョンで共有）、
  `model.js`（ベイ、終了予測、タイムライン、メトリクス）、`insights.js`、`history.js`（保存された履歴）、
  `health.js`（ホストの状態の推移）、`reasons.js`（ジョブが失敗した理由）、`whatif.js`、
  `actions.js`、`log.js`、`livelog.js`、`config.js`（ターゲットの形式と検証）、`format.js`
- `src/ui/` — インターフェース（Now、Pull requests、Insights、Settings の各画面）。React
  と TypeScript、shadcn/ui コンポーネント（`src/components/ui/`）と Tailwind を使用。`app.tsx`
  が外枠で、画面の各部分はそれぞれ独自のファイルを持ち、`panel.tsx` はメニューバーのパネルです。
  `store.ts` は状態とそれを変更するすべての処理で、その各部分は `store/` にあります
  （`state`、`source`、`view`、`actions`、`chrome`、`notify`、`updates`）。`logic.ts` は
  `src/*.js` への型付きの入口で、`tauri.ts` は Rust 側への型付きのブリッジです。Vite
  がこれを `dist/` にビルドします
- `pi-snapshot.sh` — SSH 経由でターゲット上で実行されるもの。両バージョンで使用
- `pi-livelog.sh` — 実行中のジョブのログをランナー Pod から読み取る。ライブログ用
- `src/demo.js` — `npm run demo` の裏にある架空のデータ（アプリでは `PITWALL_DEMO=1`）
- `runner-setup/` — ランナー側のスクリプト: k3s 上の Actions Runner Controller
- `.github/workflows/` — `ci.yml`（push ごとのテストとビルド）と `release.yml`
  （`v*` タグを push するとアプリをビルドし、リリースの下書きを作成）
- `assets/logo.svg` — ロゴの元データ。アプリアイコンと `src/icon.png` はここから書き出されます
- `src-tauri/` — デスクトップアプリ。Rust は限定されたコマンドだけを公開し、`ssh` を実行する前に
  すべてのホストと名前を再確認します。ページは GitHub を直接呼び出します。`src/main.rs` が
  配線で、コマンドはファイルごとにまとめられています: `ssh.rs`（`pi_snapshot`、`live_log`）、
  `github.rs`（`gh_token`、`job_log`）、`config.rs`（`load_config`、`save_config`）、
  `records.rs`（`log_load`、`log_append`、`log_save`）、`tray.rs`（`update_tray`、
  `open_main`、メニューバーのパネル）、`updates.rs`（`check_update`、`install_update`）
- `server.js` — ブラウザ版: 同じ poller を実行し、`dist/` を配信し、`/api/config` と
  `/api/action` を通じてターゲットの保存とアクションの実行を行います（このページからのみ受け付けます）

</details>

## ライセンス

Apache License 2.0。[LICENSE](LICENSE) と [NOTICE](NOTICE) を参照してください。
