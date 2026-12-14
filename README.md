# ARGUS for Orca

Orchestration and subagents for [Orca](https://orca.dev), external model providers (also for
Claude Code), and SSH hosts that stay connected and copy files between each other.

![ARGUS: a mission split into parallel workstreams, external providers, SSH hosts and MCP tools](assets/cover.png)

ARGUS adds two panels to Orca's right sidebar, **ARGUS** and **ARGUS Hosts**, two status bar items
and an MCP server for the agents you run in Orca. The interface follows Orca's language: English,
Portuguese (Brazil) or Spanish.

*Em português: [veja abaixo](#em-português).*

## What it does

### Missions: orchestration and subagents

Write what you want done in **ARGUS → Missions** and press **Start mission**. ARGUS then works
through these steps:

1. A planner model splits the request into workstreams, each with a role (researcher, architect,
   implementer, test engineer, reviewer, and others).
2. The workstreams run in parallel, in one of two modes:
   - **Orca agents.** Each workstream opens Claude Code, Codex or any agent Orca has, in a terminal
     of the workspace you pick. You can give each agent its own Git worktree.
   - **Models via API.** Each workstream is answered directly by a model from your providers, which
     suits analysis, research and plans.
3. An independent reviewer checks the result and sends failed work back, for up to three rounds.
4. A final answer brings the workstreams together. You can save it as Markdown.

Output arrives live, and an agent that is waiting for you is flagged. A mission can be cancelled
at any time. Past missions stay in the list; one that was running when Orca closed is marked as
interrupted.

### External providers

Add a provider in **ARGUS → Providers**: pick its type, paste the key and press **Add and test**.
ARGUS fetches the model list and tests a call. Over 30 types are ready to use, including Anthropic,
OpenAI, OpenRouter, DeepSeek, Gemini, Groq, xAI, Mistral, Moonshot, Z.ai, MiniMax, Qwen, Together,
Fireworks, Cerebras, NVIDIA, Perplexity, Ollama, LM Studio and vLLM. Any OpenAI- or
Anthropic-compatible API works too.

Keys go to the plugin's encrypted secrets file in Orca and are never shown again. Known brands get
their logo; every other provider gets its own letter icon, different from the others (**Change icon**
picks another one).

**Choose the models.** A provider can list hundreds of models. Open **Models** on its card to
search them, turn them all off, and turn on only the ones you want. A model the provider does not
list can be added by name. Only the models that are on show up in Orca, in missions and in Claude
Code.

**In Orca's model picker.** The providers show up in Orca's own agent and model picker, under the
**Pi** agent, as "Provider · model". Pick Pi in the picker to use them. They sit under Pi because the
icon column of the picker is Orca's fixed list of agent programs: Orca does not accept agents from
plugins yet (the `agentHarnesses` contribution point is still reserved), and Pi is the agent that
reads custom providers. ARGUS writes its providers to Pi's `~/.pi/agent/models.json` as entries
named `argus-orca-*`. The file holds a token made for each provider, never your key: Pi calls the
local bridge, which adds the key from the vault. ARGUS changes only its own entries and keeps a
copy of the original file next to it (`models.json.argus-orca.bak`) before its first write.

**No Pi yet?** The Providers tab says so and offers **Install Pi**. ARGUS then downloads Pi's
official installer from [pi.dev](https://pi.dev) and runs it without questions, using the answers
the installer suggests: it installs Node.js if it is missing and adds Pi to your PATH. Progress
shows on the tab. When it ends, open Orca's agent picker: Pi appears with your providers' models.

**On SSH servers.** In an SSH workspace, Orca runs the agents on the server itself, so the picker
there lists only what the server's own Pi knows. The section **On SSH servers** of the Providers
tab shows each SSH host of Orca and does the rest:
- If ARGUS can't sign in to the server yet, type the password once: ARGUS puts its key on the
  server, like **Password just once** in ARGUS Hosts, and doesn't keep the password.
- If Pi is missing there, **Install Pi on this server** runs Pi's official installer on the server,
  in your account, without questions.
- With Pi there, ARGUS writes your providers to the server's `~/.pi/agent/models.json`, again only
  its own `argus-orca-*` entries. Pi on the server reaches them through a reverse tunnel in the
  plugin's SSH connection (`127.0.0.1:47616` on the server, or the next free port) that leads to the
  bridge on this computer. Your keys never leave this computer: the server gets a token made for
  that server only, which works only through its tunnel. For this, ARGUS keeps the SSH connection
  open, so the models work there while this computer is on with Orca open.
- When the server's Orca doesn't find the `pi` command, ARGUS adds a `pi` link next to an agent
  it already finds there, such as `claude`, and never replaces an existing file.
- **Take the providers to this server** turns this off; the ARGUS entries then leave the server's
  `models.json`.

**Claude Code with another provider.** Choose a provider and a model on the Providers tab. From
then on, when Orca starts Claude Code, ARGUS points it at that provider:
- A provider with an Anthropic-compatible endpoint is used directly. Turn on the switch on that tab
  to use it on SSH hosts too.
- An OpenAI-format provider goes through a local bridge at `127.0.0.1`, which translates messages,
  tools and streaming. The bridge works only for agents on this computer.

### Accounts: switch when one hits its limit

If you have two or more Codex or Claude Code accounts in Orca (**Settings → AI Provider
Accounts**), the **Accounts** tab switches to a free one when the account in use hits its limit:

- ARGUS watches the usage Orca reports and the limit messages in the agents' terminals.
- It then selects a free account for the next launches, the way `orca account select` does.
- With **Continue the work on the new account** on, the session that stopped reopens on the new
  account and is told to carry on from where it was. Missions carry on by themselves.

The tab shows each account's usage, when a limited account comes back, and a history of the
switches. You can pick an account by hand, or mark one as back before its time.

### Tools for the agents (MCP)

The plugin serves 17 tools at `http://127.0.0.1:47615/mcp`. To give them to your agents, open
**Settings → MCP servers → From plugins → argus** in Orca and choose the agents and workspaces.

| Tool | What it does |
| --- | --- |
| `argus_providers`, `argus_ask` | List your providers; ask one of their models. |
| `argus_subagents` | Run several subagents in parallel, on any provider models. |
| `argus_mission_start`, `argus_mission_status`, `argus_job` | Start and follow missions and long jobs. |
| `argus_orca_agents`, `argus_spawn_agent`, `argus_agent_read`, `argus_agent_send` | List Orca's agents, start one, read its terminal, send it a message. |
| `argus_hosts`, `argus_host_exec`, `argus_host_ls`, `argus_host_read`, `argus_host_write` | Work on any host: run commands, list, read and write files. |
| `argus_host_copy`, `argus_host_link` | Copy files and folders between any two hosts; let one server reach another by key. |

The host tools can be turned off on the **Agents & MCP** tab.

**Agents on SSH servers get them too.** Orca's server on an SSH host doesn't run plugins and keeps
its own MCP list, so agents in an SSH workspace would not see these tools. For each SSH host of
Orca that ARGUS can sign in to, ARGUS registers the server `argus-orca` in the agents installed
there: Claude Code (through `claude mcp add-json`, user scope), Codex (`~/.codex/config.toml`),
Gemini CLI, Antigravity, OpenCode, Cursor, Droid and Amp (their own files). It points to the same
tunnel as the providers, with a token made for that server. From there, an agent:
- sees every SSH server saved here (`argus_hosts` marks the one it runs on);
- runs commands and handles files on any of them, and copies files or folders between any two;
- uses your providers, subagents and missions in mode "api".

The person's computer stays out of reach from servers: `local` is refused there, and the tools
that drive Orca's agents and terminals on this computer are left out. Turn it off per server with
**ARGUS tools for the agents on this server** in the **On SSH servers** section.

### SSH hosts that stay connected

**ARGUS Hosts** lists three kinds of SSH host: your hosts in Orca, the hosts in your
`~/.ssh/config`, and any server you add on the panel.

- **Keep connected.** ARGUS sends keepalives and reconnects on its own when the connection drops,
  waiting a little longer after each failed attempt.
- **A host that refuses the key.** Its card says so and opens the password form by itself, with
  two choices:
  - **Sign in and set up passwordless** does the "Password once" setup below.
  - **Just connect now** signs in with the password for this session only. ARGUS keeps it in
    memory to reconnect when the connection drops, and forgets it when you disconnect or close
    Orca. It is never written anywhere.
- **Password once.** For a host that asks for a password every time, type the password one last
  time. ARGUS then makes three changes:
  - It installs a key on the server. It reuses your key, or creates `~/.ssh/id_ed25519` or a
    dedicated one.
  - It adds the key and a keepalive to your `~/.ssh/config`.
  - If you tick the option and have `sudo`, it also makes the server keep idle connections open.

  The password is used for that one login and is never stored.
  Orca keeps the password of a running connection in memory. So once, in **Settings → SSH** (or on
  the SSH host in the status bar), click **Disconnect** and then **Connect**: Orca then signs in
  with the key. Leave **Reconnect on launch** on so it connects by itself when Orca starts.
- **Link two servers.** Server A gets its own key and a `~/.ssh/config` entry, so it can reach
  server B directly. This is handy for `rsync`, `scp` or `git` between them.

On the **Files** tab you can browse any host, preview text files and copy files and folders
between any two hosts:
- From this computer to a server, and back, over SFTP.
- From one server to another as a `tar` stream through the plugin. The two servers never need to
  reach each other.
- Within one server, with that server's own `tar`.

`node_modules`, `.git`, `.venv` and similar folders can be skipped.

## Install

Install it from Orca's plugin browser (search for ARGUS), or from its repository:

```sh
orca plugin install t3st31/orca-argus
```

Orca shows what the plugin may access before it runs:

| Access | Why ARGUS needs it |
| --- | --- |
| Run code in its own Node.js process (`trusted-worker`) | SSH connections, the MCP server and the Claude Code bridge. |
| Own storage, own encrypted secrets | Settings, missions, provider list; provider keys. |
| Read workspaces and agent status; open and create workspaces | Pick where a mission runs; a Git worktree per workstream. |
| Start agents; read and type in terminals | Run each workstream in an Orca agent and collect its report. |
| Notifications | Say when a mission or a copy ends or fails. |

**Requirements.** Orca 1.4.300 or newer. Copies between this computer and a server only need
SFTP. Copies between two servers, or within one server, use `tar` on the server. **Password once**
and **Link two servers** run a short POSIX shell script on the server (Linux, macOS, BSD).

**Ports.** The MCP server uses `127.0.0.1:47615` and the Claude Code bridge `127.0.0.1:47616`. If
another program, or a second copy of ARGUS, already holds one of them, the ARGUS panel shows a
warning. Close that program or remove the other copy, then turn ARGUS off and on in
**Settings → Plugins**.

## Privacy and security

- Nothing is sent anywhere except to the providers and hosts you configure. There is no telemetry.
- The MCP server and the Claude Code bridge listen only on `127.0.0.1`. The MCP server refuses
  requests from web pages, and the bridge requires a random token made for your install.
- Provider keys stay in the plugin's encrypted secrets file, and SSH passwords are never stored.
- Pi's `models.json` gets a token per provider that only the local bridge accepts, never a key.
- **Install Pi** downloads Pi's official installer from `pi.dev` only when you click it, on this
  computer or on an SSH server.
- On an SSH server, Pi's `models.json` gets a token made for that server, never a key. It works
  only through the plugin's tunnel, which listens on the server's `127.0.0.1` only.
- The agents' config files on a server get another token made for that server, for the ARGUS tools
  only. ARGUS makes those files readable by you only (`chmod go-rwx`) and keeps a copy of each
  original (`*.argus-orca.bak`). Those tools never reach the person's computer.
- Host keys are checked against `~/.ssh/known_hosts` the way OpenSSH does. A host seen for the
  first time is trusted and recorded; a host whose key changed is refused.

## Develop

Orca loads the TypeScript sources directly, so there is no build step.

```sh
npm install                 # TypeScript and the Node and ssh2 type definitions
orca plugin types .         # writes Orca's typings to .orca/types (once)
npm run typecheck           # tsc against those typings
orca plugin validate .
orca plugin check .         # renders both panels with the real worker, per scenario
orca plugin test .          # unit tests, both panels, and the worker end to end
orca plugin dev watch .     # loads this folder into Orca and streams its logs
```

| Path | What it holds |
| --- | --- |
| `src/worker.ts` | The worker: provider registry, orchestrator, hosts, MCP server, bridge and launch hook. |
| `src/panel.tsx`, `src/hosts.tsx` | The two panels (Orca components). |
| `src/protocol.ts` | The typed requests and events between panels and worker. |
| `src/i18n.ts` | All interface text, in English, Portuguese and Spanish. |
| `src/core/` | Providers, chat, orchestration, MCP, the Anthropic ↔ OpenAI bridge and SSH (`core/ssh/`). |
| `src/core/pi.ts`, `src/core/instalarPi.ts` | The providers in Pi's `models.json`; the **Install Pi** button. |
| `src/core/piRemoto.ts`, `src/core/piServidores.ts`, `src/core/ssh/tunel.ts` | Pi on SSH servers: install, the server's `models.json` and the reverse tunnel to the bridge. |
| `src/core/mcpRemoto.ts` | The ARGUS tools for the agents on SSH servers: the `argus-orca` entry in each agent's own config. |
| `src/core/contas.ts` | Account switching when one hits its limit. |
| `assets/provedores/` | Provider icons. See [assets/provedores/README.md](assets/provedores/README.md). |
| `vendor/ssh2.cjs` | ssh2 1.17.0 as one JavaScript file. See [vendor/README.md](vendor/README.md). |

## License

MIT. `vendor/ssh2.cjs` bundles ssh2 and its dependencies under their own licenses, listed in
[vendor/THIRD-PARTY-LICENSES.txt](vendor/THIRD-PARTY-LICENSES.txt). Most provider logos come from
lobe-icons (MIT); see [assets/provedores/README.md](assets/provedores/README.md).

---

## Em português

O ARGUS traz para o Orca a orquestração com subagentes, os provedores externos e os hosts SSH do
ARGUS Desktop. A interface segue o idioma do Orca: português, inglês ou espanhol.

- **Missões.** Em **ARGUS → Missões**, escreva o pedido e clique em **Iniciar missão**:
  - Um modelo planeja e divide o trabalho em frentes.
  - Cada frente roda em paralelo, num agente do Orca (Claude Code, Codex…) ou direto num modelo
    dos seus provedores.
  - Um revisor independente manda refazer o que falhou.
  - No fim vem uma resposta única, que dá para salvar em Markdown.
- **Provedores.** Em **ARGUS → Provedores**, escolha o tipo, cole a chave e clique em
  **Adicionar e testar**. São mais de 30 prontos (OpenRouter, DeepSeek, Gemini, Groq, Ollama…), ou
  qualquer API compatível com OpenAI ou Anthropic. As chaves ficam no cofre criptografado do Orca.
  Na mesma aba, o **Claude Code com outro provedor** faz o Claude Code aberto pelo Orca usar o
  provedor e o modelo que você escolher.
  - Cada provedor ganha um ícone: o logotipo da marca, ou uma letra com cores diferentes das dos
    outros.
  - Em **Modelos**, no cartão do provedor, você pesquisa, desmarca todos e liga só os que quer.
    Dá também para adicionar pelo nome um modelo que o provedor não lista.
  - Os modelos ligados aparecem no seletor de modelos do próprio Orca, dentro do agente **Pi**.
    A coluna de ícones do seletor é a lista fixa de agentes do Orca, e o Orca ainda não aceita
    agentes vindos de plugins; o Pi é o agente dele para provedores personalizados.
  - Sem o Pi, a aba avisa e oferece **Instalar o Pi**: o ARGUS roda o instalador oficial do
    [pi.dev](https://pi.dev), com o Node.js junto se faltar. Depois é só abrir o seletor de
    agentes do Orca.
  - **Nos servidores SSH.** Num workspace SSH, o Orca roda os agentes no próprio servidor, e o
    seletor de lá só mostra o que o Pi de lá conhece. A seção **Nos servidores SSH** da aba
    Provedores mostra cada host SSH do Orca:
    - Se o ARGUS ainda não entra no servidor, digite a senha uma vez. O ARGUS põe a chave dele lá e
      não guarda a senha.
    - Sem o Pi lá, **Instalar o Pi neste servidor** roda o instalador oficial no servidor, na sua
      conta.
    - Com o Pi lá, o ARGUS escreve os seus provedores no `~/.pi/agent/models.json` do servidor. O
      Pi de lá chega a eles por um túnel da conexão SSH do plugin até a ponte deste computador.
    - As chaves não saem daqui: o servidor recebe só um token, que vale apenas pelo túnel. Por isso
      os modelos funcionam lá enquanto este computador está ligado com o Orca aberto.
    - **Ferramentas do ARGUS para os agentes deste servidor:** o ARGUS se registra (como
      `argus-orca`) no Claude Code, Codex, Gemini, Antigravity, OpenCode, Cursor, Droid e Amp do
      servidor. Assim os agentes de lá enxergam os outros servidores, rodam comandos neles, copiam
      arquivos entre eles e usam os seus provedores. Este computador fica fora do alcance deles.
- **Contas.** Com duas ou mais contas do Codex ou do Claude Code no Orca, a aba **Contas** troca
  sozinha para uma livre quando a conta em uso bate o limite. Com **Continuar o trabalho**, a
  sessão que parou reabre na conta nova e segue de onde estava.
- **Ferramentas para os agentes.** Em **Configurações → Servidores MCP → De plugins → argus**,
  escolha os agentes e os espaços de trabalho. Eles ganham 17 ferramentas: perguntar a um modelo,
  subagentes em paralelo, missões, agentes do Orca, e comandos e arquivos nos hosts.
- **Hosts que não caem.** Em **ARGUS Hosts**:
  - **Manter conectado** reconecta sozinho quando a conexão cai.
  - Um host que recusa a chave abre sozinho o formulário da senha. **Só conectar agora** entra com
    a senha só nesta sessão: ela fica na memória para reconectar e some ao desconectar.
  - **Senha uma vez só**: você digita a senha uma última vez, o ARGUS instala uma chave no servidor
    e ajusta o seu `~/.ssh/config`. A senha não fica guardada.
  - Depois disso, no Orca, abra **Configurações → SSH** (ou o host SSH na barra de status) e clique
    uma vez em **Desconectar** e depois em **Conectar**. A partir daí o Orca entra pela chave.
    Deixe **Reconectar ao iniciar** ligado.
- **Arquivos entre hosts.** Na aba **Arquivos** você navega em qualquer host e copia arquivos e
  pastas entre quaisquer dois hosts: do PC para o servidor, de um servidor para outro ou dentro do
  mesmo servidor. Dá para pular `node_modules`, `.git` e outras pastas pesadas. **Ligar dois
  servidores** faz um servidor entrar no outro por chave, direto.

O servidor MCP usa a porta `47615` e a ponte do Claude Code a `47616`, só em `127.0.0.1`. Se outro
programa, ou uma segunda cópia do ARGUS, já estiver usando uma delas, o painel ARGUS avisa: feche
esse programa ou remova a outra cópia, e depois desligue e ligue o ARGUS em
**Configurações → Plugins**.
