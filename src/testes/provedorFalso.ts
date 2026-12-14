// Um provedor falso compatível com OpenAI, só para os testes. Responde ao planejador, ao revisor,
// à síntese e às frentes com textos fixos, pede uma ferramenta quando o pedido traz ferramentas,
// e guarda o que recebeu para o teste conferir.
import http from 'node:http'

export type PedidoRecebido = { metodo: string; caminho: string; corpo: Record<string, unknown> | undefined; autorizacao?: string }

type Mensagem = { role: string; content?: unknown; tool_calls?: unknown[] }

const textoDe = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text: unknown }).text) : '')).join('') : ''

export const PLANO_FALSO = {
  frentes: [
    {
      papel: 'researcher',
      titulo: 'Levantar requisitos',
      objetivo: 'Listar os requisitos funcionais do sistema de reservas e os riscos principais',
      escopo: 'pedido',
      fora_de_escopo: 'código',
      entregavel: 'lista',
      pronto_quando: 'lista pronta'
    },
    {
      papel: 'architect',
      titulo: 'Desenhar a arquitetura',
      objetivo: 'Propor componentes, banco de dados e fluxo de pagamento da plataforma',
      escopo: 'arquitetura',
      fora_de_escopo: 'implementação',
      entregavel: 'diagrama em texto',
      pronto_quando: 'componentes definidos'
    }
  ]
}

function responder(corpo: Record<string, unknown>): { texto: string; ferramenta?: { nome: string; argumentos: string } } {
  const mensagens = (corpo.messages as Mensagem[] | undefined) ?? []
  const sistema = mensagens.filter((m) => m.role === 'system').map((m) => textoDe(m.content)).join('\n')
  const usuario = [...mensagens].reverse().find((m) => m.role === 'user')
  const temResultado = mensagens.some((m) => m.role === 'tool')
  const ferramentas = corpo.tools as { function: { name: string } }[] | undefined
  if (sistema.includes('ARGUS team planner')) return { texto: JSON.stringify(PLANO_FALSO) }
  if (sistema.includes('INDEPENDENT REVIEWER')) return { texto: JSON.stringify({ aprovado: true, falhas: [], resumo: 'Tudo certo.' }) }
  if (sistema.includes('ARGUS Master')) return { texto: '## Executive summary\nSíntese final do teste.' }
  if (ferramentas?.length && !temResultado) return { texto: '', ferramenta: { nome: ferramentas[0].function.name, argumentos: '{"cidade":"Recife"}' } }
  if (temResultado) return { texto: `Resultado recebido: ${textoDe(mensagens.filter((m) => m.role === 'tool').pop()?.content)}` }
  return { texto: `Relatório: ${textoDe(usuario?.content).slice(0, 80)}` }
}

export async function iniciarProvedorFalso(): Promise<{ url: string; pedidos: PedidoRecebido[]; fechar: () => Promise<void> }> {
  const pedidos: PedidoRecebido[] = []
  const servidor = http.createServer(async (req, res) => {
    let bruto = ''
    for await (const parte of req) bruto += String(parte)
    const corpo = bruto ? (JSON.parse(bruto) as Record<string, unknown>) : undefined
    pedidos.push({ metodo: req.method ?? '', caminho: req.url ?? '', corpo, autorizacao: req.headers.authorization })
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'falso-1' }, { id: 'falso-2' }] }))
      return
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions') || !corpo) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"not found"}}')
      return
    }
    const { texto, ferramenta } = responder(corpo)
    const fim = ferramenta ? 'tool_calls' : 'stop'
    const uso = { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 }
    if (corpo.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const enviar = (o: unknown): void => void res.write(`data: ${JSON.stringify(o)}\n\n`)
      const pedaco = (delta: Record<string, unknown>, finish: string | null = null): unknown => ({ id: 'falso', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })
      enviar(pedaco({ role: 'assistant', content: '' }))
      if (texto) {
        const meio = Math.ceil(texto.length / 2)
        enviar(pedaco({ content: texto.slice(0, meio) }))
        enviar(pedaco({ content: texto.slice(meio) }))
      }
      if (ferramenta) {
        enviar(pedaco({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: ferramenta.nome, arguments: '' } }] }))
        enviar(pedaco({ tool_calls: [{ index: 0, function: { arguments: ferramenta.argumentos.slice(0, 5) } }] }))
        enviar(pedaco({ tool_calls: [{ index: 0, function: { arguments: ferramenta.argumentos.slice(5) } }] }))
      }
      enviar(pedaco({}, fim))
      enviar({ id: 'falso', object: 'chat.completion.chunk', choices: [], usage: uso })
      res.end('data: [DONE]\n\n')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: 'falso',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: texto || null,
              ...(ferramenta ? { tool_calls: [{ id: 'call_1', type: 'function', function: { name: ferramenta.nome, arguments: ferramenta.argumentos } }] } : {})
            },
            finish_reason: fim
          }
        ],
        usage: uso
      })
    )
  })
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', () => resolve()))
  const endereco = servidor.address()
  const porta = endereco && typeof endereco === 'object' ? endereco.port : 0
  return {
    url: `http://127.0.0.1:${porta}/v1`,
    pedidos,
    fechar: () => new Promise<void>((resolve) => servidor.close(() => resolve()))
  }
}

/** Espera `obter()` devolver algo (polling), ou falha depois de `ms`. */
export async function esperar<T>(obter: () => Promise<T | null | undefined | false>, ms = 30_000, passo = 100): Promise<T> {
  const fim = Date.now() + ms
  for (;;) {
    const v = await obter()
    if (v) return v
    if (Date.now() > fim) throw new Error(`tempo esgotado (${ms} ms)`)
    await new Promise((r) => setTimeout(r, passo))
  }
}
