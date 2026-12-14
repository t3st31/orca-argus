// Servidor MCP (Streamable HTTP, respostas em JSON) só no 127.0.0.1, para os agentes que o Orca
// lança usarem as ferramentas do ARGUS. Recusa pedidos de navegador (cabeçalho Origin), Host
// diferente do esperado (DNS rebinding) e corpo que não é JSON.
import http from 'node:http'
import { textoDoErro } from './util'
import { t } from '../i18n'

export type ResultadoFerramenta = string | { texto: string; erro?: boolean }

export type FerramentaMcp = {
  nome: string
  descricao: string
  esquema: Record<string, unknown>
  executar: (args: Record<string, unknown>, sinal: AbortSignal) => Promise<ResultadoFerramenta>
}

export type EstadoMcp = { ouvindo: boolean; porta: number; erro?: string; portaEmUso?: boolean; chamadas: number; ultimaChamada?: number; ultimaFerramenta?: string }

/** O erro de um servidor local no idioma de agora. "Porta em uso" é traduzido na hora de mostrar:
 *  o worker liga antes de o painel dizer o idioma, e o texto guardado ficaria no idioma do sistema. */
export function erroDoServidor(estado: { erro?: string; portaEmUso?: boolean; porta: number }): string | undefined {
  return estado.portaEmUso ? t('geral.portaEmUso', { porta: estado.porta }) : estado.erro
}

const VERSOES = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_CORPO = 16 * 1024 * 1024

type PedidoRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

/** O que um atendimento MCP precisa: as ferramentas, o texto de instruções e quem avisar. */
export type OpcoesMcp = {
  versao: string
  instrucoes: string
  ferramentas: () => FerramentaMcp[]
  log: (mensagem: string) => void
  /** Uma ferramenta foi chamada (para o contador do painel). */
  aoChamar?: (nome: string) => void
}

