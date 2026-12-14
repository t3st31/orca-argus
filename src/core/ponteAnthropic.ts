// Ponte local Anthropic → OpenAI: o Claude Code fala a Messages API da Anthropic; aqui o pedido
// vira Chat Completions para qualquer provedor compatível com OpenAI (OpenRouter, Groq, Gemini,
// Ollama…) e a resposta volta no formato da Anthropic, com streaming e ferramentas. Só no
// 127.0.0.1 e só com o token que o plugin passa ao Claude Code no lançamento.
import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { ProvedorPronto, RegistroProvedores } from './provedores'
import { lerSse } from './chat'
import { textoDoErro } from './util'
import { t } from '../i18n'

type Bloco = { type: string; [k: string]: unknown }
type MensagemAnthropic = { role: 'user' | 'assistant'; content: string | Bloco[] }
type PedidoAnthropic = {
  model: string
  max_tokens?: number
  system?: string | Bloco[]
  messages: MensagemAnthropic[]
  tools?: { name: string; description?: string; input_schema?: unknown; type?: string }[]
  tool_choice?: { type: 'auto' | 'any' | 'tool' | 'none'; name?: string }
  temperature?: number
  top_p?: number
  stop_sequences?: string[]
  stream?: boolean
}

type ParteOpenAi = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
type MensagemOpenAi =
  | { role: 'system' | 'user'; content: string | ParteOpenAi[] }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string }

const NOME_VALIDO = /^[a-zA-Z0-9_-]{1,64}$/

function hashCurto(texto: string): string {
  let h = 2166136261
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36).slice(0, 6)
}

/** Nome de ferramenta que qualquer gateway aceita (como no ARGUS: volta ao nome original na resposta). */
export function nomeSeguro(nome: string): string {
  if (NOME_VALIDO.test(nome)) return nome
  let seguro = nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!seguro) seguro = 'tool'
  const sufixo = `_${hashCurto(nome)}`
  return (seguro.length + sufixo.length > 64 ? seguro.slice(0, 64 - sufixo.length) : seguro) + sufixo
}

function textoDosBlocos(conteudo: string | Bloco[] | undefined): string {
  if (!conteudo) return ''
  if (typeof conteudo === 'string') return conteudo
  return conteudo
    .map((b) => (b.type === 'text' ? String(b.text ?? '') : b.type === 'image' ? '[image]' : b.type === 'document' ? '[document omitted]' : ''))
    .filter(Boolean)
    .join('\n')
}

function imagemParaUrl(b: Bloco): string | null {
  const fonte = b.source as { type?: string; media_type?: string; data?: string; url?: string } | undefined
  if (!fonte) return null
  if (fonte.type === 'base64' && fonte.data) return `data:${fonte.media_type ?? 'image/png'};base64,${fonte.data}`
  if (fonte.type === 'url' && fonte.url) return fonte.url
  return null
}

