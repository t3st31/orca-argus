// Agentes do Orca (Claude Code, Codex, Gemini…) como subagentes: lança num workspace (ou num
// worktree novo), acompanha o status e lê o relatório final no terminal, entre dois marcadores
// únicos por tarefa.
import { rodarOrca } from './orcaCli'

/** O pedaço da API do Orca que a orquestração usa (o worker passa `orca.host`). */
export type PonteOrca = {
  chamar<T = unknown>(metodo: string, params?: unknown): Promise<T>
  tem(metodo: string): boolean
}

export type EstadoAgente = 'working' | 'blocked' | 'waiting' | 'done'

export type AgenteInstalado = { id: string; nome: string; padrao: boolean }

/** Os agentes que o Orca acha neste computador ou, com `ambiente`, num servidor Orca (o de um host SSH). */
export async function agentesInstalados(cli = '', ambiente?: string): Promise<AgenteInstalado[]> {
  const args = ['agent', 'installed', ...(ambiente ? ['--environment', ambiente] : [])]
  const r = (await rodarOrca(args, { preferido: cli, timeoutMs: ambiente ? 45_000 : 20_000 })) as {
    agents?: { id?: string; name?: string; default?: boolean }[]
  }
  return (r?.agents ?? [])
    .filter((a) => typeof a.id === 'string' && a.id)
    .map((a) => ({ id: a.id as string, nome: a.name || (a.id as string), padrao: a.default === true }))
}

export function marcadores(nonce: string): { inicio: string; fim: string } {
  return { inicio: `@@ARGUS-${nonce}@@`, fim: `@@END-${nonce}@@` }
}

/** Instrução que vai no fim do prompt: os marcadores ficam no meio da frase de propósito, para o eco
 *  do prompt no terminal nunca parecer um relatório. */
export function instrucaoDeRelatorio(nonce: string): string {
  const { inicio, fim } = marcadores(nonce)
  return `When you finish (or get blocked), print your final report between a line containing only ${inicio}, then the report, then a line containing only ${fim} (nothing else on those two lines). Print it as plain text in your reply, not inside a file.`
}

// Enfeites que as TUIs dos agentes põem no começo das linhas (marcadores de resposta, bordas, citação).
const ENFEITE_INICIAL = /^[\s⏺●•◆◇▶►›>│┃|*+-]*/
const ENFEITE_FINAL = /[\s│┃|]*$/

function linhaLimpa(linha: string): string {
  return linha.replace(ENFEITE_INICIAL, '').replace(ENFEITE_FINAL, '')
}

export type Relatorio = { texto: string; blocos: number }

/** Acha o último relatório completo entre os marcadores. `blocos` conta quantos já apareceram. */
export function extrairRelatorio(saida: string, nonce: string): Relatorio | null {
  const { inicio, fim } = marcadores(nonce)
  const linhas = saida.split(/\r?\n/)
  const blocos: string[] = []
  let dentro: string[] | null = null
  for (const linha of linhas) {
    const limpa = linhaLimpa(linha)
    if (limpa === inicio) {
      dentro = []
      continue
    }
    if (limpa === fim && dentro) {
      blocos.push(desindentar(dentro).join('\n').trim())
      dentro = null
      continue
    }
    dentro?.push(linha)
  }
  if (!blocos.length) return null
  return { texto: blocos[blocos.length - 1], blocos: blocos.length }
}

function desindentar(linhas: string[]): string[] {
  const uteis = linhas.filter((l) => l.trim())
  const recuo = uteis.length ? Math.min(...uteis.map((l) => /^[\s⏺●•│┃]*/.exec(l)?.[0].length ?? 0)) : 0
  return linhas.map((l) => l.slice(recuo).replace(ENFEITE_FINAL, ''))
}

/** Últimas linhas úteis do terminal, para quando o agente terminou sem o relatório. */
export function finalDoTerminal(saida: string, linhas = 80): string {
  const uteis = saida
    .split(/\r?\n/)
    .map((l) => l.replace(ENFEITE_FINAL, ''))
    .filter((l) => !/^[\s─━═╭╮╰╯┌┐└┘─-]*$/.test(l))
  return uteis.slice(-linhas).join('\n').trim()
}

export async function lancarAgente(
  ponte: PonteOrca,
  dados: { workspaceId: string; agente: string; prompt: string; isolar?: { projectId: string; hostId?: string; nome: string } }
): Promise<{ terminalId: string; workspaceId: string }> {
  if (dados.isolar) {
    const r = await ponte.chamar<{ workspaceId: string; terminalId?: string }>('workspace.create', {
      projectId: dados.isolar.projectId,
      ...(dados.isolar.hostId ? { hostId: dados.isolar.hostId } : {}),
      name: dados.isolar.nome,
      agent: dados.agente,
      prompt: dados.prompt,
      open: false
    })
    if (r.terminalId) return { terminalId: r.terminalId, workspaceId: r.workspaceId }
    // Sem terminal devolvido: lança no workspace novo.
    const l = await ponte.chamar<{ terminalId: string }>('agent.launch', { workspaceId: r.workspaceId, agent: dados.agente, prompt: dados.prompt })
    return { terminalId: l.terminalId, workspaceId: r.workspaceId }
  }
  const r = await ponte.chamar<{ terminalId: string }>('agent.launch', { workspaceId: dados.workspaceId, agent: dados.agente, prompt: dados.prompt })
  return { terminalId: r.terminalId, workspaceId: dados.workspaceId }
}

export async function estadoDoAgente(ponte: PonteOrca, workspaceId: string, terminalId: string): Promise<EstadoAgente | null> {
  try {
    const r = await ponte.chamar<{ agents: { terminalId: string | null; state: EstadoAgente }[] }>('agents.list', { workspaceId })
    return r.agents.find((a) => a.terminalId === terminalId)?.state ?? null
  } catch {
    return null
  }
}

export async function lerTerminal(ponte: PonteOrca, terminalId: string, maxLinhas = 2000): Promise<string> {
  const r = await ponte.chamar<{ lines: string[] }>('terminal.read', { terminalId, maxLines: maxLinhas })
  return (r.lines ?? []).join('\n')
}

/** Manda uma mensagem de uma linha só (Enter no meio enviaria pela metade nas TUIs). */
export async function enviarAoAgente(ponte: PonteOrca, terminalId: string, texto: string): Promise<boolean> {
  const umaLinha = texto.replace(/\r?\n+/g, ' | ').replace(/\s+/g, ' ').trim()
  const r = await ponte.chamar<{ accepted: boolean }>('terminal.sendText', { terminalId, text: umaLinha, enter: true })
  return r.accepted
}
