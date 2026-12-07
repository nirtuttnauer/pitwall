<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <b>한국어</b> ·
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
  <img src="assets/logo.svg" width="112" alt="Pitwall 로고">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>셀프 호스팅 GitHub Actions 러너를 위한 피트월.</b>
</p>

<p align="center">
  내 Kubernetes 러너에서 실행 중인 모든 작업을 한눈에 봅니다. 어느 베이에 있는지, 어느 단계인지,<br>
  언제 끝나는지, 그리고 뒤에서 무엇이 기다리고 있는지.<br>
  Raspberry Pi를 위해 만들었으며, Actions Runner Controller를 실행하는 모든 클러스터에서 동작합니다.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="macOS 및 Linux용 데스크톱 앱">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="또는 브라우저에서">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="라이선스: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">데모 체험</a> ·
  <a href="#what-you-get">주요 기능</a> ·
  <a href="#set-up">설정</a> ·
  <a href="#run">실행</a> ·
  <a href="#troubleshooting">문제 해결</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now 화면: 세 개의 작업이 각자의 베이에서 단계 진행률과 남은 시간을 보여 주며 실행 중이고, 옆에는 대기열">
</picture>

<a name="try-it-in-a-minute"></a>

## 1분 만에 체험하기

클러스터가 없어도 됩니다. 다음 명령은 가상의 데이터로 대시보드를 엽니다.

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

그런 다음 http://localhost:4377 을 엽니다.

<a name="what-you-get"></a>

## 주요 기능

### Now: 무엇이 실행 중이고 언제 끝나는지

각 노드는 **베이**를 보여 줍니다. 베이는 동시에 실행할 수 있는 작업 하나에 해당하며, 노드의
CPU와 러너 파드의 요청량으로 개수가 정해집니다. 사용 중인 베이에는 작업, 각 단계를 평소 길이로
그린 막대, 해당 작업의 일반적인 실행 시간으로 계산한 남은 시간, 그리고 지금 사용 중인 CPU와
메모리가 표시됩니다. 아래에는 각 베이에서 무엇이 실행되었는지 보여 주는 6시간 또는 24시간
타임라인이 있습니다.

**대기열**(`Q` 키)은 기다리는 항목을 오래된 순으로 나열하고, 푸시마다 예상 시작 시간을
보여 줍니다. 새 푸시가 이전 푸시를 대체했다면 버튼 하나로 오래된 실행을 취소할 수 있습니다.

### Pull requests: 변경 하나당 한 줄

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests 화면: 상태가 표시된 검색 가능한 변경 목록, 그중 하나가 펼쳐져 실행을 보여 줌">
</picture>

모든 푸시와 풀 리퀘스트를 실행 및 작업과 함께 보여 주며, 검색하고 상태로 필터링할 수 있습니다.
한 줄에서 다음을 할 수 있습니다.

- 실패했거나 취소된 작업을 **재실행**하거나, 실행을 **취소**합니다. GitHub를 열 필요가 없습니다.
- 문제가 생긴 지점부터 **로그를 읽습니다**. 실행 중인 작업은 러너 파드에서 실시간으로 로그를
  스트리밍합니다. 로그를 검색하고 `N`과 `P`로 오류 사이를 이동하세요.
- 풀 리퀘스트를 **팔로우**합니다. 메뉴 막대로 옮겨지고, 실행이 끝나면 알림을 한 번 받습니다.

### Insights: 시간이 어디에 쓰이는지

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights 화면: 기록된 작업 수, 통과율, 일반적인 대기 및 실행 시간, 그리고 베이 시간을 가장 많이 잡아먹은 실패">
</picture>

90일간의 기록을 내 컴퓨터에 보관합니다.

- **먼저 고칠 것**: 베이 시간을 가장 많이 소모한 실패. Pitwall이 알 수 있으면 실패 이유가
  태그로 붙습니다. *flaky*(같은 커밋에서 통과한 적 있음), *broken*(직전 커밋에서도 같은 단계에서
  실패), *runner starved*(실행 중 호스트가 과부하였거나 k3s가 재시작됨).
- 통과율, 대기 시간, 실행 시간을 **날짜별로**.
- 가장 느린 단계, 작업이 기다리는 시간대, 그리고 작업별 CPU와 메모리 사용량.

### 그 밖의 기능

- **메뉴 막대**: `running · queued`를 한눈에 보고, 클릭하면 패널이 열립니다. 창을 닫아도
  Pitwall은 거기에 남아 있습니다.
- 지켜보던 작업이 끝나면 **알림**을 보내고, Dock 배지에 대기열 길이를 표시합니다.
- **라이트와 다크** 모드, 시스템 설정을 따르거나 직접 지정.
- **키보드 우선**. 앱에서 `?`를 누르면 전체 목록을 볼 수 있습니다.

