# Análise do Video DownloadHelper (`10.7.9.2`) e Plano de Evolução do EscopetaLoad

> **Alvo analisado (estático via REA):** `C:\Users\Admin\AppData\Local\BraveSoftware\Brave-Browser\User Data\Default\Extensions\lmjnegcaeklhafolokijcfjliaokphfk\10.7.9.2_0`
> **SHA-256 do artefato:** `3ff55c0de7baa4cea1ae0ea17ac6394970ab9e8fc4679f32d0b88b75a250b25a`
> **Evidence ID (REA):** `ev_5b9033d54b27729928899557c3a51672580f0c87972826c3c73bcaa1236d41fa` (79 arquivos inventariados, 36 arquivos JS analisados, 1.918.643 nós AST, 0 falhas de parse).
> **Nota de método:** Todos os achados abaixo são baseados em análise estática (`manifest.json`, templates HTML, strings de interface `_locales/`, grafo de aplicação REA). Nenhum código proprietário foi copiado e nenhum mecanismo de licença/DRM foi contornado — o plano propõe implementações originais sobre a stack aberta do **EscopetaLoad** (`yt-dlp` + `FFmpeg` + MV3).

---

## 1. Mapa Completo das Funcionalidades do Video DownloadHelper (`10.7.9.2`)

### 1.1 Descoberta Automática de Mídia (Multi-Site)
- **Sniffing passivo de rede em qualquer site (`<all_urls>`):** usa `webRequest`, `webNavigation` e `declarativeNetRequest` para detectar streams **HLS (`.m3u8`)**, **DASH (`.mpd`)** e vídeos diretos (**MP4/WebM**), capturando também headers necessários (`Referer`, `Origin`, `Cookie`).
- **Adaptadores por plataforma (`injected/*.js` em `ISOLATED` e `MAIN` world):** YouTube, Instagram/Facebook/Threads (`meta.js`), Vimeo, VK/VKVideo, OK.ru, Kick, Canva, Bilibili, TwitCasting, IQ.com, Osmosis, entre outros.
- **Lista de mídias descobertas na aba** com badge numérico, ordenação configurável (`Smart`, `Mais recentes`, `Mais antigos`), prévia (`Imagem`, `Prévia curta em vídeo` ou `Desabilitado`) e botão **"Sem vídeo? / Forçar detecção"**.
- **Aviso de DRM:** identifica conteúdo protegido por DRM e alerta que não há suporte (não tenta burlar).

### 1.2 Formatos, Qualidades, Idiomas e Legendas
- **Qualidade preferida:** `Máxima`, `1080p`, `720p`, `480p` + seletor detalhado por variante (resolução, codec, container, tamanho).
- **Ações por mídia:** `Baixar` (vídeo + áudio), `Áudio` (extrair MP3), `Baixar como…`, `Sempre áudio apenas para este site`, `Renomear`, `Copiar URL`, `Detalhes técnicos` (`details.html`), `Abrir guia de origem`.
- **Container:** preferência por `MP4` ou `MKV` (`prefer_mkv`).
- **Faixas de áudio:** `Priorizar áudio original` + lista priorizada de idiomas de áudio (`settings_audio_tracks_title`).
- **Legendas:** `Incluir legendas` (`settings_include_subtitles`) + lista priorizada de idiomas de legenda (`settings_subtitles_title`).

### 1.3 Motor de Download, Fila e Controle
- **Fila com downloads paralelos configuráveis (`max_parallel_downloads`):** vários downloads simultâneos, progresso individual por item, botões `Parar/Cancelar`, `Repetir download`, `Mostrar pasta`, `Excluir arquivo`, `Esconder concluídos`.
- **Proteção contra rate-limit do YouTube (`throttle_youtube`):** opção de limitar velocidade para evitar bloqueios temporários.
- **Muxing no VDH:** usa `offscreen` + WebAssembly (`download_worker/libav-6.5.7.1-h264-aac-mp3.wasm.wasm`).
  - *Limitações do VDH observadas:* na Chrome Web Store bloqueia YouTube (`no_youtube_description`); no plano gratuito restringe YouTube a 1 download a cada 2h (`premium_yt_required_description`).

