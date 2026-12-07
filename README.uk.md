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
  <b>Українська</b> ·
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
  <b>Командний пункт на піт-лейні для ваших self-hosted ранерів GitHub Actions.</b>
</p>

<p align="center">
  Бачте кожне завдання на власних Kubernetes-ранерах просто під час виконання: у якому воно боксі, на якому кроці,<br>
  коли завершиться і що чекає за ним.<br>
  Створено для Raspberry Pi, працює з будь-яким кластером, де запущено Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="Настільний застосунок для macOS і Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Або в браузері">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Ліцензія: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Спробувати демо</a> ·
  <a href="#what-you-get">Можливості</a> ·
  <a href="#set-up">Налаштування</a> ·
  <a href="#run">Запуск</a> ·
  <a href="#troubleshooting">Розв'язання проблем</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Екран Now: три завдання виконуються у своїх боксах із прогресом за кроками та залишком часу, поруч черга">
</picture>

<a name="try-it-in-a-minute"></a>

## Спробуйте за хвилину

Кластер не потрібен. Ця команда відкриє дашборд із вигаданими даними:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Потім відкрийте http://localhost:4377.

<a name="what-you-get"></a>

## Можливості

### Now: що виконується і коли завершиться

Кожен вузол показує свої **бокси**, по одному на кожне завдання, яке він може виконувати
одночасно; їхня кількість розраховується з CPU вузла та запиту пода ранера. Зайнятий бокс показує
завдання, смугу його кроків у їхній звичайній тривалості, залишок часу за типовою тривалістю цього
завдання, а також CPU і пам'ять, які воно використовує просто зараз. Нижче часова шкала за 6 або
24 години показує, що виконувалося в кожному боксі.

**Черга** (клавіша `Q`) показує, що чекає на запуск, починаючи з найстарішого, з оцінкою часу
старту для кожного пушу. Якщо новіший пуш замінив старіший, одна кнопка скасовує застарілі запуски.

### Pull requests: один рядок на зміну

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Екран Pull requests: список змін із пошуком і їхнім станом, одну з них розгорнуто з її запусками">
</picture>

Кожен пуш і pull request із запусками та завданнями, з пошуком і фільтром за станом.
З рядка можна:

- **Перезапустити** завдання, що впало або було скасоване, чи **скасувати** запуск, не відкриваючи GitHub.
- **Читати лог** з того місця, де все пішло не так. Завдання, що виконуються, транслюють свій лог
  наживо з пода ранера. Шукайте в ньому та переходьте між помилками клавішами `N` і `P`.
- **Стежити** за pull request: він переміститься в рядок меню, і ви отримаєте одне сповіщення,
  коли його запуск завершиться.

### Insights: куди йде час

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Екран Insights: кількість записаних завдань, частка успішних, типове очікування й виконання, і збої, що забрали найбільше часу боксів">
</picture>

Історія за дев'яносто днів, що зберігається на вашій машині:

- **Виправити насамперед**: збої, які забрали найбільше часу боксів, із позначкою причини, якщо
  Pitwall може її визначити: *flaky* (на тому самому коміті проходило), *broken* (на попередньому
  коміті падало на тому самому кроці) або *runner starved* (хост був перевантажений або k3s
  перезапустився під час виконання).
- Частка успішних запусків, час очікування й виконання **по днях**.
- Найповільніші кроки, години, коли завдання чекають, і CPU та пам'ять кожного завдання.

### І все інше

- **Рядок меню**: `running · queued` з першого погляду, панель відкривається за клацанням. Якщо
  закрити вікно, Pitwall залишиться там.
- **Сповіщення**, коли завершується завдання, за яким ви стежили, і довжина черги на значку в Dock.
- **Світла й темна** теми, за системними налаштуваннями або вручну.
- **Насамперед клавіатура**. Натисніть `?` у застосунку, щоб побачити повний список.

