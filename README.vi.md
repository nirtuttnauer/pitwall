<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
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
  <b>Tiếng Việt</b>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Logo Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Bức tường pit dành cho các runner GitHub Actions tự lưu trữ của bạn.</b>
</p>

<p align="center">
  Xem mọi job trên các runner Kubernetes của riêng bạn ngay khi chúng chạy: đang ở khoang nào, đến bước nào,<br>
  khi nào xong, và cái gì đang chờ phía sau.<br>
  Được làm cho Raspberry Pi, hoạt động với mọi cụm chạy Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Ứng dụng máy tính cho macOS và Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Hoặc trong trình duyệt">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Giấy phép: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Dùng thử bản demo</a> ·
  <a href="#what-you-get">Bạn nhận được gì</a> ·
  <a href="#set-up">Thiết lập</a> ·
  <a href="#run">Chạy</a> ·
  <a href="#troubleshooting">Khắc phục sự cố</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Màn hình Now: ba job đang chạy trong khoang của chúng với tiến độ từng bước và thời gian còn lại, bên cạnh là hàng đợi">
</picture>

<a name="try-it-in-a-minute"></a>

## Dùng thử trong một phút

Không cần cụm. Lệnh sau mở bảng điều khiển với dữ liệu giả lập:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Sau đó mở http://localhost:4377.

<a name="what-you-get"></a>

## Bạn nhận được gì

### Now: cái gì đang chạy, và khi nào kết thúc

Mỗi node hiển thị các **khoang** của nó, mỗi khoang cho một job mà node có thể chạy cùng lúc, được
tính từ CPU của node và request của pod runner. Một khoang đang bận hiển thị job, một thanh các bước
được vẽ theo độ dài thông thường của chúng, thời gian còn lại dựa trên thời lượng điển hình của job
đó, cùng CPU và bộ nhớ nó đang dùng ngay lúc này. Bên dưới, một dòng thời gian 6 giờ hoặc 24 giờ cho
thấy cái gì đã chạy trong mỗi khoang.

**Hàng đợi** (nhấn `Q`) liệt kê những gì đang chờ, cũ nhất trước, kèm thời điểm bắt đầu ước tính cho
mỗi lần push. Khi một push mới hơn thay thế push cũ, chỉ một nút là hủy được các lần chạy đã lỗi thời.

### Pull requests: mỗi thay đổi một dòng

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Màn hình Pull requests: danh sách thay đổi có thể tìm kiếm cùng trạng thái, một mục được mở ra để xem các lần chạy">
</picture>

Mọi push và pull request cùng các lần chạy và job của chúng, có thể tìm kiếm và lọc theo trạng thái.
Từ một dòng, bạn có thể:

- **Chạy lại** một job bị lỗi hoặc bị hủy, hoặc **hủy** một lần chạy, mà không cần mở GitHub.
- **Đọc log** từ chỗ bắt đầu có lỗi. Các job đang chạy truyền log trực tiếp từ pod runner. Tìm kiếm
  trong log, và nhảy giữa các lỗi bằng `N` và `P`.
- **Theo dõi** một pull request: nó chuyển lên thanh menu và bạn nhận một thông báo duy nhất khi
  lần chạy của nó kết thúc.

### Insights: thời gian đi đâu

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Màn hình Insights: số job đã ghi nhận, tỷ lệ thành công, thời gian chờ và chạy điển hình, và những lỗi tốn nhiều thời gian khoang nhất">
</picture>

Chín mươi ngày lịch sử, lưu trên máy của bạn:

- **Sửa trước**: những lỗi đốt nhiều thời gian khoang nhất, mỗi lỗi được gắn nhãn nguyên nhân khi
  Pitwall xác định được: *flaky* (đã chạy thành công trên cùng commit), *broken* (lỗi ở cùng bước trên
  commit trước) hoặc *runner starved* (máy chủ bị quá tải hoặc k3s khởi động lại trong khi chạy).
- Tỷ lệ thành công, thời gian chờ và thời gian chạy **theo từng ngày**.
- Những bước chậm nhất, những giờ job phải chờ, và CPU cùng bộ nhớ mỗi job sử dụng.

### Và những thứ xung quanh

- **Thanh menu**: `running · queued` chỉ trong một cái liếc, nhấp vào để mở bảng. Đóng cửa sổ thì
  Pitwall vẫn ở đó.
- **Thông báo** khi một job bạn đang theo dõi kết thúc, và độ dài hàng đợi trên huy hiệu Dock.
- **Sáng và tối**, theo hệ thống hoặc chọn thủ công.
- **Ưu tiên bàn phím**. Nhấn `?` trong ứng dụng để xem danh sách đầy đủ.

