// As ferramentas do ARGUS para os agentes de um servidor SSH. O Orca do servidor (o orcad) não roda
// plugins e a lista de servidores MCP dele é outra, então os agentes de lá não recebem o MCP do
// ARGUS. Aqui o ARGUS se registra, com o nome "argus-orca", na configuração de cada agente instalado
// no servidor: o endereço é o túnel daquele servidor (127.0.0.1:<porta>/mcp, que chega à ponte deste
// computador) e o cabeçalho leva um token só daquele servidor. O Orca junta a configuração do
// próprio agente com a dele a cada lançamento, então o registro vale também nos workspaces SSH.
// Os formatos seguem os que o próprio Orca lê em cada agente (agent-mcp-config-locations do Orca).
import { aspas, type CanalRemoto, type SondagemPi } from './piRemoto'
import { textoDoErro } from './util'

export const NOME_MCP_SERVIDOR = 'argus-orca'

export type AgenteMcp = 'claude' | 'codex' | 'gemini' | 'antigravity' | 'opencode' | 'cursor' | 'droid' | 'amp'

export const NOMES_AGENTES_MCP: Record<AgenteMcp, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  droid: 'Droid',
  amp: 'Amp'
}

export type RegistroMcp = { agente: AgenteMcp; ok: boolean; arquivo?: string; erro?: string }

type Cabecalhos = Record<string, string>

// ---------- Codex: um bloco marcado no config.toml ----------

const INICIO_CODEX = `# >>> ARGUS for Orca (${NOME_MCP_SERVIDOR})`
const FIM_CODEX = `# <<< ARGUS for Orca (${NOME_MCP_SERVIDOR})`

export function blocoCodex(url: string, cabecalhos: Cabecalhos): string {
  // Strings básicas do TOML: o JSON de um texto ASCII é uma string TOML válida.
  const tabela = Object.entries(cabecalhos)
    .map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`)
    .join(', ')
  return [
    INICIO_CODEX,
    '# The tools of the ARGUS plugin for Orca, for the agents on this server. ARGUS rewrites this block.',
    `[mcp_servers.${NOME_MCP_SERVIDOR}]`,
    `url = ${JSON.stringify(url)}`,
    `http_headers = { ${tabela} }`,
    FIM_CODEX
  ].join('\n')
}

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * O config.toml do Codex com o bloco do ARGUS no lugar (`bloco` null tira). O bloco vai no fim do
 * arquivo: uma tabela no fim nunca prende chaves soltas da pessoa. `novo` só quando precisa escrever.
 */
export function mesclarCodex(original: string | null, bloco: string | null): { novo?: string; erro?: string } {
  const texto = (original ?? '').replace(/\r\n/g, '\n')
  const semBloco = texto.replace(new RegExp(`\\n*${escRe(INICIO_CODEX)}[\\s\\S]*?${escRe(FIM_CODEX)}\\n?`, 'g'), '\n')
  // Uma tabela com o mesmo nome feita por outra pessoa: duas tabelas iguais quebrariam o arquivo.
  if (bloco && new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*"?${escRe(NOME_MCP_SERVIDOR)}"?\\s*\\]`, 'm').test(semBloco)) {
    return { erro: `config.toml already has [mcp_servers.${NOME_MCP_SERVIDOR}] that ARGUS did not write` }
  }
  // Nada do ARGUS no arquivo e nada para pôr: não reescreve.
  if (!bloco && semBloco === texto) return {}
  const base = semBloco.replace(/\s+$/, '')
  const novo = bloco ? `${base}${base ? '\n\n' : ''}${bloco}\n` : base ? `${base}\n` : ''
  if (novo === texto || (original === null && !bloco)) return {}
  return { novo }
}

// ---------- os agentes de JSON ----------

