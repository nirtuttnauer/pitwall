<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <b>繁體中文</b> ·
  <a href="README.ja.md">日本語</a> ·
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
  <img src="assets/logo.svg" width="112" alt="Pitwall 標誌">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>為你自託管的 GitHub Actions 執行器打造的維修站指揮牆。</b>
</p>

<p align="center">
  即時檢視你自己的 Kubernetes 執行器上的每個作業：它在哪個工位、進行到哪一步、<br>
  何時完成，以及後面還有什麼在排隊。<br>
  為樹莓派打造，也適用於任何執行 Actions Runner Controller 的叢集。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="適用於 macOS 和 Linux 的桌面應用程式">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="或在瀏覽器中使用">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="許可證：Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">試用演示</a> ·
  <a href="#what-you-get">功能一覽</a> ·
  <a href="#set-up">設定</a> ·
  <a href="#run">執行</a> ·
  <a href="#troubleshooting">故障排除</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now 介面：三個作業在各自的工位中執行，顯示步驟進度和剩餘時間，旁邊是佇列">
</picture>

<a name="try-it-in-a-minute"></a>

## 一分鐘上手

無需叢集。下面的命令會用虛構資料開啟儀表盤：

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

然後開啟 http://localhost:4377。

<a name="what-you-get"></a>

## 功能一覽

### Now：正在執行什麼，何時結束

每個節點顯示它的**工位**，每個工位對應一個可同時執行的作業，數量根據節點的 CPU 和執行器 Pod
的資源請求計算。繁忙的工位會顯示作業、按各步驟通常耗時繪製的步驟條、根據該作業典型執行時長
估算的剩餘時間，以及它此刻佔用的 CPU 和記憶體。下方的 6 小時或 24 小時時間軸顯示每個工位執行過
什麼。

**佇列**（按 `Q`）按從舊到新的順序列出正在等待的內容，併為每次推送給出預計開始時間。當較新的
推送取代了較舊的推送時，一個按鈕即可取消過時的執行。

### Pull requests：每個變更一行

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests 介面：可搜尋的變更列表及其狀態，其中一項已展開顯示其執行">
</picture>

每次推送和拉取請求及其執行和作業，可搜尋，可按狀態篩選。在某一行上你可以：

- **重新執行**失敗或已取消的作業，或**取消**某次執行，無需開啟 GitHub。
- 從出錯的地方開始**閱讀日誌**。正在執行的作業會從執行器 Pod 即時推送日誌。可以在日誌中搜尋，
  並用 `N` 和 `P` 在錯誤之間跳轉。
- **關注**某個拉取請求：它會出現在選單列中，執行結束時你會收到一條通知。

### Insights：時間都花在哪兒了

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights 介面：已記錄的作業、通過率、典型等待和執行時間，以及耗費工位時間最多的失敗">
</picture>

九十天的歷史記錄，儲存在你自己的機器上：

- **優先修復**：耗費工位時間最多的失敗，在 Pitwall 能判斷時標註失敗原因：*flaky*（同一提交上
  曾經通過）、*broken*（上一個提交在同一步驟失敗）或 *runner starved*（執行期間主機過載或 k3s
  重啟）。
- **逐日**的通過率、等待時間和執行時間。
- 最慢的步驟、作業等待最多的時段，以及每個作業使用的 CPU 和記憶體。

### 還有這些

- **選單列**：一眼看到 `running · queued`，點選開啟面板。關閉視窗後 Pitwall 仍保留在選單列。
- 你關注的作業完成時傳送**通知**，並在Dock 圖示上顯示佇列長度。
- **淺色和深色**，跟隨系統或手動設定。
- **鍵盤優先**。在應用中按 `?` 檢視完整列表。

| 按鍵 | 作用 |
| --- | --- |
| `1` `2` `3` | Now、Pull requests、Insights |
| `Q` | 顯示或隱藏佇列 |
| `/` | 搜尋拉取請求，或搜尋已開啟的日誌 |
| `J` `K` | 下一行和上一行 |
| `Enter` | 展開或收起選中的行 |
| `L` | 開啟選中行第一個作業的日誌 |
| `⌘ ,` | 設定 |

<a name="set-up"></a>

## 設定

