// O worker de ponta a ponta sobre um host falso do Orca e um provedor falso compatível com
// OpenAI: provedor com a chave no cofre, missão completa (plano, frentes, revisão, síntese), o
// servidor MCP por HTTP, o hook do Claude Code, a ponte Anthropic → OpenAI e a cópia de pastas.
import { RAIZ_TESTE } from './testes/ambiente'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { esperar, iniciarProvedorFalso } from './testes/provedorFalso'

const WORKSPACES = {
  workspaces: [
    { id: 'w-local', kind: 'folder', name: 'proj', project: 'proj', projectId: 'p1', path: 'C:/proj', branch: null, hostId: 'local' },
    { id: 'w-ssh', kind: 'worktree', name: 'api', project: 'api', projectId: 'p2', path: '/srv/api', branch: 'main', hostId: 'ssh:vps' }
  ],
  truncated: false
}

async function mcp(url: string, corpo: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra },
    body: JSON.stringify(corpo)
  })
  const texto = await r.text()
  return { status: r.status, json: texto ? JSON.parse(texto) : null }
}

test('worker: provedor, missão, MCP, hook do Claude Code, ponte e cópia', async () => {
  const falso = await iniciarProvedorFalso()
  const host = mockHost({
    storage: { idioma: 'pt-BR' },
    results: {
      'workspace.list': WORKSPACES,
      'workspace.readContext': null,
      'notifications.show': { delivered: true },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    // ---------- estado ----------
    const estado = await worker.request('geral.estado')
    assert.equal(estado.versao, main.VERSAO)
    assert.ok(estado.mcp.ouvindo, `MCP parado: ${estado.mcp.erro}`)
    assert.ok(estado.ponte.ouvindo, `ponte parada: ${estado.ponte.erro}`)
    assert.match(estado.mcp.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

    // ---------- provedor: chave só no cofre ----------
    const r = await worker.request('provedores.adicionar', { presetId: 'custom-openai', nome: 'Falso', baseUrl: falso.url, chave: 'sk-teste-123' })
    assert.ok(r.teste?.ok, r.teste?.detalhe)
    assert.deepEqual(r.provedor.modelos, ['falso-1', 'falso-2'])
    assert.equal(r.provedor.temChave, true)
    assert.ok(r.provedor.padrao)
    const dados = host.data()
    assert.ok(!JSON.stringify(dados.storage).includes('sk-teste-123'), 'a chave não pode ir para o storage')
    assert.ok(Object.values(dados.secrets).includes('sk-teste-123'), 'a chave vai para o cofre')
    assert.ok(falso.pedidos.some((p) => p.autorizacao === 'Bearer sk-teste-123'))
    const listados = await worker.request('provedores.listar')
    assert.ok(listados.presets.length >= 30, 'presets do ARGUS Desktop')
    assert.equal(JSON.stringify(listados).includes('sk-teste-123'), false, 'o painel nunca recebe a chave')

    // ---------- missão via API ----------
    const { id } = await worker.request('orq.iniciar', { pedido: 'Planeje uma plataforma de reservas com pagamentos', modo: 'api' })
    const missao = await esperar(async () => {
      const m = await worker.request('orq.obter', { id })
      return m && ['concluida', 'falhou', 'cancelada'].includes(m.estado) ? m : null
    }, 30_000)
    assert.equal(missao.estado, 'concluida', missao.erro)
    assert.equal(missao.frentes.length, 2)
    assert.ok(missao.frentes.every((f) => f.estado === 'concluida' && /Relatório/.test(f.saida ?? '')))
    assert.equal(missao.pareceres[0]?.aprovado, true)
    assert.match(missao.sintese ?? '', /Síntese final do teste/)
    assert.ok(missao.uso.entrada > 0)
    assert.ok(worker.posts.some((p) => p.event === 'missao.mudou'))
    // As frentes rodaram em paralelo com contextos próprios: cada uma recebeu só a sua tarefa.
    const tarefas = falso.pedidos.filter((p) => JSON.stringify(p.corpo ?? {}).includes('requisitos funcionais'))
    assert.ok(tarefas.length >= 1)

    // ---------- MCP por HTTP ----------
    const url = estado.mcp.url
    const init = await mcp(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'teste', version: '1' } } })
    assert.equal(init.status, 200)
    assert.equal(init.json.result.serverInfo.name, 'argus')
    assert.equal((await mcp(url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
    const lista = await mcp(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const nomes = (lista.json.result.tools as { name: string }[]).map((x) => x.name)
    assert.equal(nomes.length, 17)
    assert.ok(nomes.includes('argus_subagents') && nomes.includes('argus_host_copy'))
    const pergunta = await mcp(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'argus_ask', arguments: { prompt: 'diga oi' } } })
    assert.ok(!pergunta.json.result.isError, JSON.stringify(pergunta.json))
    assert.match(JSON.stringify(pergunta.json.result.content), /Relatório: diga oi/)
    const sub = await mcp(url, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'argus_subagents', arguments: { tasks: [{ task: 'Resumir o capítulo um do manual de instalação' }, { task: 'Listar os comandos de diagnóstico de rede no Linux' }] } }
    })
    assert.ok(!sub.json.result.isError, JSON.stringify(sub.json))
    assert.match(JSON.stringify(sub.json.result.content), /capítulo um/)
    // Navegador (Origin) e Host estranho são recusados.
    assert.equal((await mcp(url, { jsonrpc: '2.0', id: 5, method: 'tools/list' }, { origin: 'https://exemplo.invalid' })).status, 403)

    // ---------- hook: Claude Code usa o provedor pela ponte ----------
    await worker.request('provedores.claudeCode', { provedorId: r.provedor.id, modelo: 'falso-1' })
    const local = await worker.hooks.fire('agent.launch.before', { agent: 'claude', workspaceId: 'w-local', workspaceKind: 'folder', command: 'claude', env: { PATH: 'x' } })
    assert.equal(local.kind, 'continue')
    if (local.kind !== 'continue') return
    const env = local.event.env
    assert.match(env.ANTHROPIC_BASE_URL ?? '', /^http:\/\/127\.0\.0\.1:\d+\/p\//)
    assert.equal(env.ANTHROPIC_MODEL, 'falso-1')
    assert.equal(env.PATH, 'x', 'mantém o ambiente do Orca')
    const token = env.ANTHROPIC_AUTH_TOKEN ?? ''
    assert.ok(token.length >= 32)
    const remoto = await worker.hooks.fire('agent.launch.before', { agent: 'claude', workspaceId: 'w-ssh', workspaceKind: 'worktree', command: 'claude', env: {} })
    assert.ok(remoto.kind === 'continue' && remoto.event.env.ANTHROPIC_BASE_URL === undefined, 'a ponte local não serve para um host SSH')
    const codex = await worker.hooks.fire('agent.launch.before', { agent: 'codex', workspaceId: 'w-local', workspaceKind: 'folder', command: 'codex', env: {} })
    assert.ok(codex.kind === 'continue' && Object.keys(codex.event.env).length === 0)

    // ---------- ponte: o pedido do Claude Code chega ao provedor e volta no formato Anthropic ----------
    const semToken = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(semToken.status, 401)
    const msg = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'falso-1', max_tokens: 200, messages: [{ role: 'user', content: 'qual o clima?' }], tools: [{ name: 'clima', input_schema: { type: 'object', properties: { cidade: { type: 'string' } } } }] })
    })
    const resposta = (await msg.json()) as { type: string; stop_reason: string; content: { type: string; name?: string; input?: unknown }[] }
    assert.equal(resposta.type, 'message')
    assert.equal(resposta.stop_reason, 'tool_use')
    assert.deepEqual(resposta.content.find((c) => c.type === 'tool_use')?.input, { cidade: 'Recife' })
    const fluxo = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': token },
      body: JSON.stringify({ model: 'falso-1', max_tokens: 200, stream: true, messages: [{ role: 'user', content: 'olá ponte' }] })
    })
    const sse = await fluxo.text()
    for (const evento of ['message_start', 'content_block_start', 'content_block_delta', 'message_delta', 'message_stop']) assert.ok(sse.includes(`event: ${evento}`), `faltou ${evento}`)
    assert.ok(sse.includes('Relat'), sse.slice(0, 400))

    // ---------- arquivos: lista e copia uma pasta (local → local) ----------
    const origem = path.join(RAIZ_TESTE, 'origem', 'projeto')
    mkdirSync(path.join(origem, 'src'), { recursive: true })
    mkdirSync(path.join(origem, 'node_modules', 'lixo'), { recursive: true })
    writeFileSync(path.join(origem, 'src', 'a.txt'), 'olá mundo')
    writeFileSync(path.join(origem, 'node_modules', 'lixo', 'b.txt'), 'pesado')
    const destino = path.join(RAIZ_TESTE, 'destino')
    const listagem = await worker.request('arquivos.listar', { host: 'local', caminho: path.dirname(origem) })
    assert.deepEqual(
      listagem.entradas.map((e) => e.nome),
      ['projeto']
    )
    const { trabalhos } = await worker.request('arquivos.copiar', { origem: [{ host: 'local', caminho: origem }], destino: { host: 'local', caminho: destino }, ignorar: ['node_modules'] })
    const pronto = await esperar(async () => (await worker.request('arquivos.trabalhos')).find((x) => x.id === trabalhos[0] && x.estado !== 'rodando'), 15_000)
    assert.equal(pronto.estado, 'ok', pronto.erro)
    assert.equal(readFileSync(path.join(destino, 'projeto', 'src', 'a.txt'), 'utf8'), 'olá mundo')
    assert.throws(() => readFileSync(path.join(destino, 'projeto', 'node_modules', 'lixo', 'b.txt')))
    const lido = await worker.request('arquivos.ler', { host: 'local', caminho: path.join(destino, 'projeto', 'src', 'a.txt') })
    assert.equal(lido.texto, 'olá mundo')

    // ---------- hosts: sem Orca nem ~/.ssh/config, só o computador local ----------
    const hosts = await worker.request('hosts.listar', { atualizar: true })
    assert.ok(hosts.hosts.some((h) => h.id === 'local'))
    const novo = await worker.request('hosts.adicionar', { host: '198.51.100.9', usuario: 'deploy', porta: 2200 })
    assert.equal(novo.origem, 'manual')
    await worker.request('hosts.remover', { id: novo.id })

    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await falso.fechar()
  }
})