### 1.4 Organização de Arquivos e Smart Naming
- **Subpasta de downloads:** salva em `Downloads/<subpasta>/` com validação de caminho.
- **Smart Naming (`smartnaming.html`):** regras por domínio/URL para definir automaticamente o template de nome e a subpasta de destino de cada site.
- **Aviso de "Salvar como":** alerta se o navegador abre diálogo a cada download.

### 1.5 Histórico Local (`history.html`)
- **Histórico opt-in salvo localmente:** busca por texto (`input_filter`), retenção configurável por `X` dias (`history_limit`), limpar histórico, rebaixar, abrir aba original, abrir pasta, excluir arquivo.
- **Histórico transitório no painel:** exibe itens recém-concluídos direto no popup/barra lateral.

### 1.6 Interface, Produtividade e Acessibilidade
- **Popup + Barra Lateral (`sidePanel` / `sidebar.html`):** usuário alterna entre popup flutuante e barra lateral fixa.
- **Personalização visual:** tema (`Claro`, `Escuro`, `Sistema`), tamanho do popup (`Pequeno`, `Médio`, `Grande`) e tamanho de fonte (`Padrão`, `Grande`, `Muito grande`).
- **Produtividade:** menu de contexto com botão direito (`contextMenus`), atalhos de teclado (`Alt+Up` abre o painel, `Alt+Down` baixa a mídia principal) e notificações configuráveis.

---

## 2. Comparativo: O que o EscopetaLoad já faz melhor vs. o que falta

| Capacidade | Video DownloadHelper | EscopetaLoad Atual (`v2.0` + `feat-video-clip`) | Estratégia no EscopetaLoad |
| :--- | :--- | :--- | :--- |
| **YouTube sem limites/paywall** | Bloqueado na Chrome Web Store / 1 a cada 2h no free | **Ilimitado, grátis e rápido (`yt-dlp`)** | Manter vantagem |
| **Recorte por tempo (`Início`–`Fim`)** | Não tem | **Já implementado em `feat-video-clip`!** | Manter diferencial |
| **Muxing HD/4K e MP3** | WASM (`libav.wasm`, mais lento) | **FFmpeg nativo local (muito mais rápido)** | Manter vantagem |
| **1.000+ sites + detecção automática (HLS/DASH/MP4)** | Sim (`webRequest` + adaptadores) | Apenas YouTube e Instagram por URL | **Implementar (Fase 1)** |
| **Seletor real de formatos/resoluções + MKV + Legendas + Áudio** | Sim (1080p/720p/480p, legendas, idioma) | Fixo em `best`, `720p`, `audio` | **Implementar (Fase 2)** |
| **Fila com downloads paralelos + Cancelar/Repetir** | Sim (`max_parallel_downloads`) | 1 download por vez, sem botão cancelar na UI | **Implementar (Fase 3)** |
| **Barra Lateral (`Side Panel`) + Histórico + Busca** | Sim | Só Popup simples, sem histórico | **Implementar (Fase 4)** |
| **Subpasta + Regras por Site (Smart Naming) + Renomear** | Sim | Nome fixo na pasta `Downloads` | **Implementar (Fase 5)** |
| **Menu de contexto + Atalhos (`Alt+Up`/`Alt+Down`) + Tema** | Sim | Ainda não tem | **Implementar (Fase 5)** |

---

## 3. Plano de Implementação Faseado no EscopetaLoad

A grande vantagem arquitetural do EscopetaLoad é já ter **`yt-dlp` (que suporta nativamente 1.000+ sites, HLS, DASH, legendas, faixas de áudio e rate-limit)** + **`FFmpeg` nativo** no backend local. Não precisamos recriar extratores manuais em JS nem `libav.wasm`!

