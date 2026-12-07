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
  <b>עברית</b> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="הלוגו של Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center" dir="rtl">
  <b>קיר הפיטים של ה-runners של GitHub Actions שאתם מארחים בעצמכם.</b>
</p>

<p align="center" dir="rtl">
  ראו כל job על ה-runners שלכם ב-Kubernetes בזמן שהוא רץ: באיזה תא הוא נמצא, באיזה שלב<br>
  הוא, מתי הוא יסתיים ומה מחכה מאחוריו.<br>
  נבנה בשביל Raspberry Pi, ועובד עם כל cluster שמריץ Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="אפליקציית דסקטופ ל-macOS ול-Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="או בדפדפן">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="רישיון: Apache 2.0">
</p>

<p align="center" dir="rtl">
  <a href="#try-it-in-a-minute">נסו את הדמו</a> ·
  <a href="#what-you-get">מה מקבלים</a> ·
  <a href="#set-up">הגדרה</a> ·
  <a href="#run">הרצה</a> ·
  <a href="#troubleshooting">פתרון בעיות</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="מסך Now: שלושה jobs רצים בתאים שלהם עם התקדמות השלבים והזמן שנותר, ולצידם התור">
</picture>
<div dir="rtl">


<a name="try-it-in-a-minute"></a>

## נסו בדקה

לא צריך cluster. הפקודות האלה פותחות את לוח הבקרה על נתונים בדיוניים:

</div>

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

<div dir="rtl">

אחר כך פתחו את http://localhost:4377.

<a name="what-you-get"></a>

## מה מקבלים

### מסך Now: מה רץ, ומתי זה ייגמר

כל node מציג את ה**תאים** שלו, תא אחד לכל job שהוא יכול להריץ במקביל, לפי ה-CPU של ה-node
וה-request של ה-pod של ה-runner. תא תפוס מציג את ה-job, פס של השלבים שלו משורטטים לפי האורך
הרגיל שלהם, את הזמן שנותר לפי משך הריצה הטיפוסי של אותו job, ואת ה-CPU והזיכרון שהוא צורך
ברגע זה. מתחת, ציר זמן של 6 או 24 שעות מראה מה רץ בכל תא.

ה**תור** (מקש `Q`) מציג את מה שממתין, מהישן לחדש, עם זמן התחלה משוער לכל push. כש-push חדש
יותר החליף push ישן, כפתור אחד מבטל את הריצות שהתיישנו.

### מסך Pull requests: שורה אחת לכל שינוי

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="מסך Pull requests: רשימה של שינויים עם חיפוש והמצב של כל אחד, ואחד מהם פתוח ומציג את הריצות שלו">
</picture>

כל push וכל pull request עם הריצות וה-jobs שלהם, עם חיפוש וסינון לפי מצב.
משורה אפשר:

- ‏**להריץ מחדש** job שנכשל או בוטל, או **לבטל** ריצה, בלי לפתוח את GitHub.
- ‏**לקרוא את הלוג** מהמקום שבו משהו השתבש. jobs שרצים משדרים את הלוג שלהם בזמן אמת מה-pod
  של ה-runner. אפשר לחפש בו ולקפוץ בין שגיאות עם `N` ו-`P`.
- ‏**לעקוב** אחרי pull request: הוא עובר לשורת התפריטים, ותקבלו התראה אחת כשהריצה שלו מסתיימת.

### מסך Insights: לאן הזמן הולך

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="מסך Insights: jobs שנרשמו, אחוז הצלחה, זמן המתנה וריצה טיפוסיים, והכישלונות שעלו הכי הרבה זמן תאים">
</picture>

תשעים יום של היסטוריה, שנשמרת על המחשב שלכם:

- ‏**לתקן קודם**: הכישלונות ששרפו הכי הרבה זמן תאים, כל אחד מתויג בסיבת הכישלון כש-Pitwall יכול
  לדעת אותה: *flaky* (עבר על אותו commit), *broken* (נכשל באותו שלב ב-commit הקודם) או
  *runner starved* (המארח היה עמוס מדי או ש-k3s הופעל מחדש בזמן הריצה).
