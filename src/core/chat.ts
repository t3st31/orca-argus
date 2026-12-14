// Conversa com os provedores: API de chat da OpenAI (e as compatíveis) e a Messages API da
// Anthropic, em streaming. Também lista modelos e testa a chave.
import type { DetalheModelo, ProvedorPronto } from './provedores'
import { erroCancelado, foiCancelado, textoDoErro } from './util'
import { t } from '../i18n'

export type Papel = 'system' | 'user' | 'assistant'
export type Mensagem = { role: Papel; content: string }

export type OpcoesChat = {
  signal?: AbortSignal
  maxTokens?: number
  temperatura?: number
  /** Cada pedaço de texto que chega. */
  aoTexto?: (delta: string) => void
  /** Sem nenhum byte por este tempo, desiste (padrão 180 s). */
  ociosoMs?: number
}

export type RespostaChat = { texto: string; modelo: string; entrada?: number; saida?: number; duracaoMs: number; parada?: string }

export class ErroProvedor extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly tipo: 'chave' | 'limite' | 'modelo' | 'rede' | 'servidor' | 'pedido' | 'cancelado' = 'servidor'
  ) {
    super(message)
  }
}

const VERSAO_ANTHROPIC = '2023-06-01'

export function urlAnthropic(base: string, caminho: string): string {
  const b = base.replace(/\/+$/, '')
  return /\/v1$/.test(b) ? `${b}${caminho}` : `${b}/v1${caminho}`
}

function cabecalhos(p: ProvedorPronto): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  if (p.protocolo === 'anthropic') {
    h['anthropic-version'] = VERSAO_ANTHROPIC
    if (p.chave) h['x-api-key'] = p.chave
  } else if (p.chave) {
    h.authorization = `Bearer ${p.chave}`
  }
  if (p.presetId === 'openrouter') {
    h['http-referer'] = 'https://orca.dev/plugins'
    h['x-title'] = 'ARGUS for Orca'
  }
  return h
}

function erroHttp(status: number, corpo: string, p: ProvedorPronto, modelo?: string): ErroProvedor {
  let detalhe = corpo.trim()
  try {
    const j = JSON.parse(corpo) as { error?: { message?: string } | string; message?: string }
    detalhe = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? detalhe
  } catch {
    // corpo não é JSON
  }
  detalhe = detalhe.slice(0, 500)
  if (status === 401 || status === 403) return new ErroProvedor(t('chat.erroChave', { nome: p.nome, detalhe }), status, 'chave')
  if (status === 429) return new ErroProvedor(t('chat.erroLimite', { nome: p.nome, detalhe }), status, 'limite')
  if (status === 404) return new ErroProvedor(t('chat.erroModelo', { nome: p.nome, modelo: modelo ?? '', detalhe }), status, 'modelo')
  if (status === 400 || status === 422) return new ErroProvedor(t('chat.erroPedido', { nome: p.nome, detalhe }), status, 'pedido')
  return new ErroProvedor(t('chat.erroServidor', { nome: p.nome, status, detalhe }), status, 'servidor')
}

/** fetch com cancelamento e tempo máximo sem dados. */
async function chamar(url: string, init: RequestInit, signal?: AbortSignal, ociosoMs = 180_000): Promise<{ resposta: Response; controle: AbortController; vigiar: () => void; parar: () => void }> {
  const controle = new AbortController()
  const aoAbortar = (): void => controle.abort(signal?.reason)
  if (signal?.aborted) throw erroCancelado()
  signal?.addEventListener('abort', aoAbortar, { once: true })
  let timer: ReturnType<typeof setTimeout> | null = null
  const vigiar = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controle.abort(new Error('ocioso')), ociosoMs)
  }
  const parar = (): void => {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener('abort', aoAbortar)
  }
  vigiar()
  try {
    const resposta = await fetch(url, { ...init, signal: controle.signal })
    vigiar()
    return { resposta, controle, vigiar, parar }
  } catch (erro) {
    parar()
    if (signal?.aborted) throw erroCancelado()
    if (controle.signal.aborted) throw new ErroProvedor(t('chat.erroOcioso', { segundos: Math.round(ociosoMs / 1000) }), undefined, 'rede')
    throw new ErroProvedor(t('chat.erroRede', { detalhe: textoDoErro((erro as { cause?: unknown })?.cause ?? erro) }), undefined, 'rede')
  }
}

