# 🎯 EscopetaLoad

<div align="center">
  <img src="assets/icon.png" width="128" height="128" alt="Logo EscopetaLoad" />
  <p><strong>Downloader moderno e descomplicado de vídeos e áudios para YouTube, Instagram e muitos outros sites.</strong></p>
</div>

---

## 📦 Instalação Fácil (Recomendado — Duplo Clique)

Para qualquer PC com Windows 10/11, sem precisar de Git, Node.js ou conhecimento técnico:

1. Baixe o **`EscopetaLoad.zip`** na aba [**Releases**](https://github.com/4rthurAguiar/Escopetaload/releases/latest) e extraia (botão direito → *Extrair Tudo*).
2. Dê **duplo clique em `Instalar_EscopetaLoad.bat`**. Ele instala o Python e o FFmpeg se faltarem (via `winget`), copia o programa para `%LOCALAPPDATA%\EscopetaLoad\app`, liga o início automático com o Windows e inicia o backend.
3. Siga o **guia que abre no navegador** para ativar a extensão (3 passos, com botões de copiar).

Depois de instalado, a pasta extraída do `.zip` pode ser apagada. Na pasta `%LOCALAPPDATA%\EscopetaLoad\app` ficam:

- **`Atualizar_EscopetaLoad.bat`**: atualiza o `yt-dlp` e reinicia o backend. Use se os downloads começarem a falhar ou se o ícone mostrar *Offline*.
- **`Desinstalar_EscopetaLoad.bat`**: para o backend, remove o início automático e (após confirmar) apaga os arquivos.

> **Aviso do Windows SmartScreen:** por ser um arquivo baixado da internet sem assinatura digital paga, o Windows pode mostrar *"O Windows protegeu o computador"* ao abrir o `.bat`. Clique em **Mais informações → Executar assim mesmo**. Os scripts são abertos e podem ser lidos em qualquer editor de texto.

---

## ⚡ Visão Geral

O **EscopetaLoad** é uma **extensão de navegador (Manifest V3)** para Chrome, Edge e Brave, ligada a um **backend Python local (FastAPI)** que roda no seu próprio Windows, em `127.0.0.1:8765`, usando o motor `yt-dlp` + `ffmpeg`.

- **100% local e gratuito:** nada de servidor, nuvem ou conta. O backend só aceita conexões da própria máquina.
- **Sem `.exe`:** sem alertas do Windows Defender / SmartScreen. O backend roda com o Python da `.venv`, em segundo plano e sem janela.
- A extensão captura a URL da aba ativa (YouTube, Instagram ou outro site), detecta os vídeos que a página carrega, mostra o progresso em tempo real e entrega o arquivo pelo gerenciador de downloads do navegador.
- Cookies só são usados se você ativar **Usar cookies da sessão**: valem para o domínio do vídeo e da aba atual (no YouTube e no Instagram, o domínio inteiro). Eles vão da extensão só ao backend local em formato Netscape, num arquivo temporário apagado logo após o download.

O aplicativo desktop original (CustomTkinter) continua em `meu_video_downloader/` como legado.

---

## ✨ Funcionalidades

- **YouTube:** vídeos, Shorts, lives gravadas, embeds e links `youtu.be`. **Instagram:** Reels, Posts de vídeo e IGTV.
- **Outros sites:** qualquer página `http(s)` suportada pelo `yt-dlp` (1.000+ sites) e streams diretos `.m3u8` (HLS), `.mpd` (DASH), `.mp4`, `.webm` e `.m4a` detectados na aba. O ícone mostra quantas mídias foram detectadas; se a lista vier vazia, use **Não achou o vídeo? Recarregar detecção**. Conteúdo com **DRM** é sinalizado e não é baixado.
- **Cards de mídia:** cada mídia detectada mostra thumbnail, título, duração/tamanho e tags (`1080p`, `HLS`, `DASH`, `MP4`, `Spalla`, `AO VIVO`, `Áudio`), com o botão **Baixar** e o menu **⋯** (**Renomear**, **Só áudio (MP3)**, **Recortar trecho**, **Copiar URL** e **Detalhes**: resolução, codecs, bitrate, tamanho, idiomas, headers e URL). O recorte abre um painel só quando pedido, e **Colar link manualmente** abre sozinho quando a aba não tem mídia detectada.
- **Qualidade:** Melhor, 1080p, 720p, 480p, Apenas Áudio (MP3) ou um formato exato detectado na página (grupo **Formatos detectados**).
- **Fila de downloads paralelos:** dá para iniciar vários downloads; a seção **Downloads** lista cada um (do mais recente ao mais antigo) com thumbnail, barra de progresso, velocidade/ETA e só as ações do estado: **Cancelar** (encerra de verdade, inclusive o FFmpeg do recorte), **Abrir**/**Pasta** quando concluído, **Repetir** em erro ou cancelamento e **✕** para esconder (ou **Esconder concluídos**). O ícone mostra o `%` de um download ou `N↓` com vários.
- **Preferências (⚙, salvas no navegador):** cookies da sessão, container MP4/MKV, idiomas de áudio preferidos (sem falhar se não houver a faixa), priorizar áudio original, legendas embutidas com idiomas, limite de 2 MB/s em URLs do YouTube, **Sempre baixar apenas áudio neste site** e **Downloads simultâneos** (1 a 5, padrão 2; os demais esperam na fila).
- **Barra lateral (`Side Panel`):** o botão **◨** no cabeçalho abre a mesma interface na barra lateral do Chrome, que fica aberta enquanto você navega e acompanha a aba ativa (cards e análise se atualizam ao trocar de aba ou de página, sem interromper os downloads). A escolha fica salva: o clique no ícone passa a abrir a barra lateral; **⧉** volta para o popup.
- **Histórico local (opcional, desligado por padrão):** ative em **⚙ → Salvar histórico local** ou na página **🕓 Histórico**. Fica só neste computador (`chrome.storage.local`, até 500 itens), com retenção de 7, 30 ou 90 dias ou **Nunca**, busca por título ou domínio e, por item, **Abrir pasta**, **Abrir guia de origem** (a página do vídeo, mesmo quando o download foi de um stream do CDN), **Baixar novamente** e **✕**; **Limpar histórico** pede confirmação. Cookies nunca são salvos.
- **Subpasta e Renomear:** em **⚙ → Subpasta padrão (em Downloads/)** (ex.: `EscopetaLoad`) os arquivos vão para `Downloads/<subpasta>/`. **⋯ → Renomear** abre um campo no card, já com o título: **Baixar** (ou Enter) salva com esse nome, **✕** (ou Esc) cancela; a extensão real do arquivo (`.mp4`, `.mkv`, `.mp3`) é sempre mantida. Pastas e nomes são limpos para o Windows (sem `..`, `C:`, `<>:"/\|?*`, nomes como `CON`/`NUL`); se o Chrome ainda recusar o nome, o arquivo é baixado com o nome original.
- **Regras por site (⚙ → Regras por site):** por domínio (vale também para os subdomínios; o mais específico vence), uma **Subpasta** própria, um **Template** de nome com `{titulo}`, `{canal}`, `{site}`, `{qualidade}` e `{data}` (ex.: `{canal} - {titulo}` ou `{site}/{titulo}`, em que `/` cria subpasta; placeholder vazio não deixa ` - ` sobrando) e **Só áudio**. Ordem do nome: **Renomear** > template da regra > nome original. **Sempre baixar apenas áudio neste site** continua funcionando e fica em sincronia com o **Só áudio** das regras.
- **Menu de contexto:** clique direito num vídeo, áudio, link ou na página → **Baixar com EscopetaLoad** ou **Baixar áudio (MP3) com EscopetaLoad**, com as preferências salvas no ⚙ (vídeos `blob:` caem para a página, que o `yt-dlp` resolve).
- **Atalhos de teclado:** `Alt+↑` abre o EscopetaLoad e `Alt+↓` baixa a mídia principal da aba (a página no YouTube/Instagram; nos outros sites a mídia detectada: player Spalla, HLS/DASH ou a mais recente). Troque em `chrome://extensions/shortcuts`.
- **Aparência (⚙ → Aparência):** tema **Escuro** (padrão), **Claro** ou **Sistema**, tamanho da fonte (**Padrão**, **Grande**, **Muito grande**) e do popup (**Pequeno**, **Médio**, **Grande**); vale também para a página de Histórico.
- **Efeitos sonoros:** a escopeta engatilha ao iniciar um download (botões, Repetir, Histórico, menu de contexto ou `Alt+↓`) e atira ao concluir, mesmo com o popup fechado (documento `offscreen` do Chrome). Desative em **⚙ → Efeitos sonoros da escopeta**.

### 🔒 Por que a extensão pede acesso a todos os sites (`<all_urls>` + `webRequest`)

Para detectar vídeos em qualquer site, a extensão observa (só lê, nunca altera nem bloqueia) as respostas de rede da aba e anota as que são mídia. Para o backend repetir o acesso como o navegador, ela também lê (sem alterar) só o `Referer`, o `Origin` e o `User-Agent` dessas requisições; cookies e `Authorization` não são lidos por aí. A lista fica apenas na memória do navegador (`chrome.storage.session`, apagada ao fechar o navegador ou a aba) e só sai dele quando você clica em **Baixar**, e mesmo assim exclusivamente para o seu backend local em `127.0.0.1`/`localhost`. Nada é enviado para servidores externos. O backend recusa URLs da rede local (`localhost`, IPs privados, link-local etc.) para não ser usado como ponte até ela.
- **Qualidades:** *Melhor Qualidade*, *720p* e *Apenas Áudio (MP3)* (192 kbps). A última escolha é lembrada.
- **Download em segundo plano:** continua mesmo com o popup fechado. O ícone mostra o progresso (`%`, `✓`, `!`) e uma notificação avisa ao concluir.

---

## 🛠️ Uso a partir do código-fonte (desenvolvimento)

**Pré-requisitos** (uma vez só, todos gratuitos):

```powershell
winget install Python.Python.3.12
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
```

Depois de instalar, abra um **novo** PowerShell na pasta do EscopetaLoad. Se o Windows bloquear scripts `.ps1`, libere-os para o seu usuário (uma vez só):

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### Passo 1: instalar

```powershell
.\scripts\setup.ps1
```

Cria a `.venv` com as dependências do backend, avisa se faltar o `ffmpeg` e gera a extensão em `extension\dist`.

### Passo 2: iniciar o backend

```powershell
.\scripts\start_backend.ps1
```

Ele roda em segundo plano, sem janela, em `http://127.0.0.1:8765`. O log fica em `%LOCALAPPDATA%\EscopetaLoad\backend.log`.

Para o backend iniciar sozinho ao entrar no Windows:

```powershell
.\scripts\autostart.ps1 -Install     # desativar: .\scripts\autostart.ps1 -Uninstall
```

### Passo 3: carregar a extensão

1. Abra `chrome://extensions` (ou `edge://extensions` / `brave://extensions`).
2. Ative o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e selecione a pasta `extension\dist`.
4. Abra um vídeo do YouTube ou Instagram e clique no ícone do EscopetaLoad.

Se o popup mostrar **Offline**, rode `.\scripts\start_backend.ps1`.

### Parar e atualizar

```powershell
.\scripts\stop_backend.ps1     # encerra o backend
.\scripts\update_ytdlp.ps1     # atualiza o yt-dlp (e reinicia o backend se estiver rodando)
```

Se downloads do YouTube começarem a falhar, atualize o `yt-dlp` primeiro: o YouTube muda com frequência.

---

## 🔌 API do backend

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/api/health` | `{ status, ffmpeg, clip, probe, yt_dlp_version, max_parallel_downloads }` |
| `PUT` | `/api/settings` | `{ max_parallel_downloads: 1..5 }` → limite de downloads simultâneos (padrão 2 ou `ESCOPETALOAD_MAX_PARALLEL`); o excedente fica `queued` |
| `POST` | `/api/probe` | `{ url, cookies_netscape?, headers? }` → `{ title, thumbnail, duration, is_live, has_drm, formats[] (com format_id, ext, height, resolution, vcodec, acodec, filesize, tbr), audio_langs[], subtitles[] }` (cache de 60s) |
| `POST` | `/api/downloads` | `{ url, quality: "best" \| "1080p" \| "720p" \| "480p" \| "audio" \| <format_id>, container?: "mp4" \| "mkv", audio_langs?, prefer_original_audio?, subtitles?, subtitle_langs?, throttle_rate?, cookies_netscape?, start_time?, end_time?, headers?, direct_media? }` (`format_id` do `/api/probe`, só `[a-zA-Z0-9_.-]`; idiomas como `pt`/`pt-BR`, até 10; `throttle_rate` em bytes/s, de 10.000 a 1.000.000.000; trecho em segundos, requer FFmpeg; `url` até 8192 caracteres; `headers` aceita só `Referer`, `Origin` e `User-Agent`) → `202 { job_id }`. Conteúdo com DRM é recusado com mensagem clara |
| `GET` | `/api/downloads` | Jobs ativos e recentes, do mais novo ao mais antigo: `[{ job_id, status, percent, message, title?, filename?, channel?, error?, created }]` |
| `GET` | `/api/downloads/events` | SSE único da fila com `{ jobs: { <job_id>: { status, percent, message, ... } } }`; fecha quando todos terminam. A extensão usa só este (o Chrome abre no máximo 6 conexões por origem) |
| `GET` | `/api/downloads/{id}/events` | SSE com `{ status, percent, message, title?, filename?, channel?, error? }` (`channel`: canal/autor, para o template `{canal}`) até `completed`/`error`/`cancelled` |
| `GET` | `/api/downloads/{id}/file` | Entrega o arquivo e apaga os temporários do job |
| `DELETE` | `/api/downloads/{id}` | Job na fila ou ativo: cancela (encerrando só os subprocessos FFmpeg dele), fica como `cancelled` e os temporários são apagados. Job terminado: descarta e limpa |

O backend escuta só em `127.0.0.1` e aceita CORS apenas de extensões e de `localhost`/`127.0.0.1`. Jobs com mais de 15 minutos têm os arquivos removidos automaticamente. O `ffmpeg` é procurado no PATH ou em `FFMPEG_PATH`.

Os ícones em `extension/public/icons/` foram gerados de `assets/icon.png`:

```powershell
.venv\Scripts\python -m pip install pillow
.venv\Scripts\python -c "from PIL import Image; im=Image.open('assets/icon.png'); [im.resize((s,s), Image.LANCZOS).save(f'extension/public/icons/icon-{s}.png') for s in (16,48,128)]"
```

---

## 🗜️ Gerar o pacote `EscopetaLoad.zip`

```powershell
.\scripts\build_release.ps1     # gera release\EscopetaLoad.zip (instaladores, backend, scripts e extensão compilada)
```

---

## 🧪 Testes

```bash
# Backend
.venv\Scripts\python -m pip install pytest httpx
cd backend
..\.venv\Scripts\python -m pytest

# Extensão
cd extension
npm test

# Legado (app desktop)
python -m unittest discover -s meu_video_downloader -t meu_video_downloader
```

---

## 📁 Estrutura do Projeto

```text
EscopetaLoad/
├── backend/                 # API FastAPI + yt-dlp (app.py, downloader.py, jobs.py, validators.py, tests/)
├── scripts/                 # setup, start/stop, autostart, update do yt-dlp, instalador e build_release (PowerShell)
├── installer/               # .bat de duplo clique e guia_extensao.html que vão no EscopetaLoad.zip
├── extension/               # Extensão MV3 em TypeScript + Vite (manifest.json, src/, public/icons/)
├── assets/                  # Ícones originais
└── meu_video_downloader/    # App desktop legado (CustomTkinter)
```

---

## 📄 Licença

Distribuído sob a licença MIT. Consulte `LICENSE` para mais informações.
