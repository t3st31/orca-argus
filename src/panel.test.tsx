// O painel ARGUS com um worker de mentira (mockHost.requests): missão nova, detalhe com saídas
// parciais, provedores e a configuração. `orca plugin test .` roda em Node.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ConfigOrq, ContextoOrq, EstadoContasPublico, EstadoGeral, MissaoPublica, PiRemotoPublico, PresetPublico, ProvedorPublico } from './protocol'

const CONFIG: ConfigOrq = { maxParalelo: 4, maxFrentes: 4, rodadasRevisao: 2, modeloPlanejador: '', modeloRevisor: '', modeloSintese: '', poolSubagentes: [], agentePadrao: 'claude', limiteAgenteMin: 60 }

const ESTADO: EstadoGeral = {
  versao: '1.1.0',
  config: { keepaliveSegundos: 15, ferramentasDeHosts: true, cliOrca: '' },
  mcp: { ouvindo: true, porta: 47615, url: 'http://127.0.0.1:47615/mcp', chamadas: 3, ultimaFerramenta: 'argus_ask' },
  ponte: { ouvindo: true, porta: 47616 },
  provedores: 0,
  hosts: 1,
  missoesRodando: 0,
  claudeCode: null,
  pi: { arquivo: 'C:/Users/x/.pi/agent/models.json', existe: true, provedores: 1, modelos: 2, mudou: false, em: Date.now(), instalado: true },
  avisos: []
}

const CONTAS: EstadoContasPublico = {
  ligado: true,
  retomar: true,
  verificando: false,
  agentes: [],
  historico: []
}