/** Lê um corpo SSE e entrega cada evento (`event` e o `data` já juntos). */
export async function lerSse(resposta: Response, vigiar: () => void, aoEvento: (evento: string, dados: string) => void): Promise<void> {
  if (!resposta.body) return
  const decodificador = new TextDecoder()
  let buffer = ''
  let evento = ''
  let dados: string[] = []
  const despachar = (): void => {
    if (dados.length) aoEvento(evento, dados.join('\n'))
    evento = ''
    dados = []
  }
  for await (const pedaco of resposta.body as unknown as AsyncIterable<Uint8Array>) {
    vigiar()
    buffer += decodificador.decode(pedaco, { stream: true })
    let quebra = buffer.search(/\r?\n/)
    while (quebra >= 0) {
      const linha = buffer.slice(0, quebra)
      buffer = buffer.slice(buffer[quebra] === '\r' ? quebra + 2 : quebra + 1)
      if (linha === '') despachar()
      else if (linha.startsWith('event:')) evento = linha.slice(6).trim()
      else if (linha.startsWith('data:')) dados.push(linha.slice(5).replace(/^ /, ''))
      quebra = buffer.search(/\r?\n/)
    }
  }
  if (buffer.trim().startsWith('data:')) dados.push(buffer.trim().slice(5).trim())
  despachar()
}

function ehOpenAiOficial(p: ProvedorPronto): boolean {
  return /api\.openai\.com/i.test(p.baseUrl)
}

async function conversarOpenAi(p: ProvedorPronto, modelo: string, mensagens: Mensagem[], o: OpcoesChat): Promise<RespostaChat> {
  const inicio = Date.now()
  const montar = (compat: boolean): Record<string, unknown> => {
    const corpo: Record<string, unknown> = { model: modelo, messages: mensagens, stream: true }
    if (!compat) corpo.stream_options = { include_usage: true }
    if (o.maxTokens) corpo[ehOpenAiOficial(p) ? 'max_completion_tokens' : 'max_tokens'] = o.maxTokens
    if (o.temperatura !== undefined && !compat) corpo.temperature = o.temperatura
    return corpo
  }
  let tentativa = 0
  for (;;) {
    const compat = tentativa > 0
    const { resposta, vigiar, parar } = await chamar(
      `${p.baseUrl}/chat/completions`,
      { method: 'POST', headers: cabecalhos(p), body: JSON.stringify(montar(compat)) },
      o.signal,
      o.ociosoMs
    )
    try {
      if (!resposta.ok) {
        const corpo = await resposta.text().catch(() => '')
        // Alguns servidores recusam stream_options/temperature/max_tokens: tenta uma vez sem eles.
        if (!compat && resposta.status === 400 && /stream_options|temperature|max_tokens|max_completion_tokens|unsupported|unrecognized/i.test(corpo)) {
          tentativa++
          continue
        }
        throw erroHttp(resposta.status, corpo, p, modelo)
      }
      let texto = ''
      let entrada: number | undefined
      let saida: number | undefined
      let parada: string | undefined
      let modeloResp = modelo
      const tipo = resposta.headers.get('content-type') ?? ''
      if (!tipo.includes('event-stream')) {
        // Servidor ignorou o stream: resposta inteira de uma vez.
        const j = (await resposta.json()) as {
          model?: string
          choices?: { message?: { content?: string }; finish_reason?: string }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number }
        }
        texto = j.choices?.[0]?.message?.content ?? ''
        if (texto) o.aoTexto?.(texto)
        return { texto, modelo: j.model ?? modelo, entrada: j.usage?.prompt_tokens, saida: j.usage?.completion_tokens, duracaoMs: Date.now() - inicio, parada: j.choices?.[0]?.finish_reason }
      }
      let erroNoFluxo: string | undefined
      await lerSse(resposta, vigiar, (_evento, dados) => {
        if (dados === '[DONE]') return
        let j: {
          model?: string
          error?: { message?: string }
          choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number } | null
        }
        try {
          j = JSON.parse(dados)
        } catch {
          return
        }
        if (j.error) erroNoFluxo = j.error.message ?? JSON.stringify(j.error)
        if (j.model) modeloResp = j.model
        const delta = j.choices?.[0]?.delta?.content
        if (delta) {
          texto += delta
          o.aoTexto?.(delta)
        }
        if (j.choices?.[0]?.finish_reason) parada = j.choices[0].finish_reason ?? undefined
        if (j.usage) {
          entrada = j.usage.prompt_tokens ?? entrada
          saida = j.usage.completion_tokens ?? saida
        }
      })
      if (erroNoFluxo && !texto) throw new ErroProvedor(t('chat.erroServidor', { nome: p.nome, status: 200, detalhe: erroNoFluxo }))
      return { texto, modelo: modeloResp, entrada, saida, duracaoMs: Date.now() - inicio, parada }
    } catch (erro) {
      if (o.signal?.aborted || foiCancelado(erro)) throw erroCancelado()
      throw erro
    } finally {
      parar()
    }
  }
}

