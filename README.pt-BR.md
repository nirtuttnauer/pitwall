<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <b>Português</b> ·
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
  <img src="assets/logo.svg" width="112" alt="Logo do Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>O muro dos boxes para os seus runners auto-hospedados do GitHub Actions.</b>
</p>

<p align="center">
  Veja cada job nos seus próprios runners Kubernetes enquanto ele roda: em qual box está, em qual etapa<br>
  está, quando vai terminar e o que está esperando atrás dele.<br>
  Feito para um Raspberry Pi, funciona com qualquer cluster que rode o Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="App desktop para macOS e Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Ou no seu navegador">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Licença: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Experimente a demo</a> ·
  <a href="#what-you-get">O que você ganha</a> ·
  <a href="#set-up">Configuração</a> ·
  <a href="#run">Executar</a> ·
  <a href="#troubleshooting">Solução de problemas</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="A tela Now: três jobs rodando em seus boxes com o progresso das etapas e o tempo restante, e a fila ao lado">
</picture>

<a name="try-it-in-a-minute"></a>

## Experimente em um minuto

Não precisa de cluster. Isto abre o painel com dados fictícios:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Depois abra http://localhost:4377.

<a name="what-you-get"></a>

## O que você ganha

### Now: o que está rodando e quando termina

Cada nó mostra seus **boxes**, um para cada job que ele consegue rodar ao mesmo tempo, calculados a
partir da CPU do nó e da requisição do pod do runner. Um box ocupado mostra o job, uma barra com
suas etapas desenhadas na duração habitual, o tempo restante com base na duração típica daquele job
e a CPU e a memória que ele está usando agora. Abaixo, uma linha do tempo de 6 ou 24 horas mostra o
que rodou em cada box.

A **fila** (tecla `Q`) lista o que está esperando, do mais antigo para o mais novo, com um início
estimado para cada push. Quando um push mais novo substitui um mais antigo, um único botão cancela
as execuções desatualizadas.

### Pull requests: uma linha por mudança

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="A tela Pull requests: uma lista pesquisável de mudanças com seu estado, uma delas aberta mostrando suas execuções">
</picture>

Cada push e pull request com suas execuções e jobs, pesquisável e filtrável por estado.
A partir de uma linha você pode:

- **Reexecutar** um job que falhou ou foi cancelado, ou **cancelar** uma execução, sem abrir o GitHub.
- **Ler o log** a partir de onde deu errado. Jobs em execução transmitem o deles ao vivo a partir
  do pod do runner. Pesquise nele e pule entre erros com `N` e `P`.
- **Seguir** um pull request: ele vai para a barra de menus e você recebe uma única notificação
  quando a execução termina.

### Insights: para onde vai o tempo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="A tela Insights: jobs registrados, taxa de sucesso, espera e duração típicas, e as falhas que mais custaram tempo de box">
</picture>

Noventa dias de histórico, guardados na sua máquina:

- **Corrigir primeiro**: as falhas que mais consumiram tempo de box, cada uma marcada com o motivo
  da falha quando o Pitwall consegue descobrir: *flaky* (passou no mesmo commit), *broken* (falhou
  na mesma etapa no commit anterior) ou *runner starved* (o host estava sobrecarregado ou o k3s
  reiniciou durante a execução).
- Taxa de sucesso, tempo de espera e de execução **dia a dia**.
- As etapas mais lentas, os horários em que os jobs esperam, e a CPU e a memória que cada job usa.

### E nos detalhes

- **Barra de menus**: `running · queued` num relance, com um painel ao clicar. Fechar a janela
  mantém o Pitwall lá.
- **Notificações** quando um job que você acompanhava termina, e o tamanho da fila no ícone do Dock.
- **Claro e escuro**, seguindo o sistema ou escolhido manualmente.
- **Teclado em primeiro lugar**. Pressione `?` no app para ver a lista completa.

