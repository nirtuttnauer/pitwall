<p align="center">
  <a href="README.md">English</a> ·
  <b>简体中文</b> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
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
  <img src="assets/logo.svg" width="112" alt="Pitwall 标志">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>为你自托管的 GitHub Actions 运行器打造的维修站指挥墙。</b>
</p>

<p align="center">
  实时查看你自己的 Kubernetes 运行器上的每个作业：它在哪个工位、进行到哪一步、<br>
  何时完成，以及后面还有什么在排队。<br>
  为树莓派打造，也适用于任何运行 Actions Runner Controller 的集群。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="适用于 macOS 和 Linux 的桌面应用">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="或在浏览器中使用">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="许可证：Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">试用演示</a> ·
  <a href="#what-you-get">功能一览</a> ·
  <a href="#set-up">设置</a> ·
  <a href="#run">运行</a> ·
  <a href="#troubleshooting">故障排除</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now 界面：三个作业在各自的工位中运行，显示步骤进度和剩余时间，旁边是队列">
</picture>

<a name="try-it-in-a-minute"></a>

## 一分钟上手

无需集群。下面的命令会用虚构数据打开仪表盘：

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

然后打开 http://localhost:4377。

<a name="what-you-get"></a>

## 功能一览

### Now：正在运行什么，何时结束

每个节点显示它的**工位**，每个工位对应一个可同时运行的作业，数量根据节点的 CPU 和运行器 Pod
的资源请求计算。繁忙的工位会显示作业、按各步骤通常耗时绘制的步骤条、根据该作业典型运行时长
估算的剩余时间，以及它此刻占用的 CPU 和内存。下方的 6 小时或 24 小时时间线显示每个工位运行过
什么。

**队列**（按 `Q`）按从旧到新的顺序列出正在等待的内容，并为每次推送给出预计开始时间。当较新的
推送取代了较旧的推送时，一个按钮即可取消过时的运行。

### Pull requests：每个变更一行

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests 界面：可搜索的变更列表及其状态，其中一项已展开显示其运行">
</picture>

每次推送和拉取请求及其运行和作业，可搜索，可按状态筛选。在某一行上你可以：

- **重新运行**失败或已取消的作业，或**取消**某次运行，无需打开 GitHub。
- 从出错的地方开始**阅读日志**。正在运行的作业会从运行器 Pod 实时推送日志。可以在日志中搜索，
  并用 `N` 和 `P` 在错误之间跳转。
- **关注**某个拉取请求：它会出现在菜单栏中，运行结束时你会收到一条通知。

### Insights：时间都花在哪儿了

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights 界面：已记录的作业、通过率、典型等待和运行时间，以及耗费工位时间最多的失败">
</picture>

九十天的历史记录，保存在你自己的机器上：

- **优先修复**：耗费工位时间最多的失败，在 Pitwall 能判断时标注失败原因：*flaky*（同一提交上
  曾经通过）、*broken*（上一个提交在同一步骤失败）或 *runner starved*（运行期间主机过载或 k3s
  重启）。
- **逐日**的通过率、等待时间和运行时间。
- 最慢的步骤、作业等待最多的时段，以及每个作业使用的 CPU 和内存。

### 还有这些

- **菜单栏**：一眼看到 `running · queued`，点击打开面板。关闭窗口后 Pitwall 仍保留在菜单栏。
- 你关注的作业完成时发送**通知**，并在程序坞图标上显示队列长度。
- **浅色和深色**，跟随系统或手动设置。
- **键盘优先**。在应用中按 `?` 查看完整列表。

| 按键 | 作用 |
| --- | --- |
| `1` `2` `3` | Now、Pull requests、Insights |
| `Q` | 显示或隐藏队列 |
| `/` | 搜索拉取请求，或搜索已打开的日志 |
| `J` `K` | 下一行和上一行 |
| `Enter` | 展开或收起选中的行 |
| `L` | 打开选中行第一个作业的日志 |
| `⌘ ,` | 设置 |

<a name="set-up"></a>

## 设置