/** Converte o pedido da Anthropic para Chat Completions. Devolve também o mapa de nomes de ferramentas. */
export function paraOpenAi(p: PedidoAnthropic, modelo: string, openAiOficial: boolean): { corpo: Record<string, unknown>; nomes: Map<string, string> } {
  const nomes = new Map<string, string>()
  const msgs: MensagemOpenAi[] = []
  const sistema = textoDosBlocos(p.system)
  if (sistema) msgs.push({ role: 'system', content: sistema })
  for (const m of p.messages ?? []) {
    if (typeof m.content === 'string') {
      msgs.push(m.role === 'user' ? { role: 'user', content: m.content } : { role: 'assistant', content: m.content })
      continue
    }
    if (m.role === 'assistant') {
      const texto = m.content
        .filter((b) => b.type === 'text')
        .map((b) => String(b.text ?? ''))
        .join('')
      const chamadas = m.content
        .filter((b) => b.type === 'tool_use')
        .map((b) => {
          const original = String(b.name ?? '')
          const seguro = nomeSeguro(original)
          nomes.set(seguro, original)
          return { id: String(b.id ?? ''), type: 'function' as const, function: { name: seguro, arguments: JSON.stringify(b.input ?? {}) } }
        })
      if (!texto && !chamadas.length) continue
      msgs.push({ role: 'assistant', content: texto || null, ...(chamadas.length ? { tool_calls: chamadas } : {}) })
      continue
    }
    // user: resultados de ferramenta viram mensagens "tool" (antes do texto do usuário).
    const partes: ParteOpenAi[] = []
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const conteudo = textoDosBlocos(b.content as string | Bloco[] | undefined) || '(no output)'
        msgs.push({ role: 'tool', tool_call_id: String(b.tool_use_id ?? ''), content: b.is_error ? `ERROR: ${conteudo}` : conteudo })
      } else if (b.type === 'text' && String(b.text ?? '').trim()) {
        partes.push({ type: 'text', text: String(b.text) })
      } else if (b.type === 'image') {
        const url = imagemParaUrl(b)
        if (url) partes.push({ type: 'image_url', image_url: { url } })
      } else if (b.type === 'document') {
        partes.push({ type: 'text', text: '[document omitted]' })
      }
    }
    if (partes.length) msgs.push({ role: 'user', content: partes.every((x) => x.type === 'text') ? partes.map((x) => (x as { text: string }).text).join('\n') : partes })
  }
  // Gateways recusam conversa que não começa pelo usuário.
  const primeira = msgs.findIndex((x) => x.role !== 'system')
  if (primeira >= 0 && msgs[primeira].role !== 'user') msgs.splice(primeira, 0, { role: 'user', content: '(continue)' })

  const corpo: Record<string, unknown> = { model: modelo, messages: msgs, stream: p.stream === true }
  if (p.stream) corpo.stream_options = { include_usage: true }
  if (p.max_tokens) corpo[openAiOficial ? 'max_completion_tokens' : 'max_tokens'] = p.max_tokens
  if (p.temperature !== undefined) corpo.temperature = p.temperature
  if (p.top_p !== undefined) corpo.top_p = p.top_p
  if (p.stop_sequences?.length) corpo.stop = p.stop_sequences.slice(0, 4)
  const ferramentas = (p.tools ?? []).filter((f) => f.name && (!f.type || f.type === 'custom'))
  if (ferramentas.length) {
    corpo.tools = ferramentas.map((f) => {
      const seguro = nomeSeguro(f.name)
      nomes.set(seguro, f.name)
      return { type: 'function', function: { name: seguro, description: (f.description ?? '').slice(0, 1024), parameters: f.input_schema ?? { type: 'object', properties: {} } } }
    })
    const escolha = p.tool_choice
    if (escolha?.type === 'any') corpo.tool_choice = 'required'
    else if (escolha?.type === 'none') corpo.tool_choice = 'none'
    else if (escolha?.type === 'tool' && escolha.name) corpo.tool_choice = { type: 'function', function: { name: nomeSeguro(escolha.name) } }
  }
  return { corpo, nomes }
}

function motivoDeParada(finish: string | null | undefined): string {
  if (finish === 'length') return 'max_tokens'
  if (finish === 'tool_calls' || finish === 'function_call') return 'tool_use'
  return 'end_turn'
}

function erroAnthropic(status: number, mensagem: string): { status: number; corpo: unknown } {
  const tipo =
    status === 401 || status === 403
      ? 'authentication_error'
      : status === 429
        ? 'rate_limit_error'
        : status === 400 || status === 404 || status === 422
          ? 'invalid_request_error'
          : status === 529 || status === 503
            ? 'overloaded_error'
            : 'api_error'
  return { status: status >= 400 ? status : 500, corpo: { type: 'error', error: { type: tipo, message: mensagem } } }
}

function igual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export type EstadoPonte = { ouvindo: boolean; porta: number; erro?: string; portaEmUso?: boolean; pedidos: number; ultimoPedido?: number; ultimoErro?: string }

export class PonteAnthropic {
  estado: EstadoPonte
  private servidor: http.Server | null = null

  constructor(
    private readonly opcoes: { porta: number; token: () => string; provedores: RegistroProvedores; log: (m: string) => void }
  ) {
    this.estado = { ouvindo: false, porta: opcoes.porta, pedidos: 0 }
  }