| Tecla | Faz |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Mostrar ou ocultar a fila |
| `/` | Pesquisar pull requests, ou o log aberto |
| `J` `K` | Próxima e anterior linha |
| `Enter` | Abrir ou fechar a linha selecionada |
| `L` | Abrir o log do primeiro job da linha selecionada |
| `⌘ ,` | Configurações |

<a name="set-up"></a>

## Configuração

Com um cluster, são três passos:

1. Confira os [pré-requisitos](#before-you-start) abaixo (runner controller, SSH, kubeconfig, `gh`).
2. [Execute](#run) o app desktop ou a versão para navegador.
3. Adicione seu cluster em **Settings**: o host SSH e o seu label `runs-on`.

Ainda não tem runners? [`runner-setup/`](runner-setup/) tem os scripts para um cluster k3s.

<a name="before-you-start"></a>

### Antes de começar

Em cada cluster que você quer acompanhar:

1. **Actions Runner Controller** com pelo menos um runner scale set
   ([guia do GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   O Pitwall lê quais repositórios os scale sets atendem, então não há nada para listar à mão.
2. **SSH sem pedido de senha** do seu Mac para o host do plano de controle do cluster, usando uma
   chave (o Pitwall conecta com `BatchMode`, então não consegue responder a prompts). Verifique com
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Um kubeconfig que esse usuário SSH consiga ler.** O Pitwall usa `$KUBECONFIG`, senão `~/.kube/config`,
   senão o `/etc/rancher/k3s/k3s.yaml` do k3s. O k3s deixa esse arquivo legível só pelo root, então copie-o:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   O Pitwall só lê (`kubectl get`), então um kubeconfig somente leitura é suficiente.
4. *(Opcional)* **metrics-server** para CPU e memória ao vivo por nó. O k3s já inclui.

No seu Mac: Node 22+ e o [GitHub CLI](https://cli.github.com) autenticado
(`gh auth login`) com acesso às Actions dos repositórios.

### Alvos

Um alvo é um cluster, acessado por SSH. Adicione, edite e desative alvos em
**Settings** (a engrenagem, ou `⌘,`):

| Campo         | Significado                                                             |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Como o painel o chama                                                   |
| SSH hosts     | Aliases do `~/.ssh/config` ou nomes de host, tentados em ordem (por exemplo, primeiro a LAN, depois o Tailscale). Use o host do plano de controle |
| Runner label  | O label `runs-on` que seus workflows usam para esses runners            |
| Bays per node | Deixe no automático, ou defina um número fixo                           |

Outras máquinas do mesmo cluster aparecem sozinhas como mais nós. Um cluster separado é outro alvo.

O app desktop guarda os alvos em `~/Library/Application Support/dev.pitwall.desktop/config.json`;
a versão para navegador, em `config.json` ao lado do `server.js` (ignorado pelo git). O histórico
fica ao lado, como `history.jsonl`.

<a name="run"></a>

## Executar

**App desktop, a partir do código-fonte (macOS ou Linux).** Requer Node 22+ e [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # executar
npm run build    # gerar o Pitwall.app em src-tauri/target/release/bundle/macos
```

**App desktop, baixado.** Os builds são publicados em
[Releases](https://github.com/nirtuttnauer/pitwall/releases), e o app se atualiza sozinho a partir
de lá (você clica para instalar). O build para macOS não é notarizado pela Apple, então na primeira
vez clique com o botão direito no app e escolha **Abrir**, ou execute
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**No navegador.** `npm install` uma vez, depois:

```bash
npm start
```

Depois abra http://localhost:4377 e adicione um alvo em Settings.

**Um único histórico para os dois.** A versão para navegador e o app desktop mantêm cada um o seu
próprio histórico, a menos que se diga o contrário. Para compartilhar os arquivos do app, inicie o
servidor com
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Rode só um dos dois por vez na mesma pasta.

<a name="troubleshooting"></a>

## Solução de problemas

O painel mostra o erro de cada alvo abaixo do nome dele. Os mais comuns:

| Erro | Solução |
| ----- | --- |
| `Permission denied (publickey)` ou `Host key verification failed` | Rode `ssh my-pi` uma vez manualmente para aceitar a chave do host e confira se sua chave está carregada (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copie o kubeconfig para `~/.kube/config` (passo 3 acima). |
| `No route to host` no app, enquanto `ssh` funciona no Terminal | O macOS está bloqueando o acesso do app à rede local. Ative o Pitwall em Ajustes do Sistema › Privacidade e Segurança › Rede Local. |
| `No runner scale sets … is Actions Runner Controller installed?` | Instale o ARC e um scale set, ou aponte o alvo para o cluster certo. |
| Um alvo funciona mas não mostra jobs | O label do runner precisa bater com o `runs-on` dos seus workflows, e o `gh` precisa de acesso a esses repositórios. |
| Sem CPU ou memória nos nós | O metrics-server não está rodando; todo o resto continua funcionando. |

## Trabalhando no Pitwall

```bash
npm test          # lint, verificação de tipos, build da página, depois os testes de JavaScript e Rust
npm run lint      # formatação, ordem dos imports e regras de lint (Biome), sem mudar nada
npm run format    # o mesmo, corrigindo o que for possível
```

A CI roda `npm test` a cada push. Um commit reformatou todos os arquivos; para que o `git blame`
continue apontando para a mudança que escreveu cada linha, diga ao git para ignorá-lo:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) tem as regras básicas e como publicar uma versão.

<details>
<summary><b>Onde fica cada coisa</b></summary>

<br>

- `src/` — a lógica, em JavaScript puro com testes: `poller.js` (compartilhado pelas duas versões),
  `model.js` (boxes, ETAs, linha do tempo, métricas), `insights.js`, `history.js` (histórico armazenado),
  `health.js` (os sinais vitais dos hosts ao longo do tempo), `reasons.js` (por que um job falhou), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (formato e validação dos alvos), `format.js`
- `src/ui/` — a interface (telas Now, Pull requests, Insights e Settings), em React
  e TypeScript com componentes shadcn/ui (`src/components/ui/`) e Tailwind. `app.tsx`
  é a casca, cada parte de tela tem seu próprio arquivo, e `panel.tsx` é o painel da barra de menus.
  `store.ts` é o estado e tudo o que o altera, com suas partes em `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` é a
  porta tipada para `src/*.js`, e `tauri.ts` a ponte tipada para o lado Rust. O Vite
  compila tudo em `dist/`
- `pi-snapshot.sh` — o que roda em um alvo via SSH; usado pelas duas versões
- `pi-livelog.sh` — lê o log de um job em execução a partir do pod do runner, para logs ao vivo
- `src/demo.js` — os dados fictícios por trás do `npm run demo` (e `PITWALL_DEMO=1` para o app)
- `runner-setup/` — scripts para o lado dos runners: Actions Runner Controller no k3s
- `.github/workflows/` — `ci.yml` (testes e um build a cada push) e `release.yml`
  (faça push de uma tag `v*` para compilar os apps e criar um rascunho de release)
- `assets/logo.svg` — o arquivo-fonte do logo; os ícones do app e `src/icon.png` são exportados dele
- `src-tauri/` — o app desktop. O Rust expõe apenas comandos restritos e verifica de novo cada
  host e nome antes de rodar `ssh`; a página chama o GitHub diretamente. `src/main.rs` é a
  fiação, e os comandos são agrupados por arquivo: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, o painel da barra de menus) e `updates.rs` (`check_update`, `install_update`)
- `server.js` — a versão para navegador: roda o mesmo poller, serve `dist/`, e salva
  alvos e executa ações por meio de `/api/config` e `/api/action` (aceitas somente a partir
  desta página)

</details>

## Licença

Apache License 2.0. Veja [LICENSE](LICENSE) e [NOTICE](NOTICE).