type DestinoJson = { agente: AgenteMcp; arquivo: string; caminho: (raiz: Record<string, unknown>) => string[]; entrada: (url: string, cabecalhos: Cabecalhos) => Record<string, unknown> }

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Onde cada agente de JSON guarda os servidores e como escreve um servidor HTTP com cabeçalhos. */
export function destinosJson(s: Pick<SondagemPi, 'home' | 'xdgConfig'>): DestinoJson[] {
  const home = s.home ?? '~'
  const xdg = s.xdgConfig || `${home}/.config`
  return [
    // O Gemini lê "url" como SSE; streamable HTTP é "httpUrl".
    { agente: 'gemini', arquivo: `${home}/.gemini/settings.json`, caminho: () => ['mcpServers'], entrada: (url, h) => ({ httpUrl: url, headers: h }) },
    { agente: 'antigravity', arquivo: `${home}/.gemini/config/mcp_config.json`, caminho: () => ['mcpServers'], entrada: (url, h) => ({ serverUrl: url, headers: h }) },
    {
      agente: 'opencode',
      arquivo: `${xdg}/opencode/opencode.json`,
      // O OpenCode 2 guarda os servidores em mcp.servers; o 1, direto em mcp.
      caminho: (raiz) => {
        const servidores = ehObjeto(raiz.mcp) ? raiz.mcp.servers : undefined
        return ehObjeto(servidores) && typeof servidores.type !== 'string' ? ['mcp', 'servers'] : ['mcp']
      },
      entrada: (url, h) => ({ type: 'remote', url, headers: h, enabled: true })
    },
    { agente: 'cursor', arquivo: `${home}/.cursor/mcp.json`, caminho: () => ['mcpServers'], entrada: (url, h) => ({ url, headers: h }) },
    { agente: 'droid', arquivo: `${home}/.factory/mcp.json`, caminho: () => ['mcpServers'], entrada: (url, h) => ({ type: 'http', url, headers: h }) },
    { agente: 'amp', arquivo: `${xdg}/amp/settings.json`, caminho: () => ['amp.mcpServers'], entrada: (url, h) => ({ url, headers: h }) }
  ]
}

/** O JSON do agente com a entrada "argus-orca" no lugar (`entrada` null tira). `novo` só quando muda. */
export function mesclarJsonMcp(
  original: string | null,
  caminho: (raiz: Record<string, unknown>) => string[],
  entrada: Record<string, unknown> | null
): { novo?: string; erro?: string } {
  let raiz: Record<string, unknown> = {}
  if (original !== null && original.trim()) {
    try {
      const lido = JSON.parse(original.replace(/^﻿/, '')) as unknown
      if (!ehObjeto(lido)) throw new Error('not an object')
      raiz = lido
    } catch (erro) {
      // JSON com comentários (JSONC) ou outra coisa: o arquivo da pessoa fica como está.
      return { erro: `not plain JSON (${textoDoErro(erro)})` }
    }
  }
  const chaves = caminho(raiz)
  let alvo: Record<string, unknown> = raiz
  for (const chave of chaves) {
    const proximo = alvo[chave]
    if (proximo === undefined) {
      if (!entrada) return {}
      alvo[chave] = {}
    } else if (!ehObjeto(proximo)) {
      return { erro: `"${chaves.join('.')}" is not an object` }
    }
    alvo = alvo[chave] as Record<string, unknown>
  }
  const antes = JSON.stringify(alvo[NOME_MCP_SERVIDOR] ?? null)
  if (entrada) alvo[NOME_MCP_SERVIDOR] = entrada
  else delete alvo[NOME_MCP_SERVIDOR]
  if (JSON.stringify(alvo[NOME_MCP_SERVIDOR] ?? null) === antes) return {}
  return { novo: `${JSON.stringify(raiz, null, 2)}\n` }
}

// ---------- arquivos no servidor ----------

