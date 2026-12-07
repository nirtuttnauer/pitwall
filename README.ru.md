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
  <b>Русский</b> ·
  <a href="README.uk.md">Українська</a> ·
  <a href="README.pl.md">Polski</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Логотип Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>Командный пункт на пит-лейне для ваших self-hosted раннеров GitHub Actions.</b>
</p>

<p align="center">
  Смотрите каждую задачу на собственных Kubernetes-раннерах прямо во время выполнения: в каком она боксе, на каком шаге,<br>
  когда закончится и что ждёт за ней.<br>
  Сделано для Raspberry Pi, работает с любым кластером, где запущен Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Настольное приложение для macOS и Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Или в браузере">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Лицензия: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Попробовать демо</a> ·
  <a href="#what-you-get">Возможности</a> ·
  <a href="#set-up">Настройка</a> ·
  <a href="#run">Запуск</a> ·
  <a href="#troubleshooting">Решение проблем</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Экран Now: три задачи выполняются в своих боксах с прогрессом по шагам и оставшимся временем, рядом очередь">
</picture>

<a name="try-it-in-a-minute"></a>

## Попробуйте за минуту

Кластер не нужен. Эта команда откроет дашборд с вымышленными данными:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Затем откройте http://localhost:4377.

<a name="what-you-get"></a>

## Возможности

### Now: что выполняется и когда закончится

Каждый узел показывает свои **боксы**, по одному на каждую задачу, которую он может выполнять
одновременно; их число рассчитывается по CPU узла и запросу пода раннера. Занятый бокс показывает
задачу, полосу её шагов в их обычной длительности, оставшееся время по типичной длительности этой
задачи, а также CPU и память, которые она использует прямо сейчас. Ниже временная шкала за 6 или
24 часа показывает, что выполнялось в каждом боксе.

**Очередь** (клавиша `Q`) показывает, что ожидает запуска, начиная с самого старого, с оценкой
времени старта для каждого пуша. Если более новый пуш заменил старый, одна кнопка отменяет
устаревшие запуски.

### Pull requests: одна строка на изменение

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Экран Pull requests: список изменений с поиском и их состоянием, одно из них раскрыто и показывает свои запуски">
</picture>

Каждый пуш и pull request с запусками и задачами, с поиском и фильтром по состоянию.
Из строки можно:

- **Перезапустить** упавшую или отменённую задачу или **отменить** запуск, не открывая GitHub.
- **Читать лог** с того места, где всё пошло не так. Выполняющиеся задачи транслируют свой лог в
  реальном времени из пода раннера. Ищите по нему и переходите между ошибками клавишами `N` и `P`.
- **Следить** за pull request: он переместится в строку меню, и вы получите одно уведомление,
  когда его запуск завершится.

### Insights: куда уходит время

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Экран Insights: число записанных задач, доля успешных, типичное ожидание и выполнение, и сбои, которые отняли больше всего времени боксов">
</picture>

История за девяносто дней, хранится на вашей машине:

- **Исправить в первую очередь**: сбои, которые отняли больше всего времени боксов, с пометкой
  причины, если Pitwall может её определить: *flaky* (на том же коммите проходила), *broken*
  (на предыдущем коммите падала на том же шаге) или *runner starved* (хост был перегружен или
  k3s перезапустился во время выполнения).
- Доля успешных запусков, время ожидания и выполнения **по дням**.
- Самые медленные шаги, часы, когда задачи ждут дольше всего, и CPU и память каждой задачи.

### И всё остальное

- **Строка меню**: `running · queued` с первого взгляда, по клику открывается панель. Если закрыть
  окно, Pitwall останется там.
- **Уведомления**, когда завершается задача, за которой вы следили, и длина очереди на значке в Dock.
- **Светлая и тёмная** темы, по системным настройкам или вручную.
- **Клавиатура прежде всего**. Нажмите `?` в приложении, чтобы увидеть полный список.