```mermaid
flowchart TD
    F1["Fase 1: Descoberta Universal (1000+ sites + Sniffer HLS/DASH/MP4)"]
    F2["Fase 2: Inspector de Mídia (Qualidades reais, MKV, Áudio/Idiomas, Legendas)"]
    F3["Fase 3: Fila Paralela + Cancelar/Repetir + Throttle YouTube"]
    F4["Fase 4: Side Panel + Histórico Local + Prévia/Detalhes"]
    F5["Fase 5: Subpastas + Regras por Site + Atalhos + Context Menu + Temas"]
    F1 --> F2 --> F3 --> F4 --> F5
```

### Fase 1 — Descoberta Automática Multi-Site (1000+ sites + Sniffer de Rede)
- **Backend (`backend/validators.py`, `backend/app.py`, `backend/downloader.py`):**
  - Remover trava estrita que aceita apenas YouTube/Instagram: aceitar qualquer URL `http(s)://` válida (com proteção contra SSRF bloqueando IPs privados/loopback no extrator!).
  - Novo endpoint **`POST /api/probe`**: chama `yt_dlp.YoutubeDL({"extract_flat": False}).extract_info(url, download=False)` com cache curto (60s) para retornar título, thumbnail, duração, formatos disponíveis, faixas de áudio, legendas e flag `is_live` / `has_drm`.
  - Aceitar `headers` opcionais (`Referer`, `Origin`, `User-Agent`) vindos do sniffer da extensão para URLs diretas `.m3u8`/`.mpd`/`.mp4` de sites genéricos.
- **Extensão (`extension/src/sniffer.ts`, `manifest.json`):**
  - Adicionar `webRequest` + `host_permissions: ["<all_urls>"]` (opcionalmente configurável para manter privacidade) para escutar por aba requisições de `.m3u8`, `.mpd`, `.mp4`, `.webm`, `.m4a` (Content-Type `video/*`, `audio/*`, `application/vnd.apple.mpegurl`, `application/dash+xml`), guardando URL + `Referer` + tamanho por `tabId`.
  - Atualizar o badge da extensão com o número de mídias detectadas na aba atual.
  - Exibir aviso claro quando `DRM` for detectado (sem tentar contornar).
  - Botão **"Não achou o vídeo? Recarregar detecção"** quando a lista estiver vazia.

### Fase 2 — Seletor Inteligente de Qualidade, Container, Áudio e Legendas
- **Backend (`backend/downloader.py`, `backend/app.py`):**
  - Expandir `DownloadRequest` com opções enxutas:
    - `quality`: `"best" | "1080p" | "720p" | "480p" | "audio"` ou `format_id` específico vindo do `/api/probe`.
    - `container`: `"mp4" | "mkv"` (equivale ao `prefer_mkv` do VDH).
    - `audio_langs`: lista ordenada de idiomas preferidos (ex.: `["pt", "en"]`) + `prefer_original_audio: bool` (usando sort/filter nativo do `yt-dlp`).
    - `subtitles`: `bool` + `subtitle_langs: list[str]` (`writesubtitles`, `embedsubtitles` via FFmpeg).
    - `throttle_rate`: limite opcional em bytes/s (`ratelimit` do `yt-dlp`) para o modo anti-bloqueio do YouTube.
    - Manter `start_time` / `end_time` (nosso diferencial de recorte já feito em `feat-video-clip`!).
- **Extensão (Popup / Side Panel):**
  - Card de cada mídia detectada com **thumbnail**, título, duração, tags (`1080p`, `HLS`, `DASH`, `Áudio`) e botões rápidos: **`Baixar`**, **`Áudio (MP3)`**, **`Recortar`**, **`Copiar URL`** e **`Detalhes`** (modal com codecs, bitrate, URL, resolução).
  - Preferências salvas: qualidade padrão (`Máxima`/`1080p`/`720p`/`480p`), container (`MP4`/`MKV`), idiomas de áudio/legenda e opção *"Sempre baixar apenas áudio neste site"*.