  baseUrl(provedorId: string): string {
    return `http://127.0.0.1:${this.opcoes.porta}/p/${encodeURIComponent(provedorId)}`
  }

  async iniciar(): Promise<void> {
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      await this.tentarIniciar()
      if (this.estado.ouvindo || !this.estado.portaEmUso) return
      await new Promise((r) => setTimeout(r, 750))
    }
  }

  private tentarIniciar(): Promise<void> {
    if (this.servidor) return Promise.resolve()
    return new Promise((resolve) => {
      const s = http.createServer((req, res) => void this.atender(req, res))
      s.requestTimeout = 0
      s.headersTimeout = 30_000
      s.once('error', (erro: NodeJS.ErrnoException) => {
        const portaEmUso = erro.code === 'EADDRINUSE'
        this.estado = { ...this.estado, ouvindo: false, portaEmUso, erro: portaEmUso ? t('geral.portaEmUso', { porta: this.opcoes.porta }) : textoDoErro(erro) }
        this.opcoes.log(`ponte: ${this.estado.erro}`)
        resolve()
      })
      s.listen(this.opcoes.porta, '127.0.0.1', () => {
        this.servidor = s
        const endereco = s.address()
        if (endereco && typeof endereco === 'object') this.opcoes.porta = endereco.port
        this.estado = { ...this.estado, ouvindo: true, porta: this.opcoes.porta, erro: undefined, portaEmUso: false }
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

  private json(res: http.ServerResponse, status: number, corpo: unknown): void {
    if (res.headersSent) return
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(corpo))
  }

  private async atender(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const porta = this.opcoes.porta
    const host = (req.headers.host ?? '').toLowerCase()
    if (host !== `127.0.0.1:${porta}` && host !== `localhost:${porta}`) return this.json(res, 403, erroAnthropic(403, 'forbidden host').corpo)
    if (req.headers.origin !== undefined) return this.json(res, 403, erroAnthropic(403, 'browser requests are not accepted').corpo)
    const token = this.opcoes.token()
    const enviado = String(req.headers['x-api-key'] ?? '') || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    if (!token || !enviado || !igual(enviado, token)) return this.json(res, 401, erroAnthropic(401, 'invalid ARGUS bridge token').corpo)
    const m = /^\/p\/([^/]+)(\/v1\/[a-z_/]+)$/.exec((req.url ?? '').split('?')[0])
    if (!m) return this.json(res, 404, erroAnthropic(404, 'not found').corpo)
    const provedorId = decodeURIComponent(m[1])
    const rota = m[2]
    let p: ProvedorPronto
    try {
      p = this.opcoes.provedores.pronto(provedorId)
    } catch (erro) {
      return this.json(res, 404, erroAnthropic(404, textoDoErro(erro)).corpo)
    }
    if (req.method === 'GET' && rota === '/v1/models') {
      return this.json(res, 200, {
        data: [p.modeloPadrao, ...p.modelos].filter(Boolean).map((id) => ({ type: 'model', id, display_name: id, created_at: new Date(0).toISOString() })),
        has_more: false
      })
    }
    if (req.method !== 'POST') return this.json(res, 405, erroAnthropic(405, 'method not allowed').corpo)
    let bruto = ''
    for await (const pedaco of req) bruto += (pedaco as Buffer).toString('utf8')
    let pedido: PedidoAnthropic
    try {
      pedido = JSON.parse(bruto) as PedidoAnthropic
    } catch {
      return this.json(res, 400, erroAnthropic(400, 'invalid JSON').corpo)
    }
    if (rota === '/v1/messages/count_tokens') return this.json(res, 200, { input_tokens: Math.ceil(bruto.length / 3.5) })
    if (rota !== '/v1/messages') return this.json(res, 404, erroAnthropic(404, 'not found').corpo)
    this.estado = { ...this.estado, pedidos: this.estado.pedidos + 1, ultimoPedido: Date.now() }
    const controle = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) controle.abort()
    })
    try {
      await this.encaminhar(p, pedido, res, controle.signal)
    } catch (erro) {
      const msg = textoDoErro(erro)
      this.estado = { ...this.estado, ultimoErro: msg }
      this.opcoes.log(`ponte ${p.nome}: ${msg}`)
      if (!res.headersSent) this.json(res, 502, erroAnthropic(502, msg).corpo)
      else res.end()
    }
  }

  private async chamarUpstream(p: ProvedorPronto, corpo: Record<string, unknown>, sinal: AbortSignal): Promise<Response> {
    const cabecalhos: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    if (p.chave) cabecalhos.authorization = `Bearer ${p.chave}`
    if (p.presetId === 'openrouter') {
      cabecalhos['http-referer'] = 'https://orca.dev/plugins'
      cabecalhos['x-title'] = 'ARGUS for Orca'
    }
    const tentar = (c: Record<string, unknown>): Promise<Response> =>
      fetch(`${p.baseUrl}/chat/completions`, { method: 'POST', headers: cabecalhos, body: JSON.stringify(c), signal: sinal })
    let r = await tentar(corpo)
    if (r.status === 400) {
      const texto = await r.text().catch(() => '')
      // Limites e campos que alguns servidores não aceitam: tenta uma vez sem eles.
      if (/max_tokens|max_completion_tokens|stream_options|temperature|top_p|stop|tool_choice|too large|maximum/i.test(texto)) {
        const { max_tokens: _a, max_completion_tokens: _b, stream_options: _c, temperature: _d, top_p: _e, stop: _f, tool_choice: _g, ...resto } = corpo
        r = await tentar(resto)
      } else {
        return new Response(texto, { status: 400, headers: { 'content-type': 'application/json' } })
      }
    }
    return r
  }

  private async encaminhar(p: ProvedorPronto, pedido: PedidoAnthropic, res: http.ServerResponse, sinal: AbortSignal): Promise<void> {
    const modelo = pedido.model || p.modeloPadrao || p.modelos[0] || ''
    const { corpo, nomes } = paraOpenAi(pedido, modelo, /api\.openai\.com/i.test(p.baseUrl))
    const resposta = await this.chamarUpstream(p, corpo, sinal)
    if (!resposta.ok) {
      const texto = await resposta.text().catch(() => '')
      let msg = texto.slice(0, 1000)
      try {
        const j = JSON.parse(texto) as { error?: { message?: string } | string }
        msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? msg
      } catch {
        // texto puro
      }
      const e = erroAnthropic(resposta.status, `${p.nome}: ${msg}`)
      this.estado = { ...this.estado, ultimoErro: `${resposta.status} ${msg.slice(0, 200)}` }
      return this.json(res, e.status, e.corpo)
    }
    const id = `msg_argus_${Date.now().toString(36)}`
    const restaurar = (nome: string): string => nomes.get(nome) ?? nome
    const ehFluxo = (resposta.headers.get('content-type') ?? '').includes('event-stream')

    if (!pedido.stream) {
      const j = (ehFluxo ? await juntarFluxo(resposta) : await resposta.json()) as RespostaOpenAi
      const escolha = j.choices?.[0]
      const conteudo: Bloco[] = []
      if (escolha?.message?.content) conteudo.push({ type: 'text', text: escolha.message.content })
      for (const c of escolha?.message?.tool_calls ?? []) {
        let input: unknown = {}
        try {
          input = JSON.parse(c.function?.arguments || '{}')
        } catch {
          input = { _raw: c.function?.arguments }
        }
        conteudo.push({ type: 'tool_use', id: c.id || `toolu_${hashCurto(String(Math.random()))}`, name: restaurar(c.function?.name ?? ''), input })
      }
      return this.json(res, 200, {
        id,
        type: 'message',
        role: 'assistant',
        model: modelo,
        content: conteudo,
        stop_reason: motivoDeParada(escolha?.finish_reason),
        stop_sequence: null,
        usage: { input_tokens: j.usage?.prompt_tokens ?? 0, output_tokens: j.usage?.completion_tokens ?? 0 }
      })
    }

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    const enviar = (evento: string, dados: unknown): void => {
      res.write(`event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`)
    }
    enviar('message_start', {
      type: 'message_start',
      message: { id, type: 'message', role: 'assistant', model: modelo, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }
    })
    const batida = setInterval(() => enviar('ping', { type: 'ping' }), 15_000)
    let indice = -1
    let aberto: 'text' | 'tool' | null = null
    const ferramentasPorIndice = new Map<number, number>()
    let parada: string | null = null
    let entrada = 0
    let saida = 0
    const fechar = (): void => {
      if (aberto) enviar('content_block_stop', { type: 'content_block_stop', index: indice })
      aberto = null
    }
    const processar = (j: RespostaOpenAi): void => {
      if (j.usage) {
        entrada = j.usage.prompt_tokens ?? entrada
        saida = j.usage.completion_tokens ?? saida
      }
      const escolha = j.choices?.[0]
      if (!escolha) return
      const delta = escolha.delta ?? escolha.message
      if (delta?.content) {
        if (aberto !== 'text') {
          fechar()
          indice++
          aberto = 'text'
          enviar('content_block_start', { type: 'content_block_start', index: indice, content_block: { type: 'text', text: '' } })
        }
        enviar('content_block_delta', { type: 'content_block_delta', index: indice, delta: { type: 'text_delta', text: delta.content } })
      }
      for (const c of delta?.tool_calls ?? []) {
        const pos = typeof c.index === 'number' ? c.index : 0
        if (!ferramentasPorIndice.has(pos)) {
          fechar()
          indice++
          aberto = 'tool'
          ferramentasPorIndice.set(pos, indice)
          enviar('content_block_start', {
            type: 'content_block_start',
            index: indice,
            content_block: { type: 'tool_use', id: c.id || `toolu_${hashCurto(`${id}${pos}`)}`, name: restaurar(c.function?.name ?? ''), input: {} }
          })
        }
        const args = c.function?.arguments
        if (args) enviar('content_block_delta', { type: 'content_block_delta', index: ferramentasPorIndice.get(pos), delta: { type: 'input_json_delta', partial_json: args } })
      }
      if (escolha.finish_reason) parada = escolha.finish_reason
    }
    try {
      if (ehFluxo) {
        await lerSse(
          resposta,
          () => undefined,
          (_e, dados) => {
            if (dados === '[DONE]') return
            try {
              processar(JSON.parse(dados) as RespostaOpenAi)
            } catch {
              // pedaço que não é JSON: ignora
            }
          }
        )
      } else {
        processar((await resposta.json()) as RespostaOpenAi)
      }
    } finally {
      clearInterval(batida)
    }
    fechar()
    enviar('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: motivoDeParada(parada ?? (ferramentasPorIndice.size ? 'tool_calls' : 'stop')), stop_sequence: null },
      usage: { input_tokens: entrada, output_tokens: saida }
    })
    enviar('message_stop', { type: 'message_stop' })
    res.end()
  }
}

