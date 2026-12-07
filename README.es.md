<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <b>Español</b> ·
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
  <img src="assets/logo.svg" width="112" alt="Logo de Pitwall">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>El muro de boxes para tus runners autoalojados de GitHub Actions.</b>
</p>

<p align="center">
  Mira cada job en tus propios runners de Kubernetes mientras se ejecuta: en qué box está, en qué paso<br>
  va, cuándo terminará y qué espera detrás.<br>
  Pensado para una Raspberry Pi, funciona con cualquier clúster que use Actions Runner Controller.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux-desktop%20app-e38d17" alt="App de escritorio para macOS y Linux">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="O en tu navegador">
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="Licencia: Apache 2.0">
</p>

<p align="center">
  <a href="#try-it-in-a-minute">Prueba la demo</a> ·
  <a href="#what-you-get">Qué incluye</a> ·
  <a href="#set-up">Configuración</a> ·
  <a href="#run">Ejecutar</a> ·
  <a href="#troubleshooting">Solución de problemas</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="La pantalla Now: tres jobs ejecutándose en sus boxes con el progreso por pasos y el tiempo restante, y la cola al lado">
</picture>

<a name="try-it-in-a-minute"></a>

## Pruébalo en un minuto

No necesitas un clúster. Esto abre el panel con datos ficticios:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Después abre http://localhost:4377.

<a name="what-you-get"></a>

## Qué incluye

### Now: qué se está ejecutando y cuándo termina

Cada nodo muestra sus **boxes**, uno por cada job que puede ejecutar a la vez, calculados a partir
de la CPU del nodo y de lo que solicita el pod del runner. Un box ocupado muestra el job, una barra
con sus pasos dibujados según su duración habitual, el tiempo restante según la duración típica de
ese job, y la CPU y la memoria que usa en este momento. Debajo, una línea de tiempo de 6 o 24 horas
muestra qué se ejecutó en cada box.

La **cola** (pulsa `Q`) lista lo que está esperando, de más antiguo a más reciente, con un inicio
estimado para cada push. Cuando un push más reciente sustituye a uno anterior, un solo botón cancela
las ejecuciones obsoletas.

### Pull requests: una fila por cambio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="La pantalla Pull requests: una lista de cambios con búsqueda y su estado, con uno abierto que muestra sus ejecuciones">
</picture>

Cada push y pull request con sus ejecuciones y jobs, con búsqueda y filtro por estado.
Desde una fila puedes:

- **Volver a ejecutar** un job fallido o cancelado, o **cancelar** una ejecución, sin abrir GitHub.
- **Leer el log** desde donde algo salió mal. Los jobs en curso transmiten el suyo en directo desde
  el pod del runner. Busca en él y salta entre errores con `N` y `P`.
- **Seguir** una pull request: pasa a la barra de menús y recibes una sola notificación cuando
  termina su ejecución.

### Insights: en qué se va el tiempo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="La pantalla Insights: jobs registrados, tasa de éxito, espera y duración típicas, y los fallos que más tiempo de box costaron">
</picture>

Noventa días de historial, guardados en tu máquina:

- **Arreglar primero**: los fallos que más tiempo de box consumieron, cada uno etiquetado con el
  motivo del fallo cuando Pitwall puede saberlo: *flaky* (pasó con el mismo commit), *broken*
  (falló en el mismo paso en el commit anterior) o *runner starved* (el host estaba sobrecargado o
  k3s se reinició mientras se ejecutaba).
- Tasa de éxito, tiempo de espera y de ejecución **día a día**.
- Los pasos más lentos, las horas en que los jobs esperan, y la CPU y la memoria que usa cada job.

### Y alrededor

- **Barra de menús**: `running · queued` de un vistazo, con un panel al hacer clic. Cerrar la
  ventana mantiene Pitwall ahí.
- **Notificaciones** cuando termina un job que estabas siguiendo, y la longitud de la cola en el
  icono del Dock.
- **Claro y oscuro**, según tu sistema o elegido a mano.
- **Primero el teclado**. Pulsa `?` en la app para ver la lista completa.

