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
  <b>हिन्दी</b> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Pitwall का लोगो">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>आपके सेल्फ़-होस्टेड GitHub Actions रनर के लिए पिट वॉल।</b>
</p>

<p align="center">
  अपने Kubernetes रनर पर हर जॉब को चलते हुए देखें: वह किस बे में है, किस स्टेप पर है,<br>
  कब ख़त्म होगा, और उसके पीछे क्या इंतज़ार कर रहा है।<br>
  Raspberry Pi के लिए बनाया गया, और Actions Runner Controller चलाने वाले किसी भी क्लस्टर के साथ काम करता है।
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="macOS और Linux के लिए डेस्कटॉप ऐप">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="या आपके ब्राउज़र में">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="लाइसेंस: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">डेमो आज़माएँ</a> ·
  <a href="#what-you-get">क्या मिलता है</a> ·
  <a href="#set-up">सेटअप</a> ·
  <a href="#run">चलाएँ</a> ·
  <a href="#troubleshooting">समस्या निवारण</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Now स्क्रीन: तीन जॉब अपने-अपने बे में स्टेप की प्रगति और बचे हुए समय के साथ चल रहे हैं, और बगल में कतार">
</picture>

<a name="try-it-in-a-minute"></a>

## एक मिनट में आज़माएँ

क्लस्टर की ज़रूरत नहीं। यह काल्पनिक डेटा पर डैशबोर्ड खोलता है:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

फिर http://localhost:4377 खोलें।

<a name="what-you-get"></a>

## क्या मिलता है

### Now: क्या चल रहा है, और कब ख़त्म होगा

हर नोड अपने **बे** दिखाता है, हर उस जॉब के लिए एक जिसे वह एक साथ चला सकता है; इनकी संख्या
नोड के CPU और रनर पॉड के रिक्वेस्ट से तय होती है। व्यस्त बे में जॉब, उसके स्टेप की एक पट्टी
जो उनकी सामान्य लंबाई के हिसाब से बनी होती है, उस जॉब के आम रन टाइम के आधार पर बचा हुआ समय,
और वह अभी जितना CPU और मेमोरी इस्तेमाल कर रहा है, दिखता है। नीचे, 6 या 24 घंटे की टाइमलाइन
दिखाती है कि हर बे में क्या चला।

**कतार** (`Q` दबाएँ) इंतज़ार कर रही चीज़ों को सबसे पुरानी से शुरू करके दिखाती है, हर पुश के
लिए अनुमानित शुरुआत के समय के साथ। जब कोई नया पुश पुराने की जगह ले लेता है, तो एक बटन से पुराने
रन रद्द हो जाते हैं।

### Pull requests: हर बदलाव की एक पंक्ति

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="Pull requests स्क्रीन: बदलावों की खोजने योग्य सूची उनकी स्थिति के साथ, जिसमें से एक खुला है और उसके रन दिख रहे हैं">
</picture>

हर पुश और पुल रिक्वेस्ट अपने रन और जॉब के साथ, खोजने योग्य और स्थिति के अनुसार फ़िल्टर करने
योग्य। किसी पंक्ति से आप:

- असफल या रद्द हुए जॉब को **दोबारा चला** सकते हैं, या किसी रन को **रद्द** कर सकते हैं, GitHub खोले बिना।
- जहाँ गड़बड़ हुई वहाँ से **लॉग पढ़** सकते हैं। चल रहे जॉब अपना लॉग रनर पॉड से लाइव स्ट्रीम
  करते हैं। उसमें खोजें, और `N` और `P` से एक त्रुटि से दूसरी पर जाएँ।
- किसी पुल रिक्वेस्ट को **फ़ॉलो** कर सकते हैं: वह मेन्यू बार में चला जाता है और उसका रन ख़त्म
  होने पर आपको एक सूचना मिलती है।

### Insights: समय कहाँ जाता है

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="Insights स्क्रीन: दर्ज जॉब, पास रेट, आम इंतज़ार और रन टाइम, और वे विफलताएँ जिन्होंने सबसे ज़्यादा बे समय लिया">
</picture>

नब्बे दिनों का इतिहास, आपकी मशीन पर रखा हुआ:

