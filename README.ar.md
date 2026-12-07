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
  <b>العربية</b> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="شعار Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center" dir="rtl">
  <b>منصة القيادة في حارة الصيانة لمشغّلات GitHub Actions التي تستضيفها بنفسك.</b>
</p>

<p align="center" dir="rtl">
  شاهد كل مهمة على مشغّلات Kubernetes الخاصة بك أثناء تشغيلها: في أي حجيرة هي، وفي أي خطوة،<br>
  ومتى ستنتهي، وما الذي ينتظر خلفها.<br>
  صُمّم لجهاز Raspberry Pi، ويعمل مع أي عنقود يشغّل Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="تطبيق سطح مكتب لنظامي macOS وLinux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="أو في متصفحك">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="الترخيص: Apache 2.0">
</p>

<p align="center" dir="rtl">
  <a href="#try-it-in-a-minute">جرّب العرض التوضيحي</a> ·
  <a href="#what-you-get">ما الذي تحصل عليه</a> ·
  <a href="#set-up">الإعداد</a> ·
  <a href="#run">التشغيل</a> ·
  <a href="#troubleshooting">حل المشكلات</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="شاشة Now: ثلاث مهام تعمل في حجيراتها مع تقدّم الخطوات والوقت المتبقي، وبجانبها قائمة الانتظار">
</picture>
<div dir="rtl">


<a name="try-it-in-a-minute"></a>

## جرّبه في دقيقة

لا حاجة إلى عنقود. يفتح هذا لوحة المعلومات على بيانات وهمية:

</div>

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

<div dir="rtl">

ثم افتح http://localhost:4377.

<a name="what-you-get"></a>

## ما الذي تحصل عليه

### شاشة Now: ما الذي يعمل، ومتى ينتهي

تعرض كل عقدة **حجيراتها**، حجيرة لكل مهمة يمكنها تشغيلها في الوقت نفسه، ويُحسب عددها من وحدة
المعالجة في العقدة ومن طلب حاوية المشغّل. تعرض الحجيرة المشغولة المهمة، وشريطًا لخطواتها مرسومة
بأطوالها المعتادة، والوقت المتبقي بناءً على المدة النموذجية لتلك المهمة، ووحدة المعالجة والذاكرة
اللتين تستخدمهما الآن. وفي الأسفل، يعرض خط زمني لمدة 6 أو 24 ساعة ما الذي عمل في كل حجيرة.

تسرد **قائمة الانتظار** (اضغط `Q`) ما ينتظر، من الأقدم إلى الأحدث، مع وقت بدء تقديري لكل دفعة.
وعندما تحلّ دفعة أحدث محل دفعة أقدم، يلغي زر واحد عمليات التشغيل القديمة.

### شاشة Pull requests: صف واحد لكل تغيير

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="شاشة Pull requests: قائمة تغييرات قابلة للبحث مع حالتها، وأحدها مفتوح يعرض عمليات تشغيله">
</picture>

كل دفعة وكل طلب سحب مع عمليات تشغيله ومهامه، قابلة للبحث والتصفية حسب الحالة.
من أي صف يمكنك أن:

- ‏**تعيد تشغيل** مهمة فشلت أو أُلغيت، أو **تلغي** عملية تشغيل، دون فتح GitHub.
- ‏**تقرأ السجل** بدءًا من الموضع الذي حدث فيه الخطأ. تبثّ المهام الجارية سجلّها مباشرة من حاوية
  المشغّل. ابحث فيه وتنقّل بين الأخطاء باستخدام `N` و`P`.
- ‏**تتابع** طلب سحب: ينتقل إلى شريط القوائم وتتلقى إشعارًا واحدًا عند انتهاء تشغيله.

### شاشة Insights: أين يذهب الوقت

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="شاشة Insights: المهام المسجّلة، ونسبة النجاح، ومدة الانتظار والتشغيل النموذجية، وحالات الفشل التي استهلكت أكبر وقت من الحجيرات">
</picture>

تسعون يومًا من السجل، محفوظة على جهازك:

- ‏**أصلح أولًا**: حالات الفشل التي استهلكت أكبر وقت من الحجيرات، وكل منها موسوم بسبب الفشل حين
  يستطيع Pitwall معرفته: *flaky* (نجحت على الإيداع نفسه)، أو *broken* (فشلت في الخطوة نفسها على
  الإيداع السابق)، أو *runner starved* (كان المضيف محمّلًا فوق طاقته أو أُعيد تشغيل k3s أثناء التشغيل).
- نسبة النجاح ومدة الانتظار والتشغيل **يومًا بيوم**.
- أبطأ الخطوات، والساعات التي تنتظر فيها المهام، ووحدة المعالجة والذاكرة التي تستخدمها كل مهمة.

### وعلى الأطراف

- ‏**شريط القوائم**: `running · queued` بنظرة واحدة، مع لوحة عند النقر. إغلاق النافذة يُبقي
  Pitwall هناك.
- ‏**إشعارات** عندما تنتهي مهمة كنت تتابعها، وطول قائمة الانتظار على شارة Dock.
- ‏**فاتح وداكن**، حسب نظامك أو يدويًا.
- ‏**لوحة المفاتيح أولًا**. اضغط `?` في التطبيق لعرض القائمة الكاملة.

| المفتاح | الوظيفة |
| --- | --- |
| ‏`1` `2` `3` | الشاشات Now وPull requests وInsights |
| ‏`Q` | إظهار قائمة الانتظار أو إخفاؤها |
| ‏`/` | البحث في طلبات السحب، أو في السجل المفتوح |
| ‏`J` `K` | الصف التالي والسابق |
| ‏`Enter` | فتح الصف المحدد أو إغلاقه |
| ‏`L` | فتح سجل أول مهمة في الصف المحدد |
| ‏`⌘ ,` | الإعدادات |

<a name="set-up"></a>

## الإعداد

مع عنقود، الأمر ثلاث خطوات:

1. تحقّق من [المتطلبات المسبقة](#before-you-start) أدناه (runner controller وSSH وkubeconfig و`gh`).
2. ‏[شغّل](#run) تطبيق سطح المكتب أو نسخة المتصفح.
3. أضف عنقودك في **Settings**: مضيف SSH الخاص به ووسم `runs-on` الخاص بك.

ليس لديك مشغّلات بعد؟ يحتوي [`runner-setup/`](runner-setup/) على السكربتات اللازمة لعنقود k3s.

<a name="before-you-start"></a>

### قبل أن تبدأ

على كل عنقود تريد مراقبته:

1. ‏**Actions Runner Controller** مع مجموعة مشغّلات قابلة للتوسع (runner scale set) واحدة على الأقل
   ([دليل GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   يقرأ Pitwall المستودعات التي تخدمها هذه المجموعات، فلا شيء تحتاج إلى سرده يدويًا.
2. ‏**اتصال SSH دون طلب كلمة مرور** من جهاز Mac إلى مضيف طبقة التحكم في العنقود، باستخدام مفتاح
   (يتصل Pitwall بوضع `BatchMode`، لذا لا يمكنه الرد على الطلبات). تحقّق بالأمر
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. ‏**ملف kubeconfig يستطيع مستخدم SSH هذا قراءته.** يستخدم Pitwall المتغير `$KUBECONFIG`، وإلا `~/.kube/config`،
   وإلا الملف `/etc/rancher/k3s/k3s.yaml` الخاص بـ k3s. يجعل k3s هذا الملف مقروءًا للمستخدم root فقط، لذا انسخه:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   لا يقوم Pitwall إلا بالقراءة (`kubectl get`)، لذا يكفي ملف kubeconfig للقراءة فقط.
4. ‏*(اختياري)* ‏**metrics-server** لعرض وحدة المعالجة والذاكرة لكل عقدة مباشرة. يتضمنه k3s.

على جهاز Mac: الإصدار 22 أو أحدث من Node، و[GitHub CLI](https://cli.github.com) مسجّل الدخول
‏(`gh auth login`) مع صلاحية الوصول إلى Actions في المستودعات.

### الأهداف

الهدف هو عنقود واحد يُوصل إليه عبر SSH. أضف الأهداف وعدّلها وأوقفها في **Settings** (الترس، أو `⌘,`):

| الحقل | المعنى |
| --- | --- |
| ‏Name | الاسم الذي تعرضه لوحة المعلومات |
| ‏SSH hosts | أسماء مستعارة من `~/.ssh/config` أو أسماء مضيفين، تُجرَّب بالترتيب (مثلًا الشبكة المحلية أولًا ثم Tailscale). استخدم مضيف طبقة التحكم |
| ‏Runner label | وسم `runs-on` الذي تستخدمه سير العمل لهذه المشغّلات |
| ‏Bays per node | اتركه تلقائيًا، أو حدّد عددًا ثابتًا |

تظهر الأجهزة الأخرى في العنقود نفسه تلقائيًا كعقد إضافية. والعنقود المنفصل هدف آخر.

يحفظ تطبيق سطح المكتب الأهداف في `~/Library/Application Support/dev.pitwall.desktop/config.json`،
وتحفظها نسخة المتصفح في `config.json` بجوار `server.js` (يتجاهله git). ويُحفظ السجل بجواره باسم
‏`history.jsonl`.

<a name="run"></a>

## التشغيل

**تطبيق سطح المكتب، من الشيفرة المصدرية (macOS أو Linux).** يحتاج إلى Node 22+ و[Rust](https://rustup.rs).

</div>

```bash
npm install
npm run dev      # تشغيله
npm run build    # إنشاء Pitwall.app في src-tauri/target/release/bundle/macos
```

<div dir="rtl">

**تطبيق سطح المكتب، بالتنزيل.** تُنشر الإصدارات على
‏[Releases](https://github.com/nirtuttnauer/pitwall/releases)، ويحدّث التطبيق نفسه من هناك (أنت
تنقر للتثبيت). نسخة macOS غير موثّقة من Apple، لذا في المرة الأولى انقر على التطبيق بالزر الأيمن
واختر **فتح**، أو شغّل `xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**في المتصفح.** نفّذ `npm install` مرة واحدة، ثم:

</div>

```bash
npm start
```

<div dir="rtl">

ثم افتح http://localhost:4377 وأضف هدفًا في Settings.

**سجل واحد للنسختين.** تحتفظ نسخة المتصفح وتطبيق سطح المكتب كلٌّ بسجلّه الخاص ما لم يُطلب غير
ذلك. لمشاركة ملفات التطبيق، شغّل الخادم بالأمر
‏`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
شغّل واحدة فقط من النسختين في كل مرة على المجلد نفسه.

<a name="troubleshooting"></a>

## حل المشكلات

تعرض لوحة المعلومات خطأ كل هدف تحت اسمه. الأخطاء الشائعة:

| الخطأ | الحل |
| ----- | --- |
| ‏`Permission denied (publickey)` أو `Host key verification failed` | شغّل `ssh my-pi` مرة واحدة يدويًا لقبول مفتاح المضيف، وتحقّق من أن مفتاحك محمّل (`ssh-add -l`). |
| ‏`… can't read /etc/rancher/k3s/k3s.yaml` | انسخ kubeconfig إلى `~/.kube/config` (الخطوة 3 أعلاه). |
| يظهر `No route to host` في التطبيق بينما يعمل `ssh` في الطرفية | يمنع macOS التطبيق من الوصول إلى الشبكة المحلية. فعّل Pitwall في إعدادات النظام › الخصوصية والأمن › الشبكة المحلية. |
| ‏`No runner scale sets … is Actions Runner Controller installed?` | ثبّت ARC ومجموعة مشغّلات، أو وجّه الهدف إلى العنقود الصحيح. |
| الهدف يعمل لكنه لا يعرض أي مهام | يجب أن يطابق وسم المشغّل قيمة `runs-on` في سير العمل، ويحتاج `gh` إلى صلاحية الوصول إلى تلك المستودعات. |
| لا تظهر وحدة المعالجة أو الذاكرة على العقد | ‏metrics-server لا يعمل؛ كل شيء آخر يبقى عاملًا. |

## العمل على Pitwall

</div>

```bash
npm test          # فحص الشيفرة، والتحقق من الأنواع، وبناء الصفحة، ثم اختبارات JavaScript وRust
npm run lint      # التنسيق وترتيب الاستيراد وقواعد الفحص (Biome)، دون تغيير أي شيء
npm run format    # الأمر نفسه، مع إصلاح ما يمكن إصلاحه
```

<div dir="rtl">

يشغّل CI الأمر `npm test` عند كل دفعة. أعاد إيداعٌ واحد تنسيق كل الملفات؛ ولكي يظل `git blame`
يشير إلى التغيير الذي كتب كل سطر، اطلب من git تخطّيه:

</div>

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

<div dir="rtl">

يحتوي [CONTRIBUTING.md](CONTRIBUTING.md) على القواعد الأساسية وطريقة إصدار نسخة جديدة.

<details>
<summary><b>أين يوجد كل شيء</b></summary>

<br>

- المجلد `src/`: المنطق، بلغة JavaScript بسيطة مع اختبارات: `poller.js` (مشترك بين النسختين)،
  `model.js` (الحجيرات، وأوقات الانتهاء المتوقعة، والخط الزمني، والمقاييس)، `insights.js`، `history.js` (السجل المحفوظ)،
  `health.js` (المؤشرات الحيوية للمضيفين عبر الزمن)، `reasons.js` (سبب فشل المهمة)، `whatif.js`،
  `actions.js`، `log.js`، `livelog.js`، `config.js` (صيغة الأهداف والتحقق منها)، `format.js`
- المجلد `src/ui/`: الواجهة (شاشات Now وPull requests وInsights وSettings)، بلغتي React
  وTypeScript مع مكونات shadcn/ui ‏(`src/components/ui/`) وTailwind. الملف `app.tsx`
  هو الهيكل الخارجي، ولكل جزء من الشاشة ملفه الخاص، و`panel.tsx` هو لوحة شريط القوائم.
  الملف `store.ts` هو الحالة وكل ما يغيّرها، وأجزاؤه في `store/`
  ‏(`state`، `source`، `view`، `actions`، `chrome`، `notify`، `updates`)؛ و`logic.ts` هو
  البوابة المحددة الأنواع إلى `src/*.js`، و`tauri.ts` هو الجسر المحدد الأنواع إلى جانب Rust. ويبني
  Vite ذلك في `dist/`
- الملف `pi-snapshot.sh`: ما يعمل على الهدف عبر SSH؛ تستخدمه النسختان
- الملف `pi-livelog.sh`: يقرأ سجل مهمة جارية من حاوية مشغّلها، للسجلات المباشرة
- الملف `src/demo.js`: البيانات الوهمية خلف `npm run demo` (و`PITWALL_DEMO=1` للتطبيق)
- المجلد `runner-setup/`: سكربتات جانب المشغّلات: Actions Runner Controller على k3s
- المجلد `.github/workflows/`: ‏`ci.yml` (اختبارات وبناء عند كل دفعة) و`release.yml`
  (ادفع وسمًا `v*` لبناء التطبيقات وإنشاء مسودة إصدار)
- الملف `assets/logo.svg`: مصدر الشعار؛ تُصدَّر منه أيقونات التطبيق و`src/icon.png`
- المجلد `src-tauri/`: تطبيق سطح المكتب. لا يكشف Rust إلا أوامر ضيقة النطاق، ويعيد التحقق من كل
  مضيف واسم قبل تشغيل `ssh`؛ وتتصل الصفحة بـ GitHub مباشرة. الملف `src/main.rs` يربط الأجزاء،
  والأوامر مجمّعة حسب الملف: `ssh.rs` ‏(`pi_snapshot`، `live_log`)،
  `github.rs` ‏(`gh_token`، `job_log`)، `config.rs` ‏(`load_config`، `save_config`)،
  `records.rs` ‏(`log_load`، `log_append`، `log_save`)، `tray.rs` ‏(`update_tray`،
  `open_main`، لوحة شريط القوائم) و`updates.rs` ‏(`check_update`، `install_update`)
- الملف `server.js`: نسخة المتصفح: يشغّل الـ poller نفسه، ويقدّم `dist/`، ويحفظ الأهداف وينفّذ
  الإجراءات عبر `/api/config` و`/api/action` (تُقبل من هذه الصفحة فقط)

</details>

## الترخيص

‏Apache License 2.0. راجع [LICENSE](LICENSE) و[NOTICE](NOTICE).

</div>