async function conversarAnthropic(p: ProvedorPronto, modelo: string, mensagens: Mensagem[], o: OpcoesChat): Promise<RespostaChat> {
  const inicio = Date.now()
  const sistema = mensagens.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
  // A Messages API exige alternância user/assistant começando por user: junta repetidas.
  const conversa: Mensagem[] = []
  for (const m of mensagens) {
    if (m.role === 'system') continue
    const ultima = conversa[conversa.length - 1]
    if (ultima && ultima.role === m.role) ultima.content += `\n\n${m.content}`
    else conversa.push({ ...m })
  }
  if (!conversa.length || conversa[0].role !== 'user') conversa.unshift({ role: 'user', content: '.' })
  const corpo: Record<string, unknown> = { model: modelo, max_tokens: o.maxTokens ?? 8192, messages: conversa, stream: true }
  if (sistema) corpo.system = sistema
  if (o.temperatura !== undefined) corpo.temperature = o.temperatura
  const { resposta, vigiar, parar } = await chamar(
    urlAnthropic(p.baseUrl, '/messages'),
    { method: 'POST', headers: cabecalhos(p), body: JSON.stringify(corpo) },
    o.signal,
    o.ociosoMs
  )
  try {
    if (!resposta.ok) throw erroHttp(resposta.status, await resposta.text().catch(() => ''), p, modelo)
    let texto = ''
    let entrada: number | undefined
    let saida: number | undefined
    let parada: string | undefined
    let modeloResp = modelo
    let erroNoFluxo: string | undefined
    const tipo = resposta.headers.get('content-type') ?? ''
    if (!tipo.includes('event-stream')) {
      const j = (await resposta.json()) as { model?: string; content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number }; stop_reason?: string }
      texto = (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
      if (texto) o.aoTexto?.(texto)
      return { texto, modelo: j.model ?? modelo, entrada: j.usage?.input_tokens, saida: j.usage?.output_tokens, duracaoMs: Date.now() - inicio, parada: j.stop_reason }
    }
    await lerSse(resposta, vigiar, (evento, dados) => {
      let j: {
        type?: string
        message?: { model?: string; usage?: { input_tokens?: number; output_tokens?: number } }
        delta?: { type?: string; text?: string; stop_reason?: string }
        usage?: { output_tokens?: number; input_tokens?: number }
        error?: { message?: string }
      }
      try {
        j = JSON.parse(dados)
      } catch {
        return
      }
      const tipoEvento = j.type ?? evento
      if (tipoEvento === 'message_start') {
        modeloResp = j.message?.model ?? modeloResp
        entrada = j.message?.usage?.input_tokens
      } else if (tipoEvento === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
        texto += j.delta.text
        o.aoTexto?.(j.delta.text)
      } else if (tipoEvento === 'message_delta') {
        parada = j.delta?.stop_reason ?? parada
        saida = j.usage?.output_tokens ?? saida
        entrada = j.usage?.input_tokens ?? entrada
      } else if (tipoEvento === 'error') {
        erroNoFluxo = j.error?.message ?? dados
      }
    })
    if (erroNoFluxo && !texto) throw new ErroProvedor(t('chat.erroServidor', { nome: p.nome, status: 200, detalhe: erroNoFluxo }))
    return { texto, modelo: modeloResp, entrada, saida, duracaoMs: Date.now() - inicio, parada }
  } catch (erro) {
    if (o.signal?.aborted || foiCancelado(erro)) throw erroCancelado()
    throw erro
  } finally {
    parar()
  }
}

export async function conversar(p: ProvedorPronto, modelo: string, mensagens: Mensagem[], opcoes: OpcoesChat = {}): Promise<RespostaChat> {
  return p.protocolo === 'anthropic' ? conversarAnthropic(p, modelo, mensagens, opcoes) : conversarOpenAi(p, modelo, mensagens, opcoes)
}

const inteiro = (...valores: unknown[]): number | undefined => {
  for (const v of valores) {
    const n = typeof v === 'string' ? Number(v) : v
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) return Math.round(n)
  }
  return undefined
}