function responder(res: http.ServerResponse, status: number, corpo?: unknown, cabecalhos: Record<string, string> = {}): void {
  if (res.headersSent) return
  const texto = corpo === undefined ? '' : JSON.stringify(corpo)
  res.writeHead(status, {
    ...(corpo === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
    'cache-control': 'no-store',
    ...cabecalhos
  })
  res.end(texto)
}

/**
 * Atende um pedido ao endpoint MCP (Streamable HTTP, só POST e respostas em JSON). Quem chama já
 * conferiu o Host, a origem e o caminho.
 */
export async function atenderMcp(req: http.IncomingMessage, res: http.ServerResponse, o: OpcoesMcp): Promise<void> {
  if (req.method !== 'POST') {
    // Sem fluxo SSE do servidor nem sessões: o cliente segue só com POST.
    responder(res, 405, { error: 'method not allowed' }, { allow: 'POST' })
    return
  }
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    responder(res, 415, { error: 'content-type must be application/json' })
    return
  }
  let corpo = ''
  let tamanho = 0
  try {
    for await (const pedaco of req) {
      tamanho += (pedaco as Buffer).length
      if (tamanho > MAX_CORPO) {
        responder(res, 413, { error: 'body too large' })
        req.destroy()
        return
      }
      corpo += (pedaco as Buffer).toString('utf8')
    }
  } catch {
    return
  }
  let mensagem: PedidoRpc | PedidoRpc[]
  try {
    mensagem = JSON.parse(corpo) as PedidoRpc | PedidoRpc[]
  } catch {
    responder(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const controle = new AbortController()
  res.on('close', () => {
    if (!res.writableFinished) controle.abort()
  })
  const lista = Array.isArray(mensagem) ? mensagem : [mensagem]
  const respostas = (await Promise.all(lista.map((m) => processarMcp(m, controle.signal, o)))).filter((r) => r !== null)
  if (!respostas.length) {
    responder(res, 202)
    return
  }
  responder(res, 200, Array.isArray(mensagem) ? respostas : respostas[0])
}

async function processarMcp(m: PedidoRpc, sinal: AbortSignal, o: OpcoesMcp): Promise<Record<string, unknown> | null> {
  const temId = m && typeof m === 'object' && 'id' in m && m.id !== undefined
  const id = temId ? (m.id ?? null) : null
  const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id, result })
  const falha = (code: number, message: string): Record<string, unknown> => ({ jsonrpc: '2.0', id, error: { code, message } })
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return temId ? falha(-32600, 'Invalid Request') : null
  // Notificação (sem id): não tem resposta.
  if (!temId) return null
  switch (m.method) {
    case 'initialize': {
      const pedida = typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : ''
      return ok({
        protocolVersion: VERSOES.includes(pedida) ? pedida : VERSOES[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'argus', title: 'ARGUS for Orca', version: o.versao },
        instructions: o.instrucoes
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({
        tools: o.ferramentas().map((f) => ({ name: f.nome, description: f.descricao, inputSchema: f.esquema }))
      })
    case 'tools/call': {
      const nome = typeof m.params?.name === 'string' ? m.params.name : ''
      const args = (m.params?.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {}) as Record<string, unknown>
      const ferramenta = o.ferramentas().find((f) => f.nome === nome)
      if (!ferramenta) return falha(-32602, `Unknown tool: ${nome}`)
      o.aoChamar?.(nome)
      try {
        const r = await ferramenta.executar(args, sinal)
        const texto = typeof r === 'string' ? r : r.texto
        return ok({ content: [{ type: 'text', text: texto }], isError: typeof r === 'string' ? false : r.erro === true })
      } catch (erro) {
        o.log(`MCP ${nome}: ${textoDoErro(erro)}`)
        return ok({ content: [{ type: 'text', text: `Error: ${textoDoErro(erro)}` }], isError: true })
      }
    }
    case 'resources/list':
      return ok({ resources: [] })
    case 'prompts/list':
      return ok({ prompts: [] })
    default:
      return falha(-32601, `Method not found: ${m.method}`)
  }
}

export class ServidorMcp {
  estado: EstadoMcp
  private servidor: http.Server | null = null

  constructor(
    private readonly opcoes: {
      porta: number
      versao: string
      instrucoes: string
      ferramentas: () => FerramentaMcp[]
      log: (mensagem: string) => void
      aoChamar?: () => void
    }
  ) {
    this.estado = { ouvindo: false, porta: opcoes.porta, chamadas: 0 }
  }

  get url(): string {
    return `http://127.0.0.1:${this.opcoes.porta}/mcp`
  }

  async iniciar(): Promise<void> {
    // A porta pode estar presa por alguns instantes depois de uma recarga do worker.
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      await this.tentarIniciar()
      if (this.estado.ouvindo || !this.estado.portaEmUso) return
      await new Promise((r) => setTimeout(r, 750))
    }
  }

  private tentarIniciar(): Promise<void> {
    if (this.servidor) return Promise.resolve()
    return new Promise((resolve) => {
      const servidor = http.createServer((req, res) => void this.atender(req, res))
      servidor.requestTimeout = 0
      servidor.headersTimeout = 30_000
      servidor.keepAliveTimeout = 5_000
      servidor.once('error', (erro: NodeJS.ErrnoException) => {
        const portaEmUso = erro.code === 'EADDRINUSE'
        this.estado = {
          ...this.estado,
          ouvindo: false,
          portaEmUso,
          erro: portaEmUso ? t('geral.portaEmUso', { porta: this.opcoes.porta }) : textoDoErro(erro)
        }
        this.opcoes.log(`MCP: ${this.estado.erro}`)
        this.servidor = null
        resolve()
      })
      servidor.listen(this.opcoes.porta, '127.0.0.1', () => {
        this.servidor = servidor
        const endereco = servidor.address()
        if (endereco && typeof endereco === 'object') this.opcoes.porta = endereco.port
        this.estado = { ...this.estado, ouvindo: true, porta: this.opcoes.porta, erro: undefined, portaEmUso: false }
        this.opcoes.log(`MCP ouvindo em ${this.url}`)
        resolve()
      })
    })
  }

  parar(): Promise<void> {
    const s = this.servidor
    this.servidor = null
    this.estado = { ...this.estado, ouvindo: false }
    if (!s) return Promise.resolve()
    return new Promise((resolve) => {
      s.close(() => resolve())
      s.closeAllConnections?.()
      setTimeout(resolve, 1000)
    })
  }

  private async atender(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const porta = this.opcoes.porta
    const host = (req.headers.host ?? '').toLowerCase()
    if (host !== `127.0.0.1:${porta}` && host !== `localhost:${porta}` && host !== `[::1]:${porta}`) {
      responder(res, 403, { error: 'forbidden host' })
      return
    }
    if (req.headers.origin !== undefined) {
      responder(res, 403, { error: 'browser requests are not accepted' })
      return
    }
    if ((req.url ?? '').split('?')[0] !== '/mcp') {
      responder(res, 404, { error: 'not found' })
      return
    }
    await atenderMcp(req, res, {
      versao: this.opcoes.versao,
      instrucoes: this.opcoes.instrucoes,
      ferramentas: this.opcoes.ferramentas,
      log: this.opcoes.log,
      aoChamar: (nome) => this.contar(nome)
    })
  }

  /** Conta uma chamada (também as que chegam pelos túneis dos servidores). */
  contar(nome: string): void {
    this.estado = { ...this.estado, chamadas: this.estado.chamadas + 1, ultimaChamada: Date.now(), ultimaFerramenta: nome }
    this.opcoes.aoChamar?.()
  }
}