| Клавіша | Дія |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Показати або сховати чергу |
| `/` | Пошук у pull request або у відкритому лозі |
| `J` `K` | Наступний і попередній рядок |
| `Enter` | Розгорнути або згорнути вибраний рядок |
| `L` | Відкрити лог першого завдання вибраного рядка |
| `⌘ ,` | Налаштування |

<a name="set-up"></a>

## Налаштування

З кластером це три кроки:

1. Перевірте [вимоги](#before-you-start) нижче (runner controller, SSH, kubeconfig, `gh`).
2. [Запустіть](#run) настільний застосунок або браузерну версію.
3. Додайте кластер у **Settings**: його SSH-хост і вашу мітку `runs-on`.

Ранерів ще немає? У [`runner-setup/`](runner-setup/) є скрипти для кластера k3s.

<a name="before-you-start"></a>

### Перед початком

На кожному кластері, за яким ви хочете стежити:

1. **Actions Runner Controller** принаймні з одним runner scale set
   ([посібник GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall сам зчитує, які репозиторії обслуговують scale set'и, тож нічого не треба перелічувати вручну.
2. **SSH без запиту пароля** з вашого Mac на хост control plane кластера, за ключем (Pitwall
   підключається в режимі `BatchMode` і не може відповідати на запити). Перевірте командою
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **kubeconfig, який може прочитати цей SSH-користувач.** Pitwall використовує `$KUBECONFIG`, інакше `~/.kube/config`,
   інакше `/etc/rancher/k3s/k3s.yaml` від k3s. k3s робить цей файл доступним лише root, тому скопіюйте його:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall лише читає (`kubectl get`), тож достатньо kubeconfig із правами лише на читання.
4. *(Необов'язково)* **metrics-server** для CPU і пам'яті вузлів наживо. У k3s він уже є.

На вашому Mac: Node 22+ і [GitHub CLI](https://cli.github.com) з виконаним входом
(`gh auth login`) і доступом до Actions потрібних репозиторіїв.

### Цілі

Ціль — це один кластер, доступний через SSH. Додавайте, редагуйте та вимикайте цілі в
**Settings** (шестірня або `⌘,`):

| Поле          | Значення                                                                |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Як його називає дашборд                                                 |
| SSH hosts     | Аліаси з `~/.ssh/config` або імена хостів, що пробуються по черзі (наприклад, спершу LAN, потім Tailscale). Вкажіть хост control plane |
| Runner label  | Мітка `runs-on`, яку ваші workflow використовують для цих ранерів       |
| Bays per node | Залиште авто або задайте фіксоване число                                |

Інші машини того самого кластера з'являться самі як додаткові вузли. Окремий кластер — це окрема ціль.

Настільний застосунок зберігає цілі в `~/Library/Application Support/dev.pitwall.desktop/config.json`,
браузерна версія — у `config.json` поруч із `server.js` (ігнорується git). Історія зберігається
поруч у файлі `history.jsonl`.

<a name="run"></a>

## Запуск

**Настільний застосунок із вихідного коду (macOS або Linux).** Потрібні Node 22+ і [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # запустити
npm run build    # зібрати Pitwall.app у src-tauri/target/release/bundle/macos
```

**Настільний застосунок, завантажений.** Збірки публікуються в
[Releases](https://github.com/nirtuttnauer/pitwall/releases), і застосунок оновлюється звідти сам
(встановлення ви підтверджуєте клацанням). Збірка для macOS не нотаризована Apple, тому першого
разу клацніть застосунок правою кнопкою й виберіть **Відкрити** або виконайте
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**У браузері.** Один раз `npm install`, потім:

```bash
npm start
```

Потім відкрийте http://localhost:4377 і додайте ціль у Settings.

**Одна історія для обох версій.** Браузерна версія та настільний застосунок за замовчуванням
зберігають кожна свою історію. Щоб використовувати файли застосунку, запустіть сервер так:
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Одночасно з однією текою має працювати лише одна з версій.

<a name="troubleshooting"></a>

## Розв'язання проблем

Дашборд показує помилку кожної цілі під її назвою. Поширені помилки:

| Помилка | Рішення |
| ----- | --- |
| `Permission denied (publickey)` або `Host key verification failed` | Один раз виконайте `ssh my-pi` вручну, щоб прийняти ключ хоста, і перевірте, що ваш ключ завантажено (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Скопіюйте kubeconfig у `~/.kube/config` (крок 3 вище). |
| `No route to host` у застосунку, хоча `ssh` працює в Терміналі | macOS блокує застосунку доступ до локальної мережі. Увімкніть Pitwall у Системних параметрах › Приватність і безпека › Локальна мережа. |
| `No runner scale sets … is Actions Runner Controller installed?` | Встановіть ARC і scale set або спрямуйте ціль на потрібний кластер. |
| Ціль працює, але завдань не видно | Мітка ранера має збігатися з `runs-on` у ваших workflow, а `gh` повинен мати доступ до цих репозиторіїв. |
| У вузлів немає даних про CPU і пам'ять | metrics-server не запущено; усе інше працює далі. |

## Розробка Pitwall

```bash
npm test          # лінтер, перевірка типів, збирання сторінки, потім тести JavaScript і Rust
npm run lint      # форматування, порядок імпортів і правила лінтера (Biome), нічого не змінюючи
npm run format    # те саме, виправляючи все, що можна
```

CI запускає `npm test` під час кожного пушу. Один коміт переформатував усі файли; щоб `git blame`
і далі вказував на зміну, яка написала кожен рядок, попросіть git його пропускати:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

У [CONTRIBUTING.md](CONTRIBUTING.md) описано основні правила та порядок випуску релізу.

<details>
<summary><b>Де що лежить</b></summary>

<br>

- `src/` — логіка, на чистому JavaScript із тестами: `poller.js` (спільний для обох версій),
  `model.js` (бокси, ETA, часова шкала, метрики), `insights.js`, `history.js` (збережена історія),
  `health.js` (показники стану хостів у часі), `reasons.js` (чому впало завдання), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (формат і перевірка цілей), `format.js`
- `src/ui/` — інтерфейс (екрани Now, Pull requests, Insights і Settings), на React
  і TypeScript з компонентами shadcn/ui (`src/components/ui/`) і Tailwind. `app.tsx`
  — оболонка, кожна частина екрана має власний файл, а `panel.tsx` — панель у рядку меню.
  `store.ts` — стан і все, що його змінює, а його частини лежать у `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` —
  типізований вхід до `src/*.js`, а `tauri.ts` — типізований міст до боку Rust. Vite
  збирає все в `dist/`
- `pi-snapshot.sh` — те, що виконується на цілі через SSH; використовується обома версіями
- `pi-livelog.sh` — читає лог завдання, що виконується, з пода ранера, для логів наживо
- `src/demo.js` — вигадані дані для `npm run demo` (і `PITWALL_DEMO=1` для застосунку)
- `runner-setup/` — скрипти для боку ранерів: Actions Runner Controller на k3s
- `.github/workflows/` — `ci.yml` (тести та збирання під час кожного пушу) і `release.yml`
  (запуште тег `v*`, щоб зібрати застосунки та створити чернетку релізу)
- `assets/logo.svg` — вихідний файл логотипа; іконки застосунку та `src/icon.png` експортуються з нього
- `src-tauri/` — настільний застосунок. Rust надає лише вузькі команди й перевіряє кожен хост і
  назву ще раз перед запуском `ssh`; сторінка звертається до GitHub напряму. `src/main.rs` —
  зв'язка, а команди згруповано за файлами: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, панель у рядку меню) і `updates.rs` (`check_update`, `install_update`)
- `server.js` — браузерна версія: запускає той самий poller, роздає `dist/`, зберігає цілі та
  виконує дії через `/api/config` і `/api/action` (приймаються лише з цієї сторінки)

</details>

## Ліцензія

Apache License 2.0. Див. [LICENSE](LICENSE) і [NOTICE](NOTICE).