| Tecla | Hace |
| --- | --- |
| `1` `2` `3` | Now, Pull requests, Insights |
| `Q` | Mostrar u ocultar la cola |
| `/` | Buscar pull requests, o en el log abierto |
| `J` `K` | Fila siguiente y anterior |
| `Enter` | Abrir o cerrar la fila seleccionada |
| `L` | Abrir el log del primer job de la fila seleccionada |
| `⌘ ,` | Ajustes |

<a name="set-up"></a>

## Configuración

Con un clúster, son tres pasos:

1. Revisa los [requisitos previos](#before-you-start) más abajo (runner controller, SSH, kubeconfig, `gh`).
2. [Ejecuta](#run) la app de escritorio o la versión para navegador.
3. Añade tu clúster en **Settings**: su host SSH y tu etiqueta `runs-on`.

¿Aún no tienes runners? [`runner-setup/`](runner-setup/) tiene los scripts para un clúster k3s.

<a name="before-you-start"></a>

### Antes de empezar

En cada clúster que quieras vigilar:

1. **Actions Runner Controller** con al menos un runner scale set
   ([guía de GitHub](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall lee a qué repos sirven los scale sets, así que no hay nada que listar a mano.
2. **SSH sin solicitud de contraseña** desde tu Mac al host del plano de control del clúster,
   con una clave (Pitwall se conecta con `BatchMode`, así que no puede responder a preguntas).
   Compruébalo con `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **Un kubeconfig que ese usuario SSH pueda leer.** Pitwall usa `$KUBECONFIG`, si no `~/.kube/config`,
   y si no el `/etc/rancher/k3s/k3s.yaml` de k3s. k3s hace que ese archivo solo lo lea root, así que cópialo:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Pitwall solo lee (`kubectl get`), así que basta con un kubeconfig de solo lectura.
4. *(Opcional)* **metrics-server** para ver la CPU y la memoria de cada nodo en directo. k3s lo incluye.

En tu Mac: Node 22+ y la [GitHub CLI](https://cli.github.com) con sesión iniciada
(`gh auth login`) y acceso a las Actions de los repos.

### Destinos

Un destino es un clúster, al que se llega por SSH. Añade, edita y desactiva destinos en
**Settings** (el engranaje, o `⌘,`):

| Campo         | Significado                                                             |
| ------------- | ----------------------------------------------------------------------- |
| Name          | Cómo lo llama el panel                                                  |
| SSH hosts     | Alias de `~/.ssh/config` o nombres de host, probados en orden (por ejemplo, primero la LAN y luego Tailscale). Usa el host del plano de control |
| Runner label  | La etiqueta `runs-on` que usan tus workflows para estos runners         |
| Bays per node | Déjalo en automático, o fija un número                                  |

Las demás máquinas del mismo clúster aparecen solas como más nodos. Un clúster distinto es
otro destino.

La app de escritorio guarda los destinos en `~/Library/Application Support/dev.pitwall.desktop/config.json`;
la versión para navegador, en `config.json` junto a `server.js` (ignorado por git). El historial
se guarda al lado como `history.jsonl`.

<a name="run"></a>

## Ejecutar

**App de escritorio, desde el código fuente (macOS o Linux).** Necesita Node 22+ y [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # ejecutarla
npm run build    # crear Pitwall.app en src-tauri/target/release/bundle/macos
```

**App de escritorio, descargada.** Las compilaciones se publican en
[Releases](https://github.com/nirtuttnauer/pitwall/releases), y la app se actualiza sola desde
ahí (tú haces clic para instalar). La compilación de macOS no está notarizada por Apple, así que
la primera vez haz clic derecho en la app y elige **Abrir**, o ejecuta
`xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

**En un navegador.** `npm install` una vez, y luego:

```bash
npm start
```

Después abre http://localhost:4377 y añade un destino en Settings.

**Un único historial para ambas.** La versión para navegador y la app de escritorio guardan cada
una su propio historial salvo que se indique lo contrario. Para compartir los archivos de la app,
inicia el servidor con
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Ejecuta solo una de las dos a la vez sobre la misma carpeta.

<a name="troubleshooting"></a>

## Solución de problemas

El panel muestra el error de cada destino bajo su nombre. Los más comunes:

| Error | Solución |
| ----- | --- |
| `Permission denied (publickey)` o `Host key verification failed` | Ejecuta `ssh my-pi` una vez a mano para aceptar la clave del host y comprueba que tu clave está cargada (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copia el kubeconfig a `~/.kube/config` (paso 3 de arriba). |
| `No route to host` en la app, mientras `ssh` funciona en Terminal | macOS está bloqueando el acceso de la app a la red local. Activa Pitwall en Ajustes del Sistema › Privacidad y seguridad › Red local. |
| `No runner scale sets … is Actions Runner Controller installed?` | Instala ARC y un scale set, o apunta el destino al clúster correcto. |
| Un destino funciona pero no muestra jobs | La etiqueta del runner debe coincidir con el `runs-on` de tus workflows, y `gh` necesita acceso a esos repos. |
| Los nodos no muestran CPU ni memoria | metrics-server no está en marcha; todo lo demás sigue funcionando. |

## Trabajar en Pitwall

```bash
npm test          # lint, comprobación de tipos, compilar la página y después los tests de JavaScript y Rust
npm run lint      # formato, orden de imports y reglas de lint (Biome), sin cambiar nada
npm run format    # lo mismo, corrigiendo lo que pueda
```

CI ejecuta `npm test` en cada push. Un commit reformateó todos los archivos; para que `git blame`
siga apuntando al cambio que escribió cada línea, dile a git que lo omita:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) tiene las reglas básicas y cómo publicar una versión.

<details>
<summary><b>Dónde está cada cosa</b></summary>

<br>

- `src/` — la lógica, en JavaScript plano con tests: `poller.js` (compartido por ambas versiones),
  `model.js` (boxes, ETAs, línea de tiempo, métricas), `insights.js`, `history.js` (historial guardado),
  `health.js` (las constantes vitales de los hosts a lo largo del tiempo), `reasons.js` (por qué falló un job), `whatif.js`,
  `actions.js`, `log.js`, `livelog.js`, `config.js` (formato y validación de destinos), `format.js`
- `src/ui/` — la interfaz (pantallas Now, Pull requests, Insights y Settings), en React
  y TypeScript con componentes de shadcn/ui (`src/components/ui/`) y Tailwind. `app.tsx`
  es el armazón, cada parte de pantalla tiene su propio archivo, y `panel.tsx` es el panel de la barra de menús.
  `store.ts` es el estado y todo lo que lo modifica, con sus partes en `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` es la
  puerta tipada a `src/*.js`, y `tauri.ts` el puente tipado al lado de Rust. Vite
  lo compila en `dist/`
- `pi-snapshot.sh` — lo que se ejecuta en un destino por SSH; lo usan ambas versiones
- `pi-livelog.sh` — lee el log de un job en curso desde su pod de runner, para los logs en directo
- `src/demo.js` — los datos ficticios detrás de `npm run demo` (y `PITWALL_DEMO=1` para la app)
- `runner-setup/` — scripts para el lado de los runners: Actions Runner Controller en k3s
- `.github/workflows/` — `ci.yml` (tests y una compilación en cada push) y `release.yml`
  (haz push de una etiqueta `v*` para compilar las apps y preparar un borrador de release)
- `assets/logo.svg` — el original del logo; los iconos de la app y `src/icon.png` se exportan de él
- `src-tauri/` — la app de escritorio. Rust expone solo comandos acotados y vuelve a comprobar cada
  host y nombre antes de ejecutar `ssh`; la página llama a GitHub directamente. `src/main.rs` es el
  cableado, y los comandos se agrupan por archivo: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, el panel de la barra de menús) y `updates.rs` (`check_update`, `install_update`)
- `server.js` — la versión para navegador: ejecuta el mismo poller, sirve `dist/`, y guarda
  destinos y ejecuta acciones mediante `/api/config` y `/api/action` (aceptadas solo desde
  esta página)

</details>

## Licencia

Apache License 2.0. Consulta [LICENSE](LICENSE) y [NOTICE](NOTICE).