### Fase 3 — Fila de Downloads Paralelos, Cancelamento Real e Retry
- **Backend (`backend/jobs.py`, `backend/app.py`):**
  - Semáforo configurável (`max_parallel_downloads`, padrão `2` ou `3`) para limitar downloads simultâneos sem travar o PC.
  - `GET /api/downloads` listando todos os jobs ativos/recentes + suporte a `DELETE /api/downloads/{id}` com cancelamento real (encerrando também subprocesso FFmpeg quando em corte!).
  - Endpoint ou reenvio limpo para **"Repetir download"** em caso de erro de rede.
- **Extensão (`background.ts`):**
  - Trocar o estado único `job` em `chrome.storage.session` por um mapa `jobs: Record<string, JobState>` suportando múltiplos downloads simultâneos.
  - Na UI, seção **"Em andamento"** com barra de progresso individual, velocidade/ETA, botão **Cancelar** e botão **Repetir** em falhas.
  - Ações pós-download via `chrome.downloads`: **Mostrar na pasta (`chrome.downloads.show`)**, **Abrir/Reproduzir (`chrome.downloads.open`)** e **Esconder da lista**.

### Fase 4 — Barra Lateral (`Side Panel`) + Histórico Local Pesquisável
- **Extensão (`manifest.json`, `sidepanel.html`, `history.html`):**
  - Adicionar `sidePanel` reutilizando o **mesmo bundle/componente** do popup (exatamente como o VDH faz com `dockmode="popup" | "sidebar"`), com botão no cabeçalho para alternar entre Popup e Barra Lateral.
  - Criar página de **Histórico Local** (opt-in em `chrome.storage.local`, 100% privado no PC) com:
    - Campo de busca por título/domínio;
    - Expiração automática configurável (`7`, `30`, `90` dias ou `Nunca`);
    - Ações por item: abrir pasta, abrir guia de origem, baixar novamente, limpar histórico.

### Fase 5 — Organização (Subpastas + Regras por Site) e Produtividade
- **Subpasta e Renomeação:**
  - Campo configurável de **Subpasta padrão** dentro de `Downloads/` (usando `filename: "<subpasta>/<arquivo>"` na API `chrome.downloads.download`, com sanitização contra path traversal `..`).
  - Edição rápida do nome do arquivo antes de baixar (`Renomear`).
  - **Regras por site (Smart Naming enxuto):** tabela simples `domínio → subpasta + template de nome` (ex.: `{canal} - {titulo}` ou `{site}/{titulo}`) e opção *"Sempre apenas áudio"*.
- **Produtividade e Aparência:**
  - **Menu de contexto (`contextMenus`):** clique direito em qualquer vídeo/link -> *"Baixar com EscopetaLoad"* / *"Baixar áudio (MP3)"*.
  - **Atalhos de teclado (`commands`):** `Alt+Up` (abrir EscopetaLoad) e `Alt+Down` (baixar mídia principal da aba).
  - **Preferências de aparência:** tema (`Escuro`, `Claro`, `Sistema`) e tamanho da fonte/janela.

---

## 4. Limitações e Pontos de Atenção (Evidência Estática)
- A análise do REA sobre o Video DownloadHelper foi **estática** (sem execução runtime): a cobertura de módulos foi completa na sintaxe (36/36 arquivos JS, 0 erros), com 45 limitações registradas pelo REA devido ao tamanho de arquivos minificados (`content/panel.js`, `content/details.js`, limite de 20.000 nós semânticos por arquivo).
- O recurso de **detecção universal via `webRequest`** aumenta a permissão da extensão para `<all_urls>` — recomendável deixá-lo bem documentado no README e nunca enviar URLs navegadas para fora de `127.0.0.1` (tudo permanece estritamente local).
- A **Fase 1 + Fase 2 + Fase 3** entregam ~85% do valor real do Video DownloadHelper aproveitando o que o `yt-dlp` já faz nativamente; **Fase 4 e Fase 5** completam a paridade de UX/produtividade.