- **पहले ठीक करें**: वे विफलताएँ जिन्होंने सबसे ज़्यादा बे समय खाया, और जब Pitwall बता सके
  तो हर एक पर विफलता का कारण: *flaky* (उसी कमिट पर पास हुआ था), *broken* (पिछले कमिट पर उसी
  स्टेप पर फ़ेल हुआ था) या *runner starved* (चलते समय होस्ट ओवरलोड था या k3s रीस्टार्ट हुआ)।
- पास रेट, इंतज़ार और रन टाइम **दिन-ब-दिन**।
- सबसे धीमे स्टेप, वे घंटे जब जॉब इंतज़ार करते हैं, और हर जॉब का CPU और मेमोरी उपयोग।

### और भी

- **मेन्यू बार**: एक नज़र में `running · queued`, क्लिक करने पर एक पैनल। विंडो बंद करने पर भी
  Pitwall वहीं रहता है।
- जिस जॉब को आप देख रहे थे उसके ख़त्म होने पर **सूचनाएँ**, और Dock बैज पर कतार की लंबाई।
- **लाइट और डार्क**, आपके सिस्टम के अनुसार या हाथ से चुना हुआ।
- **कीबोर्ड पहले**। पूरी सूची के लिए ऐप में `?` दबाएँ।

| कुंजी | काम |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | कतार दिखाएँ या छिपाएँ |
| `/` | पुल रिक्वेस्ट में खोजें, या खुले लॉग में |
| `J` `K` | अगली और पिछली पंक्ति |
| `Enter` | चुनी हुई पंक्ति खोलें या बंद करें |
| `L` | चुनी हुई पंक्ति के पहले जॉब का लॉग खोलें |
| `⌘ ,` | सेटिंग्स |

<a name="set-up"></a>

## सेटअप

क्लस्टर हो तो तीन कदम:

1. नीचे दी गई [पूर्व-आवश्यकताएँ](#before-you-start) जाँचें (runner controller, SSH, kubeconfig, `gh`)।
2. डेस्कटॉप ऐप या ब्राउज़र वर्शन [चलाएँ](#run)।
3. **Settings** में अपना क्लस्टर जोड़ें: उसका SSH होस्ट और आपका `runs-on` लेबल।

अभी तक रनर नहीं हैं? [`runner-setup/`](runner-setup/) में k3s क्लस्टर के लिए स्क्रिप्ट हैं।

<a name="before-you-start"></a>

### शुरू करने से पहले

हर उस क्लस्टर पर जिसे आप देखना चाहते हैं:

1. कम से कम एक runner scale set के साथ **Actions Runner Controller**
   ([GitHub की गाइड](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller))।
   Pitwall ख़ुद पढ़ लेता है कि scale set किन रिपो के लिए हैं, इसलिए हाथ से कुछ लिखने की ज़रूरत नहीं।
2. आपके Mac से क्लस्टर के कंट्रोल-प्लेन होस्ट तक, की (key) के साथ, **बिना पासवर्ड पूछे SSH**
   (Pitwall `BatchMode` से जुड़ता है, इसलिए वह प्रॉम्प्ट का जवाब नहीं दे सकता)।
   `ssh -o BatchMode=yes my-pi kubectl get nodes` से जाँचें।
3. **ऐसा kubeconfig जिसे वह SSH यूज़र पढ़ सके।** Pitwall `$KUBECONFIG` इस्तेमाल करता है, वरना `~/.kube/config`,
   वरना k3s का `/etc/rancher/k3s/k3s.yaml`। k3s उस फ़ाइल को सिर्फ़ root के पढ़ने लायक बनाता है, इसलिए उसे कॉपी करें:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall सिर्फ़ पढ़ता है (`kubectl get`), इसलिए रीड-ओनली kubeconfig काफ़ी है।
4. *(वैकल्पिक)* हर नोड के लाइव CPU और मेमोरी के लिए **metrics-server**। k3s में यह शामिल है।

आपके Mac पर: Node 22+ और लॉग-इन किया हुआ [GitHub CLI](https://cli.github.com)
(`gh auth login`), जिसके पास रिपो की Actions तक पहुँच हो।

### टारगेट

टारगेट एक क्लस्टर है, जिस तक SSH से पहुँचा जाता है। **Settings** (गियर, या `⌘,`) में टारगेट
जोड़ें, बदलें और बंद करें:

| फ़ील्ड         | मतलब                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Name          | डैशबोर्ड उसे किस नाम से दिखाता है                                         |
| SSH hosts     | `~/.ssh/config` के उपनाम या होस्ट नाम, क्रम से आज़माए जाते हैं (जैसे पहले LAN, फिर Tailscale)। कंट्रोल-प्लेन होस्ट इस्तेमाल करें |
| Runner label  | वह `runs-on` लेबल जो आपके वर्कफ़्लो इन रनर के लिए इस्तेमाल करते हैं           |
| Bays per node | ऑटो पर छोड़ें, या एक तय संख्या रखें                                         |

उसी क्लस्टर की दूसरी मशीनें अपने-आप और नोड के रूप में दिखती हैं। अलग क्लस्टर एक और टारगेट है।

डेस्कटॉप ऐप टारगेट `~/Library/Application Support/dev.pitwall.desktop/config.json` में रखता है;
ब्राउज़र वर्शन `server.js` के बगल में `config.json` में (git इसे अनदेखा करता है)। इतिहास उसी के
बगल में `history.jsonl` के रूप में रखा जाता है।

<a name="run"></a>

## चलाएँ

**डेस्कटॉप ऐप, सोर्स से (macOS या Linux)।** Node 22+ और [Rust](https://rustup.rs) चाहिए।

```bash
npm install
npm run dev      # चलाएँ
npm run build    # src-tauri/target/release/bundle/macos में Pitwall.app बनाएँ
```

**डेस्कटॉप ऐप, डाउनलोड करके।** बिल्ड [Releases](https://github.com/nirtuttnauer/pitwall/releases)
पर प्रकाशित होते हैं, और ऐप वहीं से ख़ुद को अपडेट करता है (इंस्टॉल करने के लिए आप क्लिक करते
हैं)। macOS बिल्ड Apple से नोटराइज़्ड नहीं है, इसलिए पहली बार ऐप पर राइट-क्लिक करके **Open**
चुनें, या `xattr -dr com.apple.quarantine /Applications/Pitwall.app` चलाएँ।

**ब्राउज़र में।** एक बार `npm install`, फिर:

```bash
npm start
```

फिर http://localhost:4377 खोलें और Settings में एक टारगेट जोड़ें।

**दोनों के लिए एक इतिहास।** जब तक अलग से न कहा जाए, ब्राउज़र वर्शन और डेस्कटॉप ऐप अपना-अपना
इतिहास रखते हैं। ऐप की फ़ाइलें साझा करने के लिए सर्वर को इस तरह शुरू करें:
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`।
एक ही फ़ोल्डर पर एक समय में दोनों में से सिर्फ़ एक चलाएँ।

<a name="troubleshooting"></a>

## समस्या निवारण

डैशबोर्ड हर टारगेट की त्रुटि उसके नाम के नीचे दिखाता है। आम त्रुटियाँ:

| त्रुटि | समाधान |
| ----- | --- |
| `Permission denied (publickey)` या `Host key verification failed` | होस्ट की स्वीकार करने के लिए एक बार हाथ से `ssh my-pi` चलाएँ, और जाँचें कि आपकी की लोड है (`ssh-add -l`)। |
| `… can't read /etc/rancher/k3s/k3s.yaml` | kubeconfig को `~/.kube/config` में कॉपी करें (ऊपर कदम 3)। |
| ऐप में `No route to host`, जबकि Terminal में `ssh` काम करता है | macOS ऐप को लोकल नेटवर्क से रोक रहा है। System Settings › Privacy & Security › Local Network में Pitwall चालू करें। |
| `No runner scale sets … is Actions Runner Controller installed?` | ARC और एक scale set इंस्टॉल करें, या टारगेट को सही क्लस्टर की ओर करें। |
| टारगेट काम करता है पर कोई जॉब नहीं दिखता | रनर लेबल आपके वर्कफ़्लो के `runs-on` से मेल खाना चाहिए, और `gh` को उन रिपो तक पहुँच चाहिए। |
| नोड पर CPU या मेमोरी नहीं दिखती | metrics-server नहीं चल रहा; बाकी सब फिर भी काम करता है। |

## Pitwall पर काम करना

```bash
npm test          # lint, टाइप-चेक, पेज बिल्ड, फिर JavaScript और Rust टेस्ट
npm run lint      # फ़ॉर्मेटिंग, import क्रम और lint नियम (Biome), बिना कुछ बदले
npm run format    # वही, और जो ठीक हो सके उसे ठीक करता है
```

CI हर पुश पर `npm test` चलाता है। एक कमिट ने हर फ़ाइल को दोबारा फ़ॉर्मेट किया था; ताकि
`git blame` हर पंक्ति लिखने वाले बदलाव की ओर इशारा करता रहे, git से उसे छोड़ने को कहें:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) में बुनियादी नियम और रिलीज़ करने का तरीका है।

<details>
<summary><b>कौन-सी चीज़ कहाँ है</b></summary>

<br>

- `src/` — लॉजिक, टेस्ट के साथ सादा JavaScript: `poller.js` (दोनों वर्शन में साझा),
  `model.js` (बे, ETA, टाइमलाइन, मेट्रिक्स), `insights.js`, `history.js` (सहेजा गया इतिहास),
  `health.js` (समय के साथ होस्ट की सेहत), `reasons.js` (जॉब क्यों फ़ेल हुआ), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (टारगेट का फ़ॉर्मेट और वैलिडेशन), `format.js`
- `src/ui/` — इंटरफ़ेस (Now, Pull requests, Insights और Settings स्क्रीन), React
  और TypeScript में, shadcn/ui कंपोनेंट (`src/components/ui/`) और Tailwind के साथ। `app.tsx`
  ढाँचा है, हर स्क्रीन हिस्से की अपनी फ़ाइल है, और `panel.tsx` मेन्यू बार पैनल है।
  `store.ts` स्टेट और उसे बदलने वाली हर चीज़ है, जिसके हिस्से `store/` में हैं
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts`
  `src/*.js` का टाइप्ड दरवाज़ा है, और `tauri.ts` Rust हिस्से तक टाइप्ड पुल। Vite
  इसे `dist/` में बिल्ड करता है
- `pi-snapshot.sh` — जो SSH के ज़रिए टारगेट पर चलता है; दोनों वर्शन इसे इस्तेमाल करते हैं
- `pi-livelog.sh` — लाइव लॉग के लिए, चल रहे जॉब का लॉग उसके रनर पॉड से पढ़ता है
- `src/demo.js` — `npm run demo` के पीछे का काल्पनिक डेटा (और ऐप के लिए `PITWALL_DEMO=1`)
- `runner-setup/` — रनर की तरफ़ की स्क्रिप्ट: k3s पर Actions Runner Controller
- `.github/workflows/` — `ci.yml` (हर पुश पर टेस्ट और एक बिल्ड) और `release.yml`
  (ऐप बिल्ड करने और रिलीज़ का ड्राफ़्ट बनाने के लिए `v*` टैग पुश करें)
- `assets/logo.svg` — लोगो का सोर्स; ऐप आइकन और `src/icon.png` इसी से एक्सपोर्ट होते हैं
- `src-tauri/` — डेस्कटॉप ऐप। Rust सिर्फ़ सीमित कमांड खोलता है और `ssh` चलाने से पहले हर होस्ट
  और नाम को दोबारा जाँचता है; पेज GitHub को सीधे कॉल करता है। `src/main.rs` सब कुछ जोड़ता है,
  और कमांड फ़ाइल के हिसाब से बँटी हैं: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, मेन्यू बार पैनल) और `updates.rs` (`check_update`, `install_update`)
- `server.js` — ब्राउज़र वर्शन: वही poller चलाता है, `dist/` सर्व करता है, और `/api/config` और
  `/api/action` के ज़रिए टारगेट सहेजता और एक्शन चलाता है (सिर्फ़ इसी पेज से स्वीकार किए जाते हैं)

</details>

## लाइसेंस

Apache License 2.0। [LICENSE](LICENSE) और [NOTICE](NOTICE) देखें।