- אחוז הצלחה, זמן המתנה וזמן ריצה **יום אחר יום**.
- השלבים האיטיים ביותר, השעות שבהן jobs ממתינים, וה-CPU והזיכרון שכל job צורך.

### ומסביב

- ‏**שורת התפריטים**: `running · queued` במבט אחד, עם חלונית בלחיצה. סגירת החלון משאירה את
  Pitwall שם.
- ‏**התראות** כש-job שעקבתם אחריו מסתיים, ואורך התור על הסמל ב-Dock.
- ‏**בהיר וכהה**, לפי המערכת או לפי בחירה ידנית.
- ‏**מקלדת קודם כל**. לחצו `?` באפליקציה לרשימה המלאה.

| מקש | פעולה |
| --- | --- |
| ‏`1` `2` `3` | המסכים Now, Pull requests, Insights |
| ‏`Q` | הצגה או הסתרה של התור |
| ‏`/` | חיפוש ב-pull requests, או בלוג הפתוח |
| ‏`J` `K` | השורה הבאה והקודמת |
| ‏`Enter` | פתיחה או סגירה של השורה הנבחרת |
| ‏`L` | פתיחת הלוג של ה-job הראשון בשורה הנבחרת |
| ‏`⌘ ,` | הגדרות |

<a name="set-up"></a>

## הגדרה

עם cluster, זה שלושה צעדים:

1. בדקו את [הדרישות המוקדמות](#before-you-start) למטה (runner controller, SSH, kubeconfig, `gh`).
2. ‏[הריצו](#run) את אפליקציית הדסקטופ או את גרסת הדפדפן.
3. הוסיפו את ה-cluster שלכם ב-**Settings**: מארח ה-SSH שלו ותווית ה-`runs-on` שלכם.

עוד אין לכם runners? בתיקייה [`runner-setup/`](runner-setup/) יש סקריפטים ל-cluster של k3s.

<a name="before-you-start"></a>

### לפני שמתחילים

בכל cluster שתרצו לעקוב אחריו:

1. ‏**Actions Runner Controller** עם לפחות runner scale set אחד
   ([המדריך של GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   ‏Pitwall קורא בעצמו אילו repos ה-scale sets משרתים, כך שאין מה לפרט ידנית.
2. ‏**SSH בלי בקשת סיסמה** מה-Mac שלכם למארח ה-control plane של ה-cluster, עם מפתח (Pitwall
   מתחבר עם `BatchMode`, ולכן לא יכול לענות לבקשות). בדקו עם
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. ‏**קובץ kubeconfig שמשתמש ה-SSH הזה יכול לקרוא.** ‏Pitwall משתמש ב-`$KUBECONFIG`, אחרת ב-`~/.kube/config`,
   ואחרת ב-`/etc/rancher/k3s/k3s.yaml` של k3s. ‏k3s הופך את הקובץ הזה לקריא רק ל-root, אז העתיקו אותו:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   ‏Pitwall רק קורא (`kubectl get`), כך ש-kubeconfig לקריאה בלבד מספיק.
4. ‏*(אופציונלי)* **metrics-server** בשביל CPU וזיכרון בזמן אמת לכל node. ‏k3s כולל אותו.

על ה-Mac שלכם: Node 22+ ו-[GitHub CLI](https://cli.github.com) מחובר
‏(`gh auth login`) עם גישה ל-Actions של ה-repos.

### יעדים

יעד הוא cluster אחד, שמגיעים אליו דרך SSH. מוסיפים, עורכים ומכבים יעדים ב-**Settings**
‏(גלגל השיניים, או `⌘,`):

| שדה | משמעות |
| --- | --- |
| ‏Name | השם שלוח הבקרה נותן לו |
| ‏SSH hosts | כינויים מ-`~/.ssh/config` או שמות מארחים, שנוסים לפי הסדר (למשל קודם הרשת המקומית, אחר כך Tailscale). השתמשו במארח ה-control plane |
| ‏Runner label | תווית ה-`runs-on` שה-workflows שלכם משתמשים בה בשביל ה-runners האלה |
| ‏Bays per node | השאירו על אוטומטי, או קבעו מספר קבוע |

מכונות נוספות באותו cluster מופיעות מעצמן כ-nodes נוספים. ‏cluster נפרד הוא יעד נוסף.

אפליקציית הדסקטופ שומרת את היעדים ב-`~/Library/Application Support/dev.pitwall.desktop/config.json`,
וגרסת הדפדפן ב-`config.json` שליד `server.js` (‏git מתעלם ממנו). ההיסטוריה נשמרת לידו בשם
‏`history.jsonl`.

<a name="run"></a>

## הרצה

**אפליקציית דסקטופ, מקוד המקור (macOS או Linux).** דורשת Node 22+ ו-[Rust](https://rustup.rs).

</div>

```bash
npm install
npm run dev      # הרצה
npm run build    # בניית Pitwall.app בתיקייה src-tauri/target/release/bundle/macos
```

<div dir="rtl">

**אפליקציית דסקטופ, בהורדה.** גרסאות בנויות מתפרסמות ב-
‏[Releases](https://github.com/nirtuttnauer/pitwall/releases), והאפליקציה מתעדכנת משם בעצמה
‏(אתם לוחצים כדי להתקין). גרסת ה-macOS לא עברה notarization של Apple, אז בפעם הראשונה לחצו
עליה בכפתור הימני ובחרו **פתח**, או הריצו
‏`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**בדפדפן.** פעם אחת `npm install`, ואז:

</div>

```bash
npm start
```

<div dir="rtl">

אחר כך פתחו את http://localhost:4377 והוסיפו יעד ב-Settings.

**היסטוריה אחת לשתיהן.** גרסת הדפדפן ואפליקציית הדסקטופ שומרות כל אחת היסטוריה משלה, אלא אם
מגדירים אחרת. כדי לשתף את הקבצים של האפליקציה, הפעילו את השרת כך:
‏`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
הריצו רק אחת מהשתיים בכל פעם על אותה תיקייה.

<a name="troubleshooting"></a>

## פתרון בעיות

לוח הבקרה מציג את השגיאה של כל יעד מתחת לשם שלו. שגיאות נפוצות:

| שגיאה | פתרון |
| ----- | --- |
| ‏`Permission denied (publickey)` או `Host key verification failed` | הריצו `ssh my-pi` פעם אחת ידנית כדי לאשר את מפתח המארח, ובדקו שהמפתח שלכם טעון (`ssh-add -l`). |
| ‏`… can't read /etc/rancher/k3s/k3s.yaml` | העתיקו את ה-kubeconfig ל-`~/.kube/config` (צעד 3 למעלה). |
| השגיאה `No route to host` באפליקציה, בזמן ש-`ssh` עובד בטרמינל | ‏macOS חוסם את הגישה של האפליקציה לרשת המקומית. הפעילו את Pitwall בהגדרות המערכת › פרטיות ואבטחה › רשת מקומית. |
| ‏`No runner scale sets … is Actions Runner Controller installed?` | התקינו ARC ו-scale set, או כוונו את היעד ל-cluster הנכון. |
| יעד עובד אבל לא מציג jobs | תווית ה-runner חייבת להתאים ל-`runs-on` של ה-workflows שלכם, ול-`gh` צריכה להיות גישה ל-repos האלה. |
| אין CPU או זיכרון על ה-nodes | ‏metrics-server לא רץ; כל השאר עדיין עובד. |

## פיתוח Pitwall

</div>

```bash
npm test          # lint, בדיקת טיפוסים, בניית הדף, ואז בדיקות ה-JavaScript וה-Rust
npm run lint      # עיצוב קוד, סדר imports וכללי lint (Biome), בלי לשנות כלום
npm run format    # אותו הדבר, ומתקן מה שאפשר
```

<div dir="rtl">

‏CI מריץ `npm test` על כל push. ‏commit אחד עיצב מחדש את כל הקבצים; כדי ש-`git blame` ימשיך
להצביע על השינוי שכתב כל שורה, אמרו ל-git לדלג עליו:

</div>

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

<div dir="rtl">

בקובץ [CONTRIBUTING.md](CONTRIBUTING.md) יש את כללי היסוד ואת תהליך השחרור.

<details>
<summary><b>איפה כל דבר נמצא</b></summary>

<br>

- התיקייה `src/`: הלוגיקה, ב-JavaScript פשוט עם בדיקות: `poller.js` (משותף לשתי הגרסאות),
  `model.js` (תאים, זמני סיום משוערים, ציר זמן, מדדים), `insights.js`, `history.js` (היסטוריה שמורה),
  `health.js` (המדדים החיוניים של המארחים לאורך זמן), `reasons.js` (למה job נכשל), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (פורמט היעדים ובדיקת התקינות שלהם), `format.js`
- התיקייה `src/ui/`: הממשק (המסכים Now, Pull requests, Insights ו-Settings), ב-React
  וב-TypeScript עם רכיבי shadcn/ui ‏(`src/components/ui/`) ו-Tailwind. ‏`app.tsx`
  הוא המעטפת, לכל חלק מסך יש קובץ משלו, ו-`panel.tsx` הוא החלונית של שורת התפריטים.
  ‏`store.ts` הוא ה-state וכל מה שמשנה אותו, והחלקים שלו נמצאים ב-`store/`
  ‏(`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); ‏`logic.ts` הוא
  הכניסה המוקלדת ל-`src/*.js`, ו-`tauri.ts` הוא הגשר המוקלד לצד של Rust. ‏Vite
  בונה את זה לתוך `dist/`
- הקובץ `pi-snapshot.sh`: מה שרץ על יעד דרך SSH; שתי הגרסאות משתמשות בו
- הקובץ `pi-livelog.sh`: קורא את הלוג של job שרץ מה-pod של ה-runner שלו, בשביל לוגים בזמן אמת
- הקובץ `src/demo.js`: הנתונים הבדיוניים שמאחורי `npm run demo` (ו-`PITWALL_DEMO=1` לאפליקציה)
- התיקייה `runner-setup/`: סקריפטים לצד של ה-runners: ‏Actions Runner Controller על k3s
- התיקייה `.github/workflows/`: ‏`ci.yml` (בדיקות ובנייה על כל push) ו-`release.yml`
  (דחפו תגית `v*` כדי לבנות את האפליקציות וליצור טיוטת release)
- הקובץ `assets/logo.svg`: מקור הלוגו; סמלי האפליקציה ו-`src/icon.png` מיוצאים ממנו
- התיקייה `src-tauri/`: אפליקציית הדסקטופ. ‏Rust חושף רק פקודות מצומצמות ובודק מחדש כל מארח
  וכל שם לפני שהוא מריץ `ssh`; הדף קורא ל-GitHub ישירות. ‏`src/main.rs` מחבר את הכול, והפקודות
  מקובצות לפי קובץ: `ssh.rs` ‏(`pi_snapshot`, `live_log`),
  `github.rs` ‏(`gh_token`, `job_log`), `config.rs` ‏(`load_config`, `save_config`),
  `records.rs` ‏(`log_load`, `log_append`, `log_save`), `tray.rs` ‏(`update_tray`,
  `open_main`, החלונית של שורת התפריטים) ו-`updates.rs` ‏(`check_update`, `install_update`)
- הקובץ `server.js`: גרסת הדפדפן: מריץ את אותו poller, מגיש את `dist/`, ושומר
  יעדים ומריץ פעולות דרך `/api/config` ו-`/api/action` (מתקבלות רק מהדף הזה)

</details>

## רישיון

‏Apache License 2.0. ראו [LICENSE](LICENSE) ו-[NOTICE](NOTICE).

</div>