const LER_ARQUIVO = 'F=$1; if [ -f "$F" ]; then echo ARGUS_EXISTE; cat "$F"; else echo ARGUS_NAO_EXISTE; fi'
// Uma cópia do original na primeira vez; o arquivo final fica só para a pessoa (ele leva um token).
const GRAVAR_ARQUIVO =
  'umask 077; F=$1; D=${F%/*}; mkdir -p "$D" || exit 3; if [ -f "$F" ] && [ ! -e "$F.argus-orca.bak" ]; then cp -p "$F" "$F.argus-orca.bak"; fi; T=$F.argus.$$; cat > "$T" || { rm -f "$T"; exit 4; }; chmod go-rwx "$T" 2>/dev/null; mv -f "$T" "$F" || exit 5; echo ARGUS_GRAVADO'

export async function lerArquivoRemoto(canal: CanalRemoto, arquivo: string): Promise<string | null> {
  const r = await canal.exec(`sh -c ${aspas(LER_ARQUIVO)} argus ${aspas(arquivo)}`, { timeoutMs: 30_000, maxBytes: 16 << 20 })
  if (r.stdout.startsWith('ARGUS_NAO_EXISTE')) return null
  if (r.stdout.startsWith('ARGUS_EXISTE\n')) return r.stdout.slice('ARGUS_EXISTE\n'.length)
  throw new Error((r.stderr || r.stdout).trim().slice(-300) || `exit ${r.codigo}`)
}

export async function gravarArquivoRemoto(canal: CanalRemoto, arquivo: string, texto: string): Promise<void> {
  const r = await canal.exec(`sh -c ${aspas(GRAVAR_ARQUIVO)} argus ${aspas(arquivo)}`, { entrada: texto, timeoutMs: 30_000 })
  if (!r.stdout.includes('ARGUS_GRAVADO')) throw new Error((r.stderr || r.stdout).trim().slice(-300) || `exit ${r.codigo}`)
}

// ---------- Claude Code: pelo próprio CLI ----------

/**
 * O Claude Code regrava o ~/.claude.json o tempo todo: o registro vai pelo CLI dele, no escopo do
 * usuário (vale em todos os projetos daquele servidor).
 */
export function scriptClaude(s: Pick<SondagemPi, 'caminhoLogin'>, claude: string, json: string | null): string {
  return [
    `P=${aspas(s.caminhoLogin ?? '')}`,
    '[ -n "$P" ] && PATH=$P && export PATH',
    `C=${aspas(claude)}`,
    `"$C" mcp remove ${NOME_MCP_SERVIDOR} -s user </dev/null >/dev/null 2>&1`,
    ...(json ? [`"$C" mcp add-json ${NOME_MCP_SERVIDOR} ${aspas(json)} -s user </dev/null 2>&1`, 'printf "\\nARGUS_FIM=%s\\n" "$?"'] : ['printf "\\nARGUS_FIM=0\\n"']),
    ''
  ].join('\n')
}

const fimDe = (saida: string): number | null => {
  const m = /ARGUS_FIM=(\d+)/.exec(saida)
  return m ? Number(m[1]) : null
}

// ---------- registrar e tirar ----------

/**
 * Registra as ferramentas do ARGUS em cada agente instalado no servidor (os que a sondagem achou).
 * `url` é o /mcp do túnel daquele servidor; `token`, o daquele servidor. Um agente que falhar não
 * impede os outros.
 */