type RespostaOpenAi = {
  choices?: {
    delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }
    message?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }
    finish_reason?: string | null
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/** Servidor que respondeu em fluxo para um pedido sem fluxo: junta tudo numa resposta só. */
async function juntarFluxo(resposta: Response): Promise<RespostaOpenAi> {
  let texto = ''
  let finish: string | null = null
  const chamadas = new Map<number, { id?: string; function: { name: string; arguments: string } }>()
  let usage: RespostaOpenAi['usage']
  await lerSse(
    resposta,
    () => undefined,
    (_e, dados) => {
      if (dados === '[DONE]') return
      try {
        const j = JSON.parse(dados) as RespostaOpenAi
        const d = j.choices?.[0]?.delta
        if (d?.content) texto += d.content
        for (const c of d?.tool_calls ?? []) {
          const pos = c.index ?? 0
          const atual = chamadas.get(pos) ?? { id: c.id, function: { name: '', arguments: '' } }
          if (c.id) atual.id = c.id
          if (c.function?.name) atual.function.name += c.function.name
          if (c.function?.arguments) atual.function.arguments += c.function.arguments
          chamadas.set(pos, atual)
        }
        if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason ?? null
        if (j.usage) usage = j.usage
      } catch {
        // ignora
      }
    }
  )
  return { choices: [{ message: { content: texto, tool_calls: [...chamadas.values()] }, finish_reason: finish }], usage }
}