const PRESETS: PresetPublico[] = [
  { id: 'openrouter', nome: 'OpenRouter', protocolo: 'openai', baseUrl: 'https://openrouter.ai/api/v1', precisaChave: true, site: 'https://openrouter.ai/keys', anthropic: false, icone: 'assets/provedores/marcas/openrouter.webp' },
  { id: 'deepseek', nome: 'DeepSeek', protocolo: 'openai', baseUrl: 'https://api.deepseek.com/v1', precisaChave: true, anthropic: true, icone: 'assets/provedores/marcas/deepseek.webp' },
  { id: 'custom-openai', nome: 'Custom', protocolo: 'openai', baseUrl: '', precisaChave: false, anthropic: false, icone: '' }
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
      'contas.estado': CONTAS,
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
      'contas.estado': CONTAS,
      'provedores.listar': () => ({ presets: PRESETS, provedores: lista, claudeCode: null }),
      'provedores.adicionar': (input) => {
        const p: ProvedorPublico = {
          id: 'openrouter-1',
          presetId: input.presetId,
          nome: 'OpenRouter',
          protocolo: 'openai',
          baseUrl: PRESETS[0].baseUrl,
          modelos: ['deepseek/deepseek-chat', 'qwen/qwen3-coder'],
          totalModelos: 2,
          modelosAtivos: ['deepseek/deepseek-chat', 'qwen/qwen3-coder'],
          modelosManuais: [],
          detalhes: {},
          modeloPadrao: 'deepseek/deepseek-chat',
          ativo: true,
          temChave: true,
          padrao: true,
          icone: 'assets/provedores/marcas/openrouter.webp',
          noOrca: true,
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
  // The brand logo, and the badge that it is in Orca's model picker.
  assert.equal(view.find({ type: 'Image' })?.props.src, 'assets/provedores/marcas/openrouter.webp')
  assert.ok(view.find({ text: "In Orca's picker" }), view.summary().join('\n'))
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

test('editor de modelos: 321 modelos, desmarcar todos, pesquisar e ligar só o que quer', async () => {
  const modelos = [...Array.from({ length: 320 }, (_, i) => `org/modelo-${String(i).padStart(3, '0')}`), 'deepseek/deepseek-v4.1-flash'].sort()
  let prov: ProvedorPublico = paraJson({
    id: 'big',
    presetId: 'custom-openai',
    nome: 'Refuseless',
    protocolo: 'openai',
    baseUrl: 'https://api.refuseless.example/v1',
    modelos,
    totalModelos: modelos.length,
    modelosAtivos: ['org/modelo-000'],
    modelosManuais: [],
    detalhes: { 'deepseek/deepseek-v4.1-flash': { contexto: 131072, raciocinio: true } },
    modeloPadrao: 'org/modelo-000',
    ativo: true,
    temChave: true,
    padrao: true,
    icone: 'assets/provedores/gerados/r-0.webp',
    noOrca: true
  })
  const ativosPedidos: string[][] = []
  const host = mockHost({
    requests: {
      'geral.estado': ESTADO,
      'geral.idioma': null,
      'orq.listar': [],
      'orq.contexto': CONTEXTO,
      'contas.estado': CONTAS,
      'provedores.listar': () => ({ presets: PRESETS, provedores: [prov], claudeCode: null }),
      'provedores.ativos': (input) => {
        ativosPedidos.push(input.ativos)
        const padrao = prov.modeloPadrao && input.ativos.includes(prov.modeloPadrao) ? prov.modeloPadrao : input.ativos[0]
        prov = paraJson({ ...prov, modelosAtivos: input.ativos, modeloPadrao: padrao ?? prov.modeloPadrao })
        return prov
      },
      'provedores.adicionarModelo': (input) => {
        prov = paraJson({ ...prov, modelos: [...prov.modelos, input.modelo].sort(), modelosManuais: [input.modelo], modelosAtivos: [...prov.modelosAtivos, input.modelo] })
        return prov
      },
      'provedores.icone': () => {
        prov = paraJson({ ...prov, icone: 'assets/provedores/gerados/r-1.webp' })
        return prov
      }
    }
  })
  const view = await mount(panel, { host, locale: 'pt-BR' })
  await view.select({ label: 'Seções do ARGUS' }, 'provedores')

  // Ícone próprio do provedor, e o botão que troca.
  assert.equal(view.find({ type: 'Image' })?.props.src, 'assets/provedores/gerados/r-0.webp')
  await view.press({ role: 'button', label: 'Trocar ícone' })
  assert.equal(view.find({ type: 'Image' })?.props.src, 'assets/provedores/gerados/r-1.webp')
  // Onde achar no Orca.
  assert.ok(view.find({ label: contem('No seletor de modelos do Orca: 1 provedor(es)') }), view.summary().join('\n'))

  await view.toggle({ label: /^Modelos \(1 de 321 ligados\)/ })
  const tabela = { label: 'Modelos de Refuseless' }
  assert.equal(view.rowsOf(tabela).length, 150, 'a tabela carrega aos poucos')
  await view.loadMore(tabela)
  assert.equal(view.rowsOf(tabela).length, 300)
  assert.deepEqual(view.valueOf(tabela), ['org/modelo-000'])

  // Desmarca todos, pesquisa e liga só o que quer.
  await view.press({ role: 'button', text: 'Desmarcar todos' })
  assert.deepEqual(ativosPedidos.at(-1), [])
  assert.ok(view.find({ text: contem('Nenhum modelo ligado') }), view.summary().join('\n'))
  await view.type({ label: 'Pesquisar modelos' }, 'deepseek v4')
  assert.deepEqual(view.rowsOf(tabela), ['deepseek/deepseek-v4.1-flash'])
  await view.selectRows(tabela, ['deepseek/deepseek-v4.1-flash'])
  assert.deepEqual(ativosPedidos.at(-1), ['deepseek/deepseek-v4.1-flash'])
  assert.ok(view.find({ label: /^Modelos \(1 de 321 ligados\)/ }))
  // O modelo padrão só oferece os ligados.
  const padrao = view.find({ label: 'Modelo padrão' })
  assert.deepEqual((padrao?.props.options as { value: string }[]).map((o) => o.value), ['deepseek/deepseek-v4.1-flash'])

  // Um modelo que o provedor não lista: pesquisa, não acha, adiciona pelo nome.
  await view.type({ label: 'Pesquisar modelos' }, 'minha-org/modelo-secreto', { replace: true })
  assert.deepEqual(view.rowsOf(tabela), [])
  await view.press({ role: 'button', text: 'Adicionar "minha-org/modelo-secreto" como modelo' })
  assert.deepEqual(pedidos(host, 'provedores.adicionarModelo')[0], { id: 'big', modelo: 'minha-org/modelo-secreto' })
  assert.ok(view.find({ label: /^Modelos \(2 de 322 ligados\)/ }), view.summary().join('\n'))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('aba Contas em espanhol: conta no limite, a em uso, trocar à mão e desligar', async () => {
  const agora = Date.now()
  const estado: EstadoContasPublico = paraJson({
    ligado: true,
    retomar: true,
    verificando: false,
    verificadoEm: agora - 60_000,
    historico: [{ em: agora - 30_000, texto: 'Codex: cambió de a@example.com a b@example.com.' }],
    agentes: [
      {
        agente: 'codex',
        sistema: false,
        uso: { status: 'ok', sessao: { usado: 100, reiniciaEm: agora + 3_600_000 }, semanal: { usado: 40 } },
        contas: [
          { id: 'c1', rotulo: 'a@example.com · Personal', email: 'a@example.com', emUso: false, limitadaAte: agora + 3_600_000, motivo: 'limit' },
          { id: 'c2', rotulo: 'b@example.com · Team', email: 'b@example.com', emUso: true }
        ]
      }
    ]
  })
  const host = mockHost({
    requests: {
      'geral.estado': ESTADO,
      'geral.idioma': null,
      'orq.listar': [],
      'orq.contexto': CONTEXTO,
      'provedores.listar': { presets: PRESETS, provedores: [], claudeCode: null },
      'contas.estado': () => estado,
      'contas.config': (input) => paraJson({ ...estado, ...input }),
      'contas.usar': () => estado
    }
  })
  const view = await mount(panel, { host, locale: 'es' })
  await view.select({ label: 'Secciones de ARGUS' }, 'contas')
  assert.ok(view.find({ text: contem('En el límite hasta las') }), view.summary().join('\n'))
  assert.ok(view.find({ text: 'En uso' }))
  assert.ok(view.find({ text: contem('sesión 100%') }))
  await view.press({ role: 'button', text: 'Usar esta' })
  assert.deepEqual(pedidos(host, 'contas.usar')[0], { agente: 'codex', conta: 'c1' })
  await view.toggle({ label: 'Cambiar de cuenta solo cuando una llegue al límite' })
  assert.deepEqual(pedidos(host, 'contas.config')[0], { ligado: false })
  await view.press({ role: 'button', text: 'Verificar ahora' })
  assert.deepEqual(pedidos(host, 'contas.estado').at(-1), { atualizar: true })
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('sem o Pi: o botão instala pelo instalador oficial, mostra o progresso, a falha e o pronto', async () => {
  const semPi = { ...ESTADO.pi, existe: false, provedores: 0, modelos: 0, instalado: false }
  let estado: EstadoGeral = paraJson({ ...ESTADO, pi: semPi })
  const prov: ProvedorPublico = paraJson({
    id: 'rf',
    presetId: 'custom-openai',
    nome: 'Refuseless',
    protocolo: 'openai' as const,
    baseUrl: 'https://api.refuseless.example/v1',
    modelos: ['deepseek-v4.1-flash'],
    totalModelos: 1,
    modelosAtivos: ['deepseek-v4.1-flash'],
    modelosManuais: [],
    detalhes: {},
    modeloPadrao: 'deepseek-v4.1-flash',
    ativo: true,
    temChave: true,
    padrao: true,
    icone: 'assets/provedores/gerados/r-0.webp',
    noOrca: true
  })
  const host = mockHost({
    requests: {
      'geral.estado': () => estado,
      'geral.idioma': null,
      'orq.listar': [],
      'orq.contexto': CONTEXTO,
      'contas.estado': CONTAS,
      'provedores.listar': () => ({ presets: PRESETS, provedores: [prov], claudeCode: null }),
      'pi.instalar': () => {
        estado = paraJson({ ...estado, pi: { ...semPi, instalacao: { rodando: true, etapa: 'baixar', linhas: [], inicio: 1 } } })
        return estado.pi
      },
      'pi.cancelarInstalacao': () => estado.pi,
      'pi.sincronizar': () => estado.pi
    }
  })
  const view = await mount(panel, { host, locale: 'pt-BR' })
  await view.select({ label: 'Seções do ARGUS' }, 'provedores')

  // Indica que precisa do Pi, no topo e no cartão do provedor.
  assert.ok(view.find({ type: 'Callout', label: contem('Falta o Pi para os seus provedores aparecerem no seletor do Orca') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Badge', text: 'Falta o Pi' }))
  assert.equal(view.find({ type: 'Badge', text: 'No seletor do Orca' }), null)

  await view.press({ role: 'button', text: 'Instalar o Pi' })
  assert.equal(pedidos(host, 'pi.instalar').length, 1)
  assert.ok(view.find({ type: 'Callout', label: contem('Instalando o Pi') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('Baixando o instalador oficial do pi.dev') }))

  // O progresso chega pelo evento do worker, com as linhas do instalador.
  estado = paraJson({
    ...estado,
    pi: { ...semPi, instalacao: { rodando: true, etapa: 'instalar', linhas: ['Installing Pi...', 'Installing managed Pi dependencies'], inicio: 1 } }
  })
  await view.post('geral.mudou', { estado })
  assert.ok(view.find({ text: contem('Instalando (o Node.js vem junto se faltar)') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Code', text: contem('Installing managed Pi dependencies') }), view.summary().join('\n'))
  await view.press({ role: 'button', text: 'Cancelar' })
  assert.equal(pedidos(host, 'pi.cancelarInstalacao').length, 1)

  // Falhou: diz o porquê, mostra a saída e oferece tentar de novo.
  estado = paraJson({
    ...estado,
    pi: {
      ...semPi,
      instalacao: { rodando: false, ok: false, falha: 'saida', detalhe: 'error: Pi requires Node.js 22.19.0 or newer. Found v18.0.0.', linhas: ['error: Pi requires Node.js 22.19.0 or newer. Found v18.0.0.'], inicio: 1, fim: 2 }
    }
  })
  await view.post('geral.mudou', { estado })
  assert.ok(view.find({ type: 'Callout', label: contem('Não deu para instalar o Pi') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('O instalador oficial parou com este erro') }))
  assert.ok(view.find({ label: 'O que o instalador mostrou' }))
  await view.press({ role: 'button', text: 'Tentar de novo' })
  assert.equal(pedidos(host, 'pi.instalar').length, 2)

  // Pronto: o Orca já vê o Pi; o aviso diz onde clicar e some no "Entendi".
  estado = paraJson({
    ...estado,
    pi: { ...ESTADO.pi, instalado: true, instalacao: { rodando: false, ok: true, versao: '1.10.0', comando: 'C:/Users/x/.pi/agent/bin/pi.cmd', orcaVe: true, linhas: [], inicio: 1, fim: 3 } }
  })
  await view.post('geral.mudou', { estado })
  assert.ok(view.find({ type: 'Callout', label: contem('Pi 1.10.0 instalado') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('O Orca já encontrou o Pi') }))
  assert.ok(view.find({ type: 'Badge', text: 'No seletor do Orca' }))
  assert.equal(view.find({ type: 'Badge', text: 'Falta o Pi' }), null)
  await view.press({ role: 'button', text: 'Entendi' })
  assert.equal(view.find({ type: 'Callout', label: contem('Pi 1.10.0 instalado') }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('servidores SSH: entrar com a senha uma vez, instalar o Pi lá, ver o progresso e os provedores chegando', async () => {
  const base: PiRemotoPublico = paraJson({ hostId: 'orca:ssh-1', nome: 'Servidor do projeto', origem: 'orca' as const, acesso: 'sem-acesso' as const, erroAcesso: 'All configured authentication methods failed', orcaConectado: true, verificando: false, levar: true, ferramentas: true })
  let servidores: PiRemotoPublico[] = [base]
  const host = mockHost({
    requests: {
      'geral.estado': () => ESTADO,
      'geral.idioma': null,
      'orq.listar': [],
      'orq.contexto': CONTEXTO,
      'contas.estado': CONTAS,
      'provedores.listar': () => ({ presets: PRESETS, provedores: [], claudeCode: null }),
      'pi.sincronizar': () => ESTADO.pi,
      'piRemoto.listar': () => servidores,
      'hosts.semSenha': () => ({ ok: true, passos: [], reconectarNoOrca: false }),
      'piRemoto.instalar': () => servidores[0],
      'piRemoto.cancelar': () => servidores[0],
      'piRemoto.verificar': () => servidores[0],
      'piRemoto.levar': (dados) => ({ ...servidores[0], levar: (dados as { levar: boolean }).levar }),
      'piRemoto.ferramentas': (dados) => ({ ...servidores[0], ferramentas: (dados as { ligadas: boolean }).ligadas })
    }
  })
  const view = await mount(panel, { host, locale: 'pt-BR' })
  await view.select({ label: 'Seções do ARGUS' }, 'provedores')
  assert.deepEqual(pedidos(host, 'piRemoto.listar')[0], { verificar: true }, 'ao abrir, olha os servidores que o Orca tem conectados')

  // O ARGUS ainda não entra: pede a senha uma vez, e ela vai para o "senha uma vez só".
  assert.ok(view.find({ text: 'Nos servidores SSH' }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Callout', label: contem('O ARGUS ainda não entra neste servidor') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Badge', text: 'Sem acesso' }))
  await view.type({ label: 'Senha do servidor' }, 'senha-de-teste')
  await view.press({ role: 'button', text: 'Entrar e configurar' })
  assert.deepEqual(pedidos(host, 'hosts.semSenha'), [{ id: 'orca:ssh-1', senha: 'senha-de-teste' }])
  assert.ok(!JSON.stringify(view.summary()).includes('senha-de-teste'), 'o campo fica vazio depois do clique')

  // Sem o Pi lá: o botão instala no servidor.
  servidores = [paraJson({ ...base, acesso: 'conectado' as const, erroAcesso: undefined, pi: null, verificadoEm: 1 })]
  await view.post('piRemoto.mudou', { hosts: servidores })
  assert.ok(view.find({ type: 'Callout', label: contem('Falta o Pi neste servidor') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Badge', text: 'Sem o Pi' }))
  // As ferramentas do ARGUS para os agentes daqui não dependem do Pi.
  assert.ok(view.find({ type: 'Switch', label: 'Ferramentas do ARGUS para os agentes deste servidor' }), view.summary().join('\n'))
  assert.ok(view.find({ text: 'Ligando as ferramentas a este computador…' }))
  servidores = [
    paraJson({
      ...servidores[0],
      tunel: { ativo: true, porta: 47616 },
      mcp: { agentes: [{ agente: 'claude', ok: true }, { agente: 'codex', ok: true }, { agente: 'antigravity', ok: false, erro: 'not plain JSON' }], em: 2 }
    })
  ]
  await view.post('piRemoto.mudou', { hosts: servidores })
  assert.ok(view.find({ text: contem('Prontas em: Claude Code, Codex.') }), view.summary().join('\n'))
  assert.ok(view.find({ text: 'Antigravity: não deu para registrar (not plain JSON)' }))
  assert.ok(view.find({ type: 'Badge', text: 'Ferramentas lá' }))
  await view.press({ role: 'button', text: 'Instalar o Pi neste servidor' })
  assert.deepEqual(pedidos(host, 'piRemoto.instalar'), [{ hostId: 'orca:ssh-1' }])

  // O progresso chega pelo evento, com as linhas do instalador de lá; dá para cancelar.
  servidores = [paraJson({ ...servidores[0], instalacao: { rodando: true, etapa: 'instalar' as const, linhas: ['Installing Pi...', 'Installing managed Pi dependencies'], inicio: 1 } })]
  await view.post('piRemoto.mudou', { hosts: servidores })
  assert.ok(view.find({ type: 'Callout', label: contem('Instalando o Pi no servidor') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Code', text: contem('Installing managed Pi dependencies') }))
  await view.press({ role: 'button', text: 'Cancelar' })
  assert.deepEqual(pedidos(host, 'piRemoto.cancelar'), [{ hostId: 'orca:ssh-1' }])

  // Falhou: diz o porquê e oferece tentar de novo.
  servidores = [
    paraJson({ ...servidores[0], instalacao: { rodando: false, ok: false, falha: 'saida' as const, detalhe: 'Error: Pi requires Node.js 22.19 or newer', linhas: ['Error: Pi requires Node.js 22.19 or newer'], inicio: 1, fim: 2 } })
  ]
  await view.post('piRemoto.mudou', { hosts: servidores })
  assert.ok(view.find({ type: 'Callout', label: contem('Não deu para instalar o Pi no servidor') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Code', text: contem('requires Node.js 22.19') }))
  await view.press({ role: 'button', text: 'Tentar de novo' })
  assert.equal(pedidos(host, 'piRemoto.instalar').length, 2)

  // Pronto: o túnel ligado, os provedores lá e o Orca de lá mostrando o Pi.
  servidores = [
    paraJson({
      ...base,
      acesso: 'conectado' as const,
      erroAcesso: undefined,
      verificadoEm: 3,
      pi: { versao: '1.10.0', caminho: '/home/deploy/.local/bin/pi' },
      orcaVe: true,
      tunel: { ativo: true, porta: 47616 },
      sincronizado: { provedores: 1, modelos: 11, em: 3, arquivo: '/home/deploy/.pi/agent/models.json' },
      instalacao: { rodando: false, ok: true, versao: '1.10.0', comando: '/home/deploy/.local/bin/pi', orcaVe: true, linhas: [], inicio: 1, fim: 3 }
    })
  ]
  await view.post('piRemoto.mudou', { hosts: servidores })
  assert.ok(view.find({ type: 'Callout', label: contem('Pi 1.10.0 instalado no servidor') }), view.summary().join('\n'))
  assert.ok(view.find({ type: 'Badge', text: 'Pi 1.10.0' }))
  assert.ok(view.find({ type: 'Badge', text: 'Provedores lá' }))
  assert.ok(view.find({ type: 'Badge', text: 'No seletor do Orca' }))
  assert.ok(view.find({ text: 'Ligado a este computador (porta 47616 no servidor)' }))
  assert.ok(view.find({ text: '1 provedor(es), 11 modelo(s) no Pi do servidor' }))
  assert.ok(view.find({ text: contem('O Orca de lá já mostra o Pi') }))
  await view.press({ role: 'button', text: 'Entendi' })
  assert.equal(view.find({ type: 'Callout', label: contem('Pi 1.10.0 instalado no servidor') }), null)

  // Desligar os provedores neste servidor.
  await view.toggle({ label: 'Levar os provedores para este servidor' })
  assert.deepEqual(pedidos(host, 'piRemoto.levar'), [{ hostId: 'orca:ssh-1', levar: false }])
  assert.ok(view.find({ text: 'Os seus provedores não vão para este servidor.' }), view.summary().join('\n'))
  // E as ferramentas.
  await view.toggle({ label: 'Ferramentas do ARGUS para os agentes deste servidor' })
  assert.deepEqual(pedidos(host, 'piRemoto.ferramentas'), [{ hostId: 'orca:ssh-1', ligadas: false }])
  assert.ok(view.find({ text: 'Os agentes deste servidor não recebem as ferramentas do ARGUS.' }), view.summary().join('\n'))

  // Sem servidores: a seção explica o que é, em vez de sumir.
  await view.post('piRemoto.mudou', { hosts: [] })
  assert.ok(view.find({ type: 'EmptyState', label: contem('Nenhum servidor SSH no Orca') }) ?? view.find({ text: 'Nenhum servidor SSH no Orca' }), view.summary().join('\n'))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()

  // Em inglês, a mesma seção (sem português).
  const viewEn = await mount(panel, { host, locale: 'en' })
  await viewEn.select({ label: 'ARGUS sections' }, 'provedores')
  await viewEn.post('piRemoto.mudou', { hosts: [paraJson({ ...base, acesso: 'conectado' as const, erroAcesso: undefined, pi: null, verificadoEm: 1 })] })
  assert.ok(viewEn.find({ text: 'On SSH servers' }), viewEn.summary().join('\n'))
  assert.ok(viewEn.find({ role: 'button', text: 'Install Pi on this server' }), viewEn.summary().join('\n'))
  await viewEn.unmount()
})
