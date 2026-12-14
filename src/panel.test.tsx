// O painel ARGUS com um worker de mentira (mockHost.requests): missão nova, detalhe com saídas
// parciais, provedores e a configuração. `orca plugin test .` roda em Node.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ConfigOrq, ContextoOrq, EstadoGeral, MissaoPublica, PresetPublico, ProvedorPublico } from './protocol'

const CONFIG: ConfigOrq = { maxParalelo: 4, maxFrentes: 4, rodadasRevisao: 2, modeloPlanejador: '', modeloRevisor: '', modeloSintese: '', poolSubagentes: [], agentePadrao: 'claude', limiteAgenteMin: 60 }

const ESTADO: EstadoGeral = {
  versao: '1.0.0',
  config: { keepaliveSegundos: 15, ferramentasDeHosts: true, cliOrca: '' },
  mcp: { ouvindo: true, porta: 47615, url: 'http://127.0.0.1:47615/mcp', chamadas: 3, ultimaFerramenta: 'argus_ask' },
  ponte: { ouvindo: true, porta: 47616 },
  provedores: 0,
  hosts: 1,
  missoesRodando: 0,
  claudeCode: null,
  avisos: []
}

const PRESETS: PresetPublico[] = [
  { id: 'openrouter', nome: 'OpenRouter', protocolo: 'openai', baseUrl: 'https://openrouter.ai/api/v1', precisaChave: true, site: 'https://openrouter.ai/keys', anthropic: false },
  { id: 'deepseek', nome: 'DeepSeek', protocolo: 'openai', baseUrl: 'https://api.deepseek.com/v1', precisaChave: true, anthropic: true },
  { id: 'custom-openai', nome: 'Custom', protocolo: 'openai', baseUrl: '', precisaChave: false, anthropic: false }
]

const CONTEXTO: ContextoOrq = {
  workspaces: [{ id: 'w1', nome: 'proj · main', caminho: 'C:/proj', hostId: 'local', tipo: 'worktree' }],
  focado: 'w1',
  agentes: [
    { id: 'claude', nome: 'Claude Code', padrao: false },
    { id: 'codex', nome: 'Codex', padrao: true }
  ],
  papeis: [],
  config: CONFIG,
  rotas: []
}

function missao(estado: MissaoPublica['estado']): MissaoPublica {
  return paraJson({
    id: 'm1',
    titulo: 'Corrigir o login',
    pedido: 'Corrigir o login',
    modo: 'orca',
    estado,
    criadaEm: Date.now() - 60_000,
    planejador: 'Falso · falso-1',
    rodada: 1,
    rodadasMax: 2,
    agente: 'claude',
    frentes: [
      { id: 'f1', indice: 0, papel: 'implementer', titulo: 'Corrigir o token', objetivo: 'Corrigir a renovação do token', estado: estado === 'concluida' ? 'concluida' : 'rodando', terminalId: 't1', inicio: Date.now() - 50_000, saida: estado === 'concluida' ? 'Token corrigido.' : undefined },
      { id: 'f2', indice: 1, papel: 'test-engineer', titulo: 'Testes do login', objetivo: 'Escrever testes do login', estado: estado === 'concluida' ? 'concluida' : 'esperando', terminalId: 't2', inicio: Date.now() - 50_000 }
    ],
    pareceres: estado === 'concluida' ? [{ rodada: 1, revisor: 'Falso · falso-2', aprovado: true, resumo: 'Tudo certo.', falhas: [] }] : [],
    sintese: estado === 'concluida' ? '## Executive summary\nLogin corrigido.' : undefined,
    eventos: [{ em: Date.now() - 55_000, texto: 'Plano pronto: 2 frente(s).' }],
    uso: { entrada: 1200, saida: 300 }
  })
}

/** Como o worker responde: JSON estrito, sem campos undefined. */
function paraJson<T>(valor: T): T {
  return JSON.parse(JSON.stringify(valor)) as T
}

/** O worker de mentira guarda a missão "atual": o teste troca o estado dela como o worker faria. */
const mundo: { atual: MissaoPublica | null } = { atual: null }

function hostDoPainel(extra: { provedores?: () => ProvedorPublico[] } = {}) {
  mundo.atual = null
  return mockHost({
    requests: {
      'geral.estado': ESTADO,
      'geral.idioma': null,
      'orq.listar': () => (mundo.atual ? [mundo.atual] : []),
      'orq.contexto': CONTEXTO,
      'orq.obter': () => mundo.atual,
      'orq.iniciar': () => {
        mundo.atual = missao('executando')
        return { id: 'm1' }
      },
      'orq.cancelar': null,
      'orq.abrirTerminal': { ok: true },
      'provedores.listar': () => ({ presets: PRESETS, provedores: extra.provedores?.() ?? [], claudeCode: null })
    }
  })
}