| Phím | Chức năng |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Hiện hoặc ẩn hàng đợi |
| `/` | Tìm pull request, hoặc tìm trong log đang mở |
| `J` `K` | Dòng tiếp theo và dòng trước |
| `Enter` | Mở hoặc đóng dòng đang chọn |
| `L` | Mở log của job đầu tiên trong dòng đang chọn |
| `⌘ ,` | Cài đặt |

<a name="set-up"></a>

## Thiết lập

Với một cụm, chỉ cần ba bước:

1. Kiểm tra [các yêu cầu](#before-you-start) bên dưới (runner controller, SSH, kubeconfig, `gh`).
2. [Chạy](#run) ứng dụng máy tính hoặc phiên bản trình duyệt.
3. Thêm cụm của bạn trong **Settings**: máy chủ SSH của nó và nhãn `runs-on` của bạn.

Chưa có runner? [`runner-setup/`](runner-setup/) có sẵn các script cho một cụm k3s.

<a name="before-you-start"></a>

### Trước khi bắt đầu

Trên mỗi cụm bạn muốn theo dõi:

1. **Actions Runner Controller** với ít nhất một runner scale set
   ([hướng dẫn của GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall tự đọc các scale set phục vụ những repo nào, nên không cần liệt kê thủ công.
2. **SSH không hỏi mật khẩu** từ máy Mac đến máy chủ control plane của cụm, dùng khóa (Pitwall kết
   nối với `BatchMode`, nên không thể trả lời lời nhắc). Kiểm tra bằng
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Một kubeconfig mà người dùng SSH đó đọc được.** Pitwall dùng `$KUBECONFIG`, nếu không có thì `~/.kube/config`,
   nếu vẫn không có thì `/etc/rancher/k3s/k3s.yaml` của k3s. k3s đặt tệp đó chỉ root mới đọc được, vì vậy hãy sao chép nó:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall chỉ đọc (`kubectl get`), nên một kubeconfig chỉ đọc là đủ.
4. *(Tùy chọn)* **metrics-server** để xem CPU và bộ nhớ trực tiếp của từng node. k3s đã có sẵn.

Trên máy Mac: Node 22+ và [GitHub CLI](https://cli.github.com) đã đăng nhập
(`gh auth login`) có quyền truy cập Actions của các repo.

### Mục tiêu

Một mục tiêu là một cụm, kết nối qua SSH. Thêm, sửa và tắt mục tiêu trong
**Settings** (biểu tượng bánh răng, hoặc `⌘,`):

| Trường        | Ý nghĩa                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Tên hiển thị trên bảng điều khiển                                       |
| SSH hosts     | Bí danh từ `~/.ssh/config` hoặc tên máy chủ, được thử theo thứ tự (ví dụ LAN trước, rồi Tailscale). Hãy dùng máy chủ control plane |
| Runner label  | Nhãn `runs-on` mà workflow của bạn dùng cho các runner này              |
| Bays per node | Để tự động, hoặc đặt một số cố định                                     |

Các máy khác trong cùng cụm sẽ tự xuất hiện thành thêm node. Một cụm riêng biệt là một mục tiêu khác.

Ứng dụng máy tính lưu mục tiêu trong `~/Library/Application Support/dev.pitwall.desktop/config.json`;
phiên bản trình duyệt lưu trong `config.json` cạnh `server.js` (git bỏ qua). Lịch sử được lưu bên
cạnh dưới tên `history.jsonl`.

<a name="run"></a>

## Chạy

**Ứng dụng máy tính, từ mã nguồn (macOS hoặc Linux).** Cần Node 22+ và [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # chạy ứng dụng
npm run build    # tạo Pitwall.app trong src-tauri/target/release/bundle/macos
```

**Ứng dụng máy tính, tải về.** Các bản build được phát hành trên
[Releases](https://github.com/nirtuttnauer/pitwall/releases), và ứng dụng tự cập nhật từ đó (bạn
nhấp để cài đặt). Bản build macOS chưa được Apple công chứng, nên lần đầu hãy nhấp chuột phải vào
ứng dụng và chọn **Open**, hoặc chạy
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**Trong trình duyệt.** Chạy `npm install` một lần, sau đó:

```bash
npm start
```

Sau đó mở http://localhost:4377 và thêm một mục tiêu trong Settings.

**Một lịch sử cho cả hai.** Phiên bản trình duyệt và ứng dụng máy tính mỗi bên giữ lịch sử riêng,
trừ khi được chỉ định khác. Để dùng chung các tệp của ứng dụng, hãy khởi động máy chủ bằng
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Chỉ chạy một trong hai tại một thời điểm trên cùng một thư mục.

<a name="troubleshooting"></a>

## Khắc phục sự cố

Bảng điều khiển hiển thị lỗi của từng mục tiêu bên dưới tên của nó. Các lỗi thường gặp:

| Lỗi | Cách khắc phục |
| ----- | --- |
| `Permission denied (publickey)` hoặc `Host key verification failed` | Chạy `ssh my-pi` thủ công một lần để chấp nhận khóa máy chủ và kiểm tra khóa của bạn đã được nạp (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Sao chép kubeconfig vào `~/.kube/config` (bước 3 ở trên). |
| `No route to host` trong ứng dụng, trong khi `ssh` vẫn chạy trong Terminal | macOS đang chặn ứng dụng truy cập mạng cục bộ. Bật Pitwall trong Cài đặt hệ thống › Quyền riêng tư & Bảo mật › Mạng cục bộ. |
| `No runner scale sets … is Actions Runner Controller installed?` | Cài ARC và một scale set, hoặc trỏ mục tiêu đến đúng cụm. |
| Mục tiêu hoạt động nhưng không hiện job nào | Nhãn runner phải khớp với `runs-on` trong workflow của bạn, và `gh` cần quyền truy cập các repo đó. |
| Node không có số liệu CPU hay bộ nhớ | metrics-server không chạy; mọi thứ khác vẫn hoạt động. |

## Phát triển Pitwall

```bash
npm test          # lint, kiểm tra kiểu, build trang, rồi chạy các test JavaScript và Rust
npm run lint      # định dạng, thứ tự import và quy tắc lint (Biome), không thay đổi gì
npm run format    # như trên, và sửa những gì có thể
```

CI chạy `npm test` mỗi lần push. Một commit đã định dạng lại mọi tệp; để `git blame` vẫn trỏ tới
thay đổi đã viết từng dòng, hãy bảo git bỏ qua commit đó:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) có các quy tắc cơ bản và cách phát hành.

<details>
<summary><b>Mọi thứ nằm ở đâu</b></summary>

<br>

- `src/` — phần logic, viết bằng JavaScript thuần kèm test: `poller.js` (dùng chung cho cả hai phiên bản),
  `model.js` (khoang, thời gian dự kiến, dòng thời gian, số liệu), `insights.js`, `history.js` (lịch sử đã lưu),
  `health.js` (chỉ số sức khỏe của máy chủ theo thời gian), `reasons.js` (vì sao một job lỗi), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (định dạng và kiểm tra mục tiêu), `format.js`
- `src/ui/` — giao diện (các màn hình Now, Pull requests, Insights và Settings), viết bằng React
  và TypeScript với các component shadcn/ui (`src/components/ui/`) và Tailwind. `app.tsx`
  là phần khung, mỗi phần màn hình có tệp riêng, và `panel.tsx` là bảng trên thanh menu.
  `store.ts` là trạng thái và mọi thứ thay đổi nó, với các phần nằm trong `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` là
  cửa vào có kiểu tới `src/*.js`, và `tauri.ts` là cầu nối có kiểu sang phía Rust. Vite
  build tất cả vào `dist/`
- `pi-snapshot.sh` — phần chạy trên mục tiêu qua SSH; cả hai phiên bản đều dùng
- `pi-livelog.sh` — đọc log của job đang chạy từ pod runner của nó, phục vụ log trực tiếp
- `src/demo.js` — dữ liệu giả lập đằng sau `npm run demo` (và `PITWALL_DEMO=1` cho ứng dụng)
- `runner-setup/` — script cho phía runner: Actions Runner Controller trên k3s
- `.github/workflows/` — `ci.yml` (test và build mỗi lần push) và `release.yml`
  (push một tag `v*` để build ứng dụng và tạo bản nháp phát hành)
- `assets/logo.svg` — tệp gốc của logo; biểu tượng ứng dụng và `src/icon.png` được xuất từ đây
- `src-tauri/` — ứng dụng máy tính. Rust chỉ mở ra các lệnh hẹp và kiểm tra lại từng máy chủ và tên
  trước khi chạy `ssh`; trang gọi GitHub trực tiếp. `src/main.rs` là phần nối dây, và các lệnh được
  nhóm theo tệp: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, bảng trên thanh menu) và `updates.rs` (`check_update`, `install_update`)
- `server.js` — phiên bản trình duyệt: chạy cùng poller, phục vụ `dist/`, và lưu mục tiêu cũng như
  thực hiện hành động qua `/api/config` và `/api/action` (chỉ chấp nhận từ trang này)

</details>

## Giấy phép

Apache License 2.0. Xem [LICENSE](LICENSE) và [NOTICE](NOTICE).