| Клавиша | Действие |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Показать или скрыть очередь |
| `/` | Поиск по pull request или по открытому логу |
| `J` `K` | Следующая и предыдущая строка |
| `Enter` | Раскрыть или свернуть выбранную строку |
| `L` | Открыть лог первой задачи выбранной строки |
| `⌘ ,` | Настройки |

<a name="set-up"></a>

## Настройка

С кластером это три шага:

1. Проверьте [требования](#before-you-start) ниже (runner controller, SSH, kubeconfig, `gh`).
2. [Запустите](#run) настольное приложение или браузерную версию.
3. Добавьте кластер в **Settings**: его SSH-хост и вашу метку `runs-on`.

Раннеров ещё нет? В [`runner-setup/`](runner-setup/) есть скрипты для кластера k3s.

<a name="before-you-start"></a>

### Перед началом

На каждом кластере, за которым вы хотите следить:

1. **Actions Runner Controller** хотя бы с одним runner scale set
   ([руководство GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall сам считывает, какие репозитории обслуживают scale set'ы, так что ничего не нужно
   перечислять вручную.
2. **SSH без запроса пароля** с вашего Mac на хост control plane кластера, по ключу (Pitwall
   подключается в режиме `BatchMode` и не может отвечать на запросы). Проверьте командой
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **kubeconfig, который может прочитать этот SSH-пользователь.** Pitwall использует `$KUBECONFIG`, иначе `~/.kube/config`,
   иначе `/etc/rancher/k3s/k3s.yaml` от k3s. k3s делает этот файл доступным только root, поэтому скопируйте его:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall только читает (`kubectl get`), так что достаточно kubeconfig с правами только на чтение.
4. *(Необязательно)* **metrics-server** для CPU и памяти узлов в реальном времени. В k3s он уже есть.

На вашем Mac: Node 22+ и [GitHub CLI](https://cli.github.com) с выполненным входом
(`gh auth login`) и доступом к Actions нужных репозиториев.

### Цели

Цель — это один кластер, доступный по SSH. Добавляйте, редактируйте и отключайте цели в
**Settings** (шестерёнка или `⌘,`):

| Поле          | Значение                                                                |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Как его называет дашборд                                                |
| SSH hosts     | Алиасы из `~/.ssh/config` или имена хостов, пробуются по порядку (например, сначала LAN, затем Tailscale). Укажите хост control plane |
| Runner label  | Метка `runs-on`, которую ваши workflow используют для этих раннеров     |
| Bays per node | Оставьте авто или задайте фиксированное число                           |

Другие машины того же кластера появятся сами как дополнительные узлы. Отдельный кластер — это
отдельная цель.

Настольное приложение хранит цели в `~/Library/Application Support/dev.pitwall.desktop/config.json`,
браузерная версия — в `config.json` рядом с `server.js` (игнорируется git). История хранится рядом
в файле `history.jsonl`.

<a name="run"></a>

## Запуск

**Настольное приложение из исходников (macOS или Linux).** Нужны Node 22+ и [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # запустить
npm run build    # собрать Pitwall.app в src-tauri/target/release/bundle/macos
```

**Настольное приложение, скачанное.** Сборки публикуются в
[Releases](https://github.com/nirtuttnauer/pitwall/releases), и приложение обновляется оттуда само
(установку вы подтверждаете кликом). Сборка для macOS не нотаризована Apple, поэтому в первый раз
щёлкните по приложению правой кнопкой и выберите **Открыть** или выполните
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**В браузере.** Один раз `npm install`, затем:

```bash
npm start
```

Затем откройте http://localhost:4377 и добавьте цель в Settings.

**Одна история на обе версии.** Браузерная версия и настольное приложение по умолчанию хранят
каждая свою историю. Чтобы использовать файлы приложения, запустите сервер так:
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Одновременно с одной папкой должна работать только одна из версий.

<a name="troubleshooting"></a>

## Решение проблем

Дашборд показывает ошибку каждой цели под её именем. Частые ошибки:

| Ошибка | Решение |
| ----- | --- |
| `Permission denied (publickey)` или `Host key verification failed` | Один раз выполните `ssh my-pi` вручную, чтобы принять ключ хоста, и проверьте, что ваш ключ загружен (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Скопируйте kubeconfig в `~/.kube/config` (шаг 3 выше). |
| `No route to host` в приложении, хотя `ssh` работает в Терминале | macOS блокирует приложению доступ к локальной сети. Включите Pitwall в Системных настройках › Конфиденциальность и безопасность › Локальная сеть. |
| `No runner scale sets … is Actions Runner Controller installed?` | Установите ARC и scale set или направьте цель на нужный кластер. |
| Цель работает, но задачи не видны | Метка раннера должна совпадать с `runs-on` в ваших workflow, а у `gh` должен быть доступ к этим репозиториям. |
| У узлов нет данных о CPU и памяти | metrics-server не запущен; всё остальное продолжает работать. |

## Разработка Pitwall

```bash
npm test          # линтер, проверка типов, сборка страницы, затем тесты JavaScript и Rust
npm run lint      # форматирование, порядок импортов и правила линтера (Biome), ничего не меняя
npm run format    # то же самое, исправляя всё, что можно
```

CI запускает `npm test` при каждом пуше. Один коммит переформатировал все файлы; чтобы
`git blame` по-прежнему указывал на изменение, которое написало каждую строку, попросите git его
пропускать:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

В [CONTRIBUTING.md](CONTRIBUTING.md) описаны основные правила и порядок выпуска релиза.

<details>
<summary><b>Где что находится</b></summary>

<br>

- `src/` — логика, на чистом JavaScript с тестами: `poller.js` (общий для обеих версий),
  `model.js` (боксы, ETA, временная шкала, метрики), `insights.js`, `history.js` (сохранённая история),
  `health.js` (показатели состояния хостов во времени), `reasons.js` (почему упала задача), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (формат и проверка целей), `format.js`
- `src/ui/` — интерфейс (экраны Now, Pull requests, Insights и Settings), на React
  и TypeScript с компонентами shadcn/ui (`src/components/ui/`) и Tailwind. `app.tsx`
  — оболочка, у каждой части экрана свой файл, а `panel.tsx` — панель в строке меню.
  `store.ts` — состояние и всё, что его меняет, а его части лежат в `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` —
  типизированный вход в `src/*.js`, а `tauri.ts` — типизированный мост к стороне Rust. Vite
  собирает всё в `dist/`
- `pi-snapshot.sh` — то, что выполняется на цели по SSH; используется обеими версиями
- `pi-livelog.sh` — читает лог выполняющейся задачи из пода раннера, для логов в реальном времени
- `src/demo.js` — вымышленные данные для `npm run demo` (и `PITWALL_DEMO=1` для приложения)
- `runner-setup/` — скрипты для стороны раннеров: Actions Runner Controller на k3s
- `.github/workflows/` — `ci.yml` (тесты и сборка при каждом пуше) и `release.yml`
  (запушьте тег `v*`, чтобы собрать приложения и создать черновик релиза)
- `assets/logo.svg` — исходник логотипа; иконки приложения и `src/icon.png` экспортируются из него
- `src-tauri/` — настольное приложение. Rust предоставляет только узкие команды и перепроверяет
  каждый хост и имя перед запуском `ssh`; страница обращается к GitHub напрямую. `src/main.rs` —
  связка, а команды сгруппированы по файлам: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, панель в строке меню) и `updates.rs` (`check_update`, `install_update`)
- `server.js` — браузерная версия: запускает тот же poller, раздаёт `dist/`, сохраняет цели и
  выполняет действия через `/api/config` и `/api/action` (принимаются только с этой страницы)

</details>

## Лицензия

Apache License 2.0. См. [LICENSE](LICENSE) и [NOTICE](NOTICE).