/** `find` compara o texto inteiro do componente (título, descrição e filhos): procura por "contém". */
const contem = (texto: string): RegExp => new RegExp(texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

const pedidos = (host: ReturnType<typeof mockHost>, nome: string): unknown[] =>
  (host.callsOf('plugin.request') as { name: string; input?: unknown }[]).filter((c) => c.name === nome).map((c) => c.input)

test('missão nova pelos agentes do Orca, com o detalhe e as saídas parciais', async () => {
  const host = hostDoPainel()
  const view = await mount(panel, { host, locale: 'pt-BR' })
  assert.ok(view.find({ text: contem('Nenhuma missão ainda') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('Adicione um provedor primeiro') }))
  assert.equal(view.find({ role: 'button', text: 'Iniciar missão' })?.disabled, true)

  await view.type({ label: 'O que fazer' }, 'Corrigir o login')
  assert.equal(view.find({ role: 'button', text: 'Iniciar missão' })?.disabled, false)
  await view.press({ role: 'button', text: 'Iniciar missão' })
  assert.deepEqual(pedidos(host, 'orq.iniciar')[0], {
    pedido: 'Corrigir o login',
    modo: 'orca',
    podeEscrever: true,
    workspaceId: 'w1',
    agente: 'claude',
    isolar: false,
    revisar: true
  })
  // Abriu o detalhe: frentes, a que espera a pessoa e o texto que chega aos poucos.
  assert.ok(view.find({ text: contem('Corrigir o login') }))
  const aviso = { type: 'Callout', text: contem('O agente está esperando você') }
  assert.equal(view.find(aviso), null, 'Collapsible fechado não desenha')
  await view.toggle({ label: /^2\. Testes do login/ })
  assert.ok(view.find(aviso), 'aberta, a frente mostra que o agente espera a pessoa')
  await view.post('missao.parcial', { missaoId: 'm1', partes: { f1: 'Lendo src/auth.ts…' } })
  await view.toggle({ label: /^1\. Corrigir o token/ })
  assert.ok(view.find({ text: /Lendo src\/auth\.ts/ }), view.summary().join('\n'))

  mundo.atual = missao('concluida')
  await view.post('missao.mudou', { missao: mundo.atual })
  assert.ok(view.find({ text: contem('Resposta') }))
  assert.ok(view.find({ text: /Login corrigido/ }))
  await view.press({ role: 'button', text: 'Salvar resposta' })
  assert.equal(host.callsOf('files.saveAs').length, 1)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('provedores em inglês: adicionar com a chave e mostrar o resultado do teste', async () => {
  const lista: ProvedorPublico[] = []
  const host = mockHost({
    requests: {
      'geral.estado': ESTADO,
      'geral.idioma': null,
      'orq.listar': [],
      'orq.contexto': CONTEXTO,
      'provedores.listar': () => ({ presets: PRESETS, provedores: lista, claudeCode: null }),
      'provedores.adicionar': (input) => {
        const p: ProvedorPublico = {
          id: 'openrouter-1',
          presetId: input.presetId,
          nome: 'OpenRouter',
          protocolo: 'openai',
          baseUrl: PRESETS[0].baseUrl,
          modelos: ['deepseek/deepseek-chat', 'qwen/qwen3-coder'],
          modeloPadrao: 'deepseek/deepseek-chat',
          ativo: true,
          temChave: true,
          padrao: true,
          teste: { ok: true, em: Date.now(), detalhe: 'ok', latenciaMs: 900 }
        }
        lista.push(p)
        return { provedor: p, teste: { ok: true, detalhe: 'ok', latenciaMs: 900 } }
      }
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  await view.select({ label: 'ARGUS sections' }, 'provedores')
  assert.ok(view.find({ text: contem('No providers') }), view.summary().join('\n'))
  assert.equal(view.find({ role: 'button', text: 'Add and test' })?.disabled, true, 'OpenRouter needs a key')
  await view.select({ label: 'Type' }, 'openrouter')
  await view.type({ label: 'API key' }, 'sk-or-secret')
  await view.press({ role: 'button', text: 'Add and test' })
  const enviado = pedidos(host, 'provedores.adicionar')[0] as { presetId: string; chave: string }
  assert.equal(enviado.presetId, 'openrouter')
  assert.equal(enviado.chave, 'sk-or-secret')
  assert.equal(view.valueOf({ label: 'API key' }), '', 'the key field is cleared')
  assert.ok(view.find({ text: /^Working/ }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('Default') }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('aba Agentes e MCP mostra o endereço e como ligar, em espanhol', async () => {
  const view = await mount(panel, { host: hostDoPainel(), locale: 'es' })
  await view.select({ label: 'Secciones de ARGUS' }, 'ferramentas')
  assert.ok(view.find({ text: contem('http://127.0.0.1:47615/mcp') }), view.summary().join('\n'))
  assert.ok(view.find({ text: /Servidores MCP → De plugins/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})