/** O que as rotas /models costumam contar de cada modelo (OpenRouter, Groq, Mistral, vLLM, Together, Anthropic…). */
export function detalheDoItem(m: Record<string, unknown>): DetalheModelo {
  const o = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
  const lista = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).toLowerCase()) : [])
  const arq = o(m.architecture)
  const topo = o(m.top_provider)
  const cap = o(m.capabilities)
  const entradas = [...lista(arq.input_modalities), ...lista(m.input_modalities), ...lista(m.modalities)]
  const parametros = lista(m.supported_parameters)
  const d: DetalheModelo = {}
  const contexto = inteiro(m.context_length, m.context_window, m.max_context_length, m.max_model_len, m.max_input_tokens, m.input_token_limit, m.inputTokenLimit, topo.context_length)
  const saida = inteiro(topo.max_completion_tokens, m.max_completion_tokens, m.max_output_tokens, m.output_token_limit, m.outputTokenLimit, m.max_tokens)
  if (contexto) d.contexto = contexto
  if (saida && (!contexto || saida <= contexto)) d.saidaMax = saida
  if (entradas.includes('image') || cap.vision === true || m.supports_vision === true || m.vision === true) d.imagem = true
  if (parametros.some((x) => x === 'reasoning' || x === 'include_reasoning' || x === 'reasoning_effort') || cap.reasoning === true || cap.thinking === true || m.supports_reasoning === true)
    d.raciocinio = true
  return d
}

/** Lista os modelos que o provedor oferece (quando ele tem a rota /models), com o que ela conta de cada um. */
export async function listarModelosComDetalhes(p: ProvedorPronto, signal?: AbortSignal): Promise<{ modelos: string[]; detalhes: Record<string, DetalheModelo> }> {
  const url = p.protocolo === 'anthropic' ? urlAnthropic(p.baseUrl, '/models?limit=1000') : `${p.baseUrl}/models`
  const { resposta, parar } = await chamar(url, { method: 'GET', headers: cabecalhos(p) }, signal, 30_000)
  try {
    if (!resposta.ok) throw erroHttp(resposta.status, await resposta.text().catch(() => ''), p)
    const j = (await resposta.json()) as { data?: Record<string, unknown>[]; models?: Record<string, unknown>[] }
    const itens = (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).filter((m) => m && typeof m === 'object')
    // Fora os que não conversam (embeddings, áudio, imagem, moderação).
    const naoChat = /(embed|embedding|whisper|tts|dall-e|moderation|image|audio|transcribe|rerank|realtime|search-preview)/i
    const detalhes: Record<string, DetalheModelo> = {}
    const ids: string[] = []
    for (const m of itens) {
      const id = String(m.id ?? m.model ?? m.name ?? '').replace(/^models\//, '').trim()
      if (!id || naoChat.test(id)) continue
      ids.push(id)
      const d = detalheDoItem(m)
      if (Object.keys(d).length) detalhes[id] = d
    }
    return { modelos: [...new Set(ids)].sort(), detalhes }
  } finally {
    parar()
  }
}

export async function listarModelos(p: ProvedorPronto, signal?: AbortSignal): Promise<string[]> {
  return (await listarModelosComDetalhes(p, signal)).modelos
}

/** Testa o provedor de ponta a ponta: lista modelos (se der) e pede uma resposta curta. */
export async function testarProvedor(
  p: ProvedorPronto,
  modelo?: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; detalhe: string; latenciaMs?: number; modelos?: string[]; detalhes?: Record<string, DetalheModelo>; modeloUsado?: string }> {
  let modelos: string[] | undefined
  let detalhes: Record<string, DetalheModelo> | undefined
  try {
    ;({ modelos, detalhes } = await listarModelosComDetalhes(p, signal))
  } catch (erro) {
    if (erro instanceof ErroProvedor && erro.tipo === 'chave') return { ok: false, detalhe: erro.message }
    // muitos provedores não têm /models: segue para o teste de chat
  }
  const escolhido = modelo || p.modeloPadrao || p.modelos[0] || modelos?.[0]
  if (!escolhido) return { ok: false, detalhe: t('provedor.semModelo', { nome: p.nome }), modelos, detalhes }
  try {
    const r = await conversar(p, escolhido, [{ role: 'user', content: 'Reply with exactly: OK' }], { maxTokens: 64, signal, ociosoMs: 60_000 })
    return { ok: true, detalhe: r.texto.trim().slice(0, 80) || '(vazio)', latenciaMs: r.duracaoMs, modelos, detalhes, modeloUsado: escolhido }
  } catch (erro) {
    return { ok: false, detalhe: textoDoErro(erro), modelos, detalhes, modeloUsado: escolhido }
  }
}