有集群的话，只需三步：

1. 检查下方的[前提条件](#before-you-start)（runner controller、SSH、kubeconfig、`gh`）。
2. [运行](#run)桌面应用或浏览器版本。
3. 在 **Settings** 中添加你的集群：它的 SSH 主机和你的 `runs-on` 标签。

还没有运行器？[`runner-setup/`](runner-setup/) 中有用于 k3s 集群的脚本。

<a name="before-you-start"></a>

### 开始之前

在每个你想监控的集群上：

1. **Actions Runner Controller**，并至少有一个 runner scale set
   （[GitHub 的指南](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)）。
   Pitwall 会读取各 scale set 服务于哪些仓库，所以无需手动列出。
2. 从你的 Mac 到集群控制平面主机的**免密码 SSH**，使用密钥（Pitwall 以 `BatchMode` 连接，
   因此无法回应提示）。用 `ssh -o BatchMode=yes my-pi kubectl get nodes` 检查。
3. **该 SSH 用户可读的 kubeconfig。** Pitwall 依次使用 `$KUBECONFIG`、`~/.kube/config`，
   以及 k3s 的 `/etc/rancher/k3s/k3s.yaml`。k3s 会把该文件设为仅 root 可读，所以复制一份：

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall 只做读取（`kubectl get`），所以只读的 kubeconfig 就够了。
4. *（可选）* **metrics-server**，用于查看每个节点的实时 CPU 和内存。k3s 已自带。

在你的 Mac 上：Node 22+，以及已登录（`gh auth login`）且有权访问这些仓库 Actions 的
[GitHub CLI](https://cli.github.com)。

### 目标

一个目标就是一个通过 SSH 访问的集群。在 **Settings**（齿轮图标，或 `⌘,`）中添加、编辑和停用
目标：

| 字段          | 含义                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Name          | 仪表盘中显示的名称                                                      |
| SSH hosts     | `~/.ssh/config` 中的别名或主机名，按顺序尝试（比如先局域网，再 Tailscale）。请使用控制平面主机 |
| Runner label  | 你的工作流为这些运行器使用的 `runs-on` 标签                             |
| Bays per node | 保持自动，或设为固定数量                                                |

同一集群中的其他机器会自动显示为更多节点。另一个集群则是另一个目标。

桌面应用把目标保存在 `~/Library/Application Support/dev.pitwall.desktop/config.json`；
浏览器版本保存在 `server.js` 旁边的 `config.json`（已被 git 忽略）。历史记录以
`history.jsonl` 保存在同一位置。

<a name="run"></a>

## 运行

**桌面应用，从源码构建（macOS 或 Linux）。** 需要 Node 22+ 和 [Rust](https://rustup.rs)。

```bash
npm install
npm run dev      # 运行
npm run build    # 在 src-tauri/target/release/bundle/macos 中生成 Pitwall.app
```

**桌面应用，直接下载。** 构建发布在 [Releases](https://github.com/nirtuttnauer/pitwall/releases)，
应用会从那里自动更新（由你点击安装）。macOS 版本未经 Apple 公证，所以第一次打开时，请右键点击
应用并选择**打开**，或运行 `xattr -dr com.apple.quarantine /Applications/Pitwall.app`。

**在浏览器中。** 先运行一次 `npm install`，然后：

```bash
npm start
```

然后打开 http://localhost:4377，并在 Settings 中添加目标。

**两者共用一份历史。** 除非另行指定，浏览器版本和桌面应用各自保存自己的历史。要共用应用的
文件，请用以下命令启动服务器：
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`。
同一文件夹同一时间只运行其中一个。

<a name="troubleshooting"></a>

## 故障排除

仪表盘会在每个目标名称下方显示它的错误。常见错误：

| 错误 | 解决方法 |
| ----- | --- |
| `Permission denied (publickey)` 或 `Host key verification failed` | 手动运行一次 `ssh my-pi` 以接受主机密钥，并确认你的密钥已加载（`ssh-add -l`）。 |
| `… can't read /etc/rancher/k3s/k3s.yaml` | 把 kubeconfig 复制到 `~/.kube/config`（见上面第 3 步）。 |
| 应用中出现 `No route to host`，而在终端中 `ssh` 正常 | macOS 阻止了应用访问本地网络。在“系统设置 › 隐私与安全性 › 本地网络”中为 Pitwall 打开权限。 |
| `No runner scale sets … is Actions Runner Controller installed?` | 安装 ARC 和一个 scale set，或把目标指向正确的集群。 |
| 目标正常但不显示任何作业 | 运行器标签必须与工作流中的 `runs-on` 一致，且 `gh` 需要有这些仓库的访问权限。 |
| 节点上没有 CPU 或内存数据 | metrics-server 未运行；其他功能仍然正常。 |

## 参与开发 Pitwall

```bash
npm test          # lint、类型检查、构建页面，然后运行 JavaScript 和 Rust 测试
npm run lint      # 格式、导入顺序和 lint 规则（Biome），不做任何修改
npm run format    # 同上，并自动修复能修复的问题
```

CI 会在每次推送时运行 `npm test`。曾有一个提交重新格式化了所有文件；为了让 `git blame`
继续指向真正写下每一行的变更，请让 git 跳过它：

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) 包含基本规则以及发布方法。

<details>
<summary><b>代码结构</b></summary>

<br>

- `src/` — 业务逻辑，纯 JavaScript 并附带测试：`poller.js`（两个版本共用）、
  `model.js`（工位、预计完成时间、时间线、指标）、`insights.js`、`history.js`（存储的历史）、
  `health.js`（主机随时间变化的健康指标）、`reasons.js`（作业失败原因）、`whatif.js`、
  `actions.js`、`log.js`、`livelog.js`、`config.js`（目标格式与校验）、`format.js`
- `src/ui/` — 界面（Now、Pull requests、Insights 和 Settings 界面），使用 React
  和 TypeScript，配合 shadcn/ui 组件（`src/components/ui/`）和 Tailwind。`app.tsx`
  是外壳，每个界面部分有自己的文件，`panel.tsx` 是菜单栏面板。
  `store.ts` 是状态以及所有修改状态的逻辑，其各部分位于 `store/`
  （`state`、`source`、`view`、`actions`、`chrome`、`notify`、`updates`）；`logic.ts` 是通往
  `src/*.js` 的类型化入口，`tauri.ts` 是通往 Rust 端的类型化桥接。Vite
  将其构建到 `dist/`
- `pi-snapshot.sh` — 通过 SSH 在目标上运行的脚本；两个版本共用
- `pi-livelog.sh` — 从运行器 Pod 读取正在运行作业的日志，用于实时日志
- `src/demo.js` — `npm run demo` 背后的虚构数据（应用中可用 `PITWALL_DEMO=1`）
- `runner-setup/` — 运行器端的脚本：在 k3s 上部署 Actions Runner Controller
- `.github/workflows/` — `ci.yml`（每次推送时运行测试和构建）和 `release.yml`
  （推送 `v*` 标签以构建应用并创建发布草稿）
- `assets/logo.svg` — 标志源文件；应用图标和 `src/icon.png` 都由它导出
- `src-tauri/` — 桌面应用。Rust 只暴露范围严格的命令，并在运行 `ssh` 前重新校验每个
  主机和名称；页面直接调用 GitHub。`src/main.rs` 负责连接各部分，命令按文件分组：
  `ssh.rs`（`pi_snapshot`、`live_log`）、`github.rs`（`gh_token`、`job_log`）、
  `config.rs`（`load_config`、`save_config`）、`records.rs`（`log_load`、`log_append`、`log_save`）、
  `tray.rs`（`update_tray`、`open_main`、菜单栏面板）和 `updates.rs`（`check_update`、`install_update`）
- `server.js` — 浏览器版本：运行同一个 poller，提供 `dist/`，并通过 `/api/config` 和
  `/api/action` 保存目标和执行操作（仅接受来自本页面的请求）

</details>

## 许可证

Apache License 2.0。参见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