export async function registrarMcp(canal: CanalRemoto, s: SondagemPi, url: string, token: string): Promise<RegistroMcp[]> {
  const cabecalhos = { Authorization: `Bearer ${token}` }
  const feitos: RegistroMcp[] = []
  const comandos = s.comandos ?? {}
  const configs = s.configs ?? {}
  // Claude Code: precisa do CLI (o registro vai por ele).
  if (comandos.claude) {
    const json = JSON.stringify({ type: 'http', url, headers: cabecalhos })
    try {
      const r = await canal.exec('sh -s', { entrada: scriptClaude(s, comandos.claude, json), timeoutMs: 90_000 })
      const fim = fimDe(r.stdout)
      feitos.push(fim === 0 ? { agente: 'claude', ok: true, arquivo: 'claude mcp (user)' } : { agente: 'claude', ok: false, erro: `${r.stdout}\n${r.stderr}`.replace(/ARGUS_FIM=\d+/, '').trim().slice(-300) || `exit ${fim}` })
    } catch (erro) {
      feitos.push({ agente: 'claude', ok: false, erro: textoDoErro(erro) })
    }
  }
  // Codex: o comando ou a pasta dele (o Orca copia o ~/.codex/config.toml para a cópia que ele roda).
  if (comandos.codex || configs.codex) {
    const arquivo = `${s.codexHome || `${s.home ?? '~'}/.codex`}/config.toml`
    try {
      const m = mesclarCodex(await lerArquivoRemoto(canal, arquivo), blocoCodex(url, cabecalhos))
      if (m.erro) feitos.push({ agente: 'codex', ok: false, arquivo, erro: m.erro })
      else {
        if (m.novo !== undefined) await gravarArquivoRemoto(canal, arquivo, m.novo)
        feitos.push({ agente: 'codex', ok: true, arquivo })
      }
    } catch (erro) {
      feitos.push({ agente: 'codex', ok: false, arquivo, erro: textoDoErro(erro) })
    }
  }
  for (const d of destinosJson(s)) {
    if (!comandos[d.agente] && !configs[d.agente]) continue
    try {
      const m = mesclarJsonMcp(await lerArquivoRemoto(canal, d.arquivo), d.caminho, d.entrada(url, cabecalhos))
      if (m.erro) feitos.push({ agente: d.agente, ok: false, arquivo: d.arquivo, erro: m.erro })
      else {
        if (m.novo !== undefined) await gravarArquivoRemoto(canal, d.arquivo, m.novo)
        feitos.push({ agente: d.agente, ok: true, arquivo: d.arquivo })
      }
    } catch (erro) {
      feitos.push({ agente: d.agente, ok: false, arquivo: d.arquivo, erro: textoDoErro(erro) })
    }
  }
  return feitos
}

/** Tira o "argus-orca" de todos os agentes do servidor (os arquivos que não existem ficam sem existir). */
export async function tirarMcp(canal: CanalRemoto, s: SondagemPi): Promise<RegistroMcp[]> {
  const feitos: RegistroMcp[] = []
  const comandos = s.comandos ?? {}
  if (comandos.claude) {
    const r = await canal.exec('sh -s', { entrada: scriptClaude(s, comandos.claude, null), timeoutMs: 90_000 }).catch(() => null)
    feitos.push({ agente: 'claude', ok: !!r })
  }
  const arquivoCodex = `${s.codexHome || `${s.home ?? '~'}/.codex`}/config.toml`
  try {
    const original = await lerArquivoRemoto(canal, arquivoCodex)
    const m = mesclarCodex(original, null)
    if (m.novo !== undefined && original !== null) await gravarArquivoRemoto(canal, arquivoCodex, m.novo)
    if (original !== null) feitos.push({ agente: 'codex', ok: true, arquivo: arquivoCodex })
  } catch (erro) {
    feitos.push({ agente: 'codex', ok: false, arquivo: arquivoCodex, erro: textoDoErro(erro) })
  }
  for (const d of destinosJson(s)) {
    try {
      const original = await lerArquivoRemoto(canal, d.arquivo)
      if (original === null) continue
      const m = mesclarJsonMcp(original, d.caminho, null)
      if (m.novo !== undefined) await gravarArquivoRemoto(canal, d.arquivo, m.novo)
      feitos.push({ agente: d.agente, ok: !m.erro, arquivo: d.arquivo, ...(m.erro ? { erro: m.erro } : {}) })
    } catch (erro) {
      feitos.push({ agente: d.agente, ok: false, arquivo: d.arquivo, erro: textoDoErro(erro) })
    }
  }
  return feitos
}