| 키 | 동작 |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | 대기열 표시 또는 숨기기 |
| `/` | 풀 리퀘스트 검색, 또는 열린 로그 검색 |
| `J` `K` | 다음 줄과 이전 줄 |
| `Enter` | 선택한 줄 열기 또는 닫기 |
| `L` | 선택한 줄의 첫 번째 작업 로그 열기 |
| `⌘ ,` | 설정 |

<a name="set-up"></a>

## 설정

클러스터가 있다면 세 단계입니다.

1. 아래의 [사전 요구 사항](#before-you-start)을 확인합니다(runner controller, SSH, kubeconfig, `gh`).
2. 데스크톱 앱이나 브라우저 버전을 [실행](#run)합니다.
3. **Settings**에서 클러스터를 추가합니다. SSH 호스트와 `runs-on` 레이블을 입력하세요.

아직 러너가 없나요? [`runner-setup/`](runner-setup/)에 k3s 클러스터용 스크립트가 있습니다.

<a name="before-you-start"></a>

### 시작하기 전에

모니터링할 각 클러스터에서:

1. 러너 스케일 세트가 하나 이상 있는 **Actions Runner Controller**
   ([GitHub 가이드](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall이 스케일 세트가 어떤 저장소를 담당하는지 읽어 오므로 직접 나열할 필요가 없습니다.
2. Mac에서 클러스터의 컨트롤 플레인 호스트로 키를 사용하는 **비밀번호 입력 없는 SSH**
   (Pitwall은 `BatchMode`로 접속하므로 프롬프트에 응답할 수 없습니다).
   `ssh -o BatchMode=yes my-pi kubectl get nodes`로 확인하세요.
3. **해당 SSH 사용자가 읽을 수 있는 kubeconfig.** Pitwall은 `$KUBECONFIG`, 없으면 `~/.kube/config`,
   그것도 없으면 k3s의 `/etc/rancher/k3s/k3s.yaml`을 사용합니다. k3s는 이 파일을 root만 읽을 수 있게 하므로 복사하세요.

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall은 읽기(`kubectl get`)만 하므로 읽기 전용 kubeconfig로 충분합니다.
4. *(선택)* 노드별 실시간 CPU와 메모리를 위한 **metrics-server**. k3s에는 포함되어 있습니다.

Mac에서: Node 22+, 그리고 로그인되어(`gh auth login`) 저장소의 Actions에 접근할 수 있는
[GitHub CLI](https://cli.github.com).

### 대상

대상은 SSH로 접속하는 클러스터 하나입니다. **Settings**(톱니바퀴 또는 `⌘,`)에서 대상을 추가,
편집, 비활성화할 수 있습니다.

| 필드          | 의미                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Name          | 대시보드에 표시되는 이름                                                |
| SSH hosts     | `~/.ssh/config`의 별칭 또는 호스트 이름. 순서대로 시도합니다(예: LAN 먼저, 그다음 Tailscale). 컨트롤 플레인 호스트를 사용하세요 |
| Runner label  | 워크플로가 이 러너들에 사용하는 `runs-on` 레이블                        |
| Bays per node | 자동으로 두거나 고정된 숫자로 설정                                      |

같은 클러스터의 다른 머신은 자동으로 추가 노드로 나타납니다. 별도의 클러스터는 또 다른 대상입니다.

데스크톱 앱은 대상을 `~/Library/Application Support/dev.pitwall.desktop/config.json`에,
브라우저 버전은 `server.js` 옆의 `config.json`(git에서 무시됨)에 저장합니다. 기록은 그 옆에
`history.jsonl`로 저장됩니다.

<a name="run"></a>

## 실행

**데스크톱 앱, 소스에서 (macOS 또는 Linux).** Node 22+와 [Rust](https://rustup.rs)가 필요합니다.

```bash
npm install
npm run dev      # 실행
npm run build    # src-tauri/target/release/bundle/macos에 Pitwall.app 생성
```

**데스크톱 앱, 다운로드.** 빌드는 [Releases](https://github.com/nirtuttnauer/pitwall/releases)에
게시되며, 앱은 그곳에서 스스로 업데이트합니다(설치는 클릭으로). macOS 빌드는 Apple의 공증을
받지 않았으므로, 처음에는 앱을 우클릭하고 **열기**를 선택하거나
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`을 실행하세요.

**브라우저에서.** `npm install`을 한 번 실행한 뒤:

```bash
npm start
```

그런 다음 http://localhost:4377 을 열고 Settings에서 대상을 추가합니다.

**두 버전이 하나의 기록 사용하기.** 따로 지정하지 않으면 브라우저 버전과 데스크톱 앱은 각자
기록을 보관합니다. 앱의 파일을 공유하려면 다음과 같이 서버를 시작하세요.
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`
같은 폴더에 대해서는 둘 중 하나만 동시에 실행하세요.

<a name="troubleshooting"></a>

## 문제 해결

대시보드는 각 대상의 오류를 이름 아래에 표시합니다. 흔한 오류:

| 오류 | 해결 방법 |
| ----- | --- |
| `Permission denied (publickey)` 또는 `Host key verification failed` | `ssh my-pi`를 직접 한 번 실행해 호스트 키를 수락하고, 키가 로드되어 있는지 확인하세요(`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | kubeconfig를 `~/.kube/config`로 복사하세요(위의 3단계). |
| 앱에서는 `No route to host`가 뜨지만 터미널에서는 `ssh`가 동작함 | macOS가 앱의 로컬 네트워크 접근을 막고 있습니다. 시스템 설정 › 개인정보 보호 및 보안 › 로컬 네트워크에서 Pitwall을 켜세요. |
| `No runner scale sets … is Actions Runner Controller installed?` | ARC와 스케일 세트를 설치하거나, 대상을 올바른 클러스터로 지정하세요. |
| 대상은 동작하지만 작업이 보이지 않음 | 러너 레이블이 워크플로의 `runs-on`과 일치해야 하고, `gh`가 해당 저장소에 접근할 수 있어야 합니다. |
| 노드에 CPU나 메모리가 표시되지 않음 | metrics-server가 실행되고 있지 않습니다. 나머지는 모두 정상 동작합니다. |

## Pitwall 개발하기

```bash
npm test          # lint, 타입 검사, 페이지 빌드, 그다음 JavaScript와 Rust 테스트
npm run lint      # 포맷, import 순서, lint 규칙(Biome)을 아무것도 바꾸지 않고 검사
npm run format    # 같은 검사를 하고, 고칠 수 있는 것은 고침
```

CI는 푸시할 때마다 `npm test`를 실행합니다. 모든 파일을 다시 포맷한 커밋이 하나 있습니다.
`git blame`이 각 줄을 작성한 변경을 계속 가리키도록 git에게 그 커밋을 건너뛰라고 알려 주세요.

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md)에 기본 규칙과 릴리스 방법이 있습니다.

<details>
<summary><b>파일 구조</b></summary>

<br>

- `src/` — 로직. 테스트가 포함된 순수 JavaScript: `poller.js`(두 버전이 공유),
  `model.js`(베이, 예상 완료 시간, 타임라인, 지표), `insights.js`, `history.js`(저장된 기록),
  `health.js`(시간에 따른 호스트 상태), `reasons.js`(작업이 실패한 이유), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js`(대상 형식과 검증), `format.js`
- `src/ui/` — 인터페이스(Now, Pull requests, Insights, Settings 화면). React
  와 TypeScript, shadcn/ui 컴포넌트(`src/components/ui/`)와 Tailwind 사용. `app.tsx`
  는 껍데기이고, 화면의 각 부분은 자체 파일을 가지며, `panel.tsx`는 메뉴 막대 패널입니다.
  `store.ts`는 상태와 그것을 바꾸는 모든 것이며, 그 부분들은 `store/`에 있습니다
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`). `logic.ts`는
  `src/*.js`로 들어가는 타입이 지정된 문이고, `tauri.ts`는 Rust 쪽으로 가는 타입이 지정된 다리입니다. Vite
  가 이를 `dist/`로 빌드합니다
- `pi-snapshot.sh` — SSH로 대상에서 실행되는 스크립트. 두 버전 모두 사용
- `pi-livelog.sh` — 실행 중인 작업의 로그를 러너 파드에서 읽음. 실시간 로그용
- `src/demo.js` — `npm run demo` 뒤에 있는 가상의 데이터(앱에서는 `PITWALL_DEMO=1`)
- `runner-setup/` — 러너 쪽 스크립트: k3s 위의 Actions Runner Controller
- `.github/workflows/` — `ci.yml`(푸시마다 테스트와 빌드)과 `release.yml`
  (`v*` 태그를 푸시하면 앱을 빌드하고 릴리스 초안을 작성)
- `assets/logo.svg` — 로고 원본. 앱 아이콘과 `src/icon.png`는 여기서 내보냅니다
- `src-tauri/` — 데스크톱 앱. Rust는 범위가 좁은 명령만 노출하고 `ssh`를 실행하기 전에 모든
  호스트와 이름을 다시 검사합니다. 페이지는 GitHub를 직접 호출합니다. `src/main.rs`는
  연결 부분이고, 명령은 파일별로 묶여 있습니다: `ssh.rs`(`pi_snapshot`, `live_log`),
  `github.rs`(`gh_token`, `job_log`), `config.rs`(`load_config`, `save_config`),
  `records.rs`(`log_load`, `log_append`, `log_save`), `tray.rs`(`update_tray`,
  `open_main`, 메뉴 막대 패널), `updates.rs`(`check_update`, `install_update`)
- `server.js` — 브라우저 버전: 같은 poller를 실행하고, `dist/`를 제공하며, `/api/config`와
  `/api/action`을 통해 대상을 저장하고 작업을 실행합니다(이 페이지에서 온 요청만 허용)

</details>

## 라이선스

Apache License 2.0. [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 참고하세요.