有叢集的話，只需三步：

1. 檢查下方的[前提條件](#before-you-start)（runner controller、SSH、kubeconfig、`gh`）。
2. [執行](#run)桌面應用程式或瀏覽器版本。
3. 在 **Settings** 中新增你的叢集：它的 SSH 主機和你的 `runs-on` 標籤。

還沒有執行器？[`runner-setup/`](runner-setup/) 中有用於 k3s 叢集的指令碼。

<a name="before-you-start"></a>

### 開始之前

在每個你想監控的叢集上：

1. **Actions Runner Controller**，並至少有一個 runner scale set
   （[GitHub 的指南](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)）。
   Pitwall 會讀取各 scale set 服務於哪些儲存庫，所以無需手動列出。
2. 從你的 Mac 到叢集控制平面主機的**免密碼 SSH**，使用金鑰（Pitwall 以 `BatchMode` 連線，
   因此無法回應提示）。用 `ssh -o BatchMode=yes my-pi kubectl get nodes` 檢查。
3. **該 SSH 使用者可讀的 kubeconfig。** Pitwall 依次使用 `$KUBECONFIG`、`~/.kube/config`，
   以及 k3s 的 `/etc/rancher/k3s/k3s.yaml`。k3s 會把該檔案設為僅 root 可讀，所以複製一份：

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall 只做讀取（`kubectl get`），所以只讀的 kubeconfig 就夠了。
4. *（可選）* **metrics-server**，用於檢視每個節點的即時 CPU 和記憶體。k3s 已自帶。

在你的 Mac 上：Node 22+，以及已登入（`gh auth login`）且有權存取這些儲存庫 Actions 的
[GitHub CLI](https://cli.github.com)。

### 目標

一個目標就是一個透過 SSH 連線的叢集。在 **Settings**（齒輪圖示，或 `⌘,`）中新增、編輯和停用
目標：

| 欄位          | 含義                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Name          | 儀表盤中顯示的名稱                                                      |
| SSH hosts     | `~/.ssh/config` 中的別名或主機名，按順序嘗試（比如先區域網，再 Tailscale）。請使用控制平面主機 |
| Runner label  | 你的工作流為這些執行器使用的 `runs-on` 標籤                             |
| Bays per node | 保持自動，或設為固定數量                                                |

同一叢集中的其他機器會自動顯示為更多節點。另一個叢集則是另一個目標。

桌面應用程式把目標儲存在 `~/Library/Application Support/dev.pitwall.desktop/config.json`；
瀏覽器版本儲存在 `server.js` 旁邊的 `config.json`（已被 git 忽略）。歷史記錄以
`history.jsonl` 儲存在同一位置。

<a name="run"></a>

## 執行

**桌面應用程式，從原始碼建置（macOS 或 Linux）。** 需要 Node 22+ 和 [Rust](https://rustup.rs)。

```bash
npm install
npm run dev      # 執行
npm run build    # 在 src-tauri/target/release/bundle/macos 中生成 Pitwall.app
```

**桌面應用程式，直接下載。** 建置發布在 [Releases](https://github.com/nirtuttnauer/pitwall/releases)，
應用會從那裡自動更新（由你點選安裝）。macOS 版本未經 Apple 公證，所以第一次開啟時，請右鍵點選
應用並選擇**開啟**，或執行 `xattr -dr com.apple.quarantine /Applications/Pitwall.app`。

**在瀏覽器中。** 先執行一次 `npm install`，然後：

```bash
npm start
```

然後開啟 http://localhost:4377，並在 Settings 中新增目標。

**兩者共用一份歷史。** 除非另行指定，瀏覽器版本和桌面應用程式各自儲存自己的歷史。要共用應用的
檔案，請用以下命令啟動伺服器：
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`。
同一資料夾同一時間只執行其中一個。

<a name="troubleshooting"></a>

## 故障排除

儀表盤會在每個目標名稱下方顯示它的錯誤。常見錯誤：

| 錯誤 | 解決方法 |
| ----- | --- |
| `Permission denied (publickey)` 或 `Host key verification failed` | 手動執行一次 `ssh my-pi` 以接受主機金鑰，並確認你的金鑰已載入（`ssh-add -l`）。 |
| `… can't read /etc/rancher/k3s/k3s.yaml` | 把 kubeconfig 複製到 `~/.kube/config`（見上面第 3 步）。 |
| 應用中出現 `No route to host`，而在終端中 `ssh` 正常 | macOS 阻止了應用程式存取區域網路。在「系統設定 › 隱私權與安全性 › 區域網路」中為 Pitwall 開啟權限。 |
| `No runner scale sets … is Actions Runner Controller installed?` | 安裝 ARC 和一個 scale set，或把目標指向正確的叢集。 |
| 目標正常但不顯示任何作業 | 執行器標籤必須與工作流中的 `runs-on` 一致，且 `gh` 需要有這些儲存庫的存取權限。 |
| 節點上沒有 CPU 或記憶體資料 | metrics-server 未執行；其他功能仍然正常。 |

## 參與開發 Pitwall

```bash
npm test          # lint、型別檢查、建置頁面，然後執行 JavaScript 和 Rust 測試
npm run lint      # 格式、匯入順序和 lint 規則（Biome），不做任何修改
npm run format    # 同上，並自動修復能修復的問題
```

CI 會在每次推送時執行 `npm test`。曾有一個提交重新格式化了所有檔案；為了讓 `git blame`
繼續指向真正寫下每一行的變更，請讓 git 跳過它：

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) 包含基本規則以及發布方法。

<details>
<summary><b>程式碼結構</b></summary>

<br>

- `src/` — 業務邏輯，純 JavaScript 並附帶測試：`poller.js`（兩個版本共用）、
  `model.js`（工位、預計完成時間、時間軸、指標）、`insights.js`、`history.js`（儲存的歷史）、
  `health.js`（主機隨時間變化的健康指標）、`reasons.js`（作業失敗原因）、`whatif.js`、
  `actions.js`、`log.js`、`livelog.js`、`config.js`（目標格式與校驗）、`format.js`
- `src/ui/` — 介面（Now、Pull requests、Insights 和 Settings 介面），使用 React
  和 TypeScript，配合 shadcn/ui 元件（`src/components/ui/`）和 Tailwind。`app.tsx`
  是外殼，每個介面部分有自己的檔案，`panel.tsx` 是選單列面板。
  `store.ts` 是狀態以及所有修改狀態的邏輯，其各部分位於 `store/`
  （`state`、`source`、`view`、`actions`、`chrome`、`notify`、`updates`）；`logic.ts` 是通往
  `src/*.js` 的型別化入口，`tauri.ts` 是通往 Rust 端的型別化橋接。Vite
  將其建置到 `dist/`
- `pi-snapshot.sh` — 透過 SSH 在目標上執行的指令碼；兩個版本共用
- `pi-livelog.sh` — 從執行器 Pod 讀取正在執行作業的日誌，用於即時日誌
- `src/demo.js` — `npm run demo` 背後的虛構資料（應用中可用 `PITWALL_DEMO=1`）
- `runner-setup/` — 執行器端的指令碼：在 k3s 上部署 Actions Runner Controller
- `.github/workflows/` — `ci.yml`（每次推送時執行測試和建置）和 `release.yml`
  （推送 `v*` 標籤以建置應用並建立發布草稿）
- `assets/logo.svg` — 標誌原始檔；應用圖示和 `src/icon.png` 都由它匯出
- `src-tauri/` — 桌面應用程式。Rust 只暴露範圍嚴格的命令，並在執行 `ssh` 前重新校驗每個
  主機和名稱；頁面直接呼叫 GitHub。`src/main.rs` 負責串接各部分，命令按檔案分組：
  `ssh.rs`（`pi_snapshot`、`live_log`）、`github.rs`（`gh_token`、`job_log`）、
  `config.rs`（`load_config`、`save_config`）、`records.rs`（`log_load`、`log_append`、`log_save`）、
  `tray.rs`（`update_tray`、`open_main`、選單列面板）和 `updates.rs`（`check_update`、`install_update`）
- `server.js` — 瀏覽器版本：執行同一個 poller，提供 `dist/`，並透過 `/api/config` 和
  `/api/action` 儲存目標和執行操作（僅接受來自本頁面的請求）

</details>

## 許可證

Apache License 2.0。參見 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
