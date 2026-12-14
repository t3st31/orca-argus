// O worker do ARGUS: liga provedores, missões (orquestração e subagentes), hosts SSH, o servidor
// MCP para os agentes, a ponte do Claude Code e o hook de lançamento. O Orca o mantém rodando
// enquanto o plugin está ligado (ele tem itens na barra de status).
import { randomBytes } from 'node:crypto'
import type { Disposable, JsonValue, OrcaWorkerApi, PanelRequestContext, PanelsApi } from 'orca/worker'
import type {
  ConfigGeral,
  ConfigOrq,
  ContextoOrq,
  EstadoGeral,
  HostPublico,
  MissaoPublica,
  ProvedorPublico,
  TrabalhoPublico,
  WorkspacePublico
} from './protocol'
import { RegistroProvedores, PRESETS } from './core/provedores'
import { listarModelos, testarProvedor } from './core/chat'
import { Orquestrador, type Missao } from './core/orquestrador'
import { PAPEIS } from './core/prompts'
import { RegistroHosts, type HostInfo } from './core/ssh/hosts'
import { aspasRemotas } from './core/ssh/conexoes'
import { copiar, executar, lerArquivo, listar } from './core/ssh/arquivos'
import { erroDoServidor, ServidorMcp } from './core/mcp'
import { criarFerramentas, INSTRUCOES_MCP, Trabalhos } from './core/ferramentas'
import { PonteAnthropic } from './core/ponteAnthropic'
import { envDoClaudeCode, type ConfigClaudeCode } from './core/lancamento'
import { agentesInstalados, type AgenteInstalado, type PonteOrca } from './core/orcaAgentes'
import { cortar, ehObjeto, formatarBytes, textoDoErro } from './core/util'
import { definirIdioma, idiomaAtual, idiomaDoSistema, t } from './i18n'

export const VERSAO = '1.0.0'
const portaDoAmbiente = (nome: string, padrao: number): number => {
  const v = Number(process.env[nome])
  return Number.isInteger(v) && v >= 0 && v < 65536 && process.env[nome] !== '' && process.env[nome] !== undefined ? v : padrao
}
/** A porta que o manifesto anuncia em contributes.mcpServers. */
export const PORTA_MCP = portaDoAmbiente('ARGUS_PORTA_MCP', 47615)
export const PORTA_PONTE = portaDoAmbiente('ARGUS_PORTA_PONTE', 47616)

const CONFIG_ORQ_PADRAO: ConfigOrq = {
  maxParalelo: 4,
  maxFrentes: 4,
  rodadasRevisao: 2,
  modeloPlanejador: '',
  modeloRevisor: '',
  modeloSintese: '',
  poolSubagentes: [],
  agentePadrao: 'claude',
  limiteAgenteMin: 60
}
const CONFIG_GERAL_PADRAO: ConfigGeral = { keepaliveSegundos: 15, ferramentasDeHosts: true, cliOrca: '' }

type Instancia = {
  mcp: ServidorMcp
  ponte: PonteAnthropic
  hosts: RegistroHosts
  trabalhos: Trabalhos
  timers: ReturnType<typeof setInterval>[]
}
let instancia: Instancia | null = null

function numeroEntre(v: unknown, padrao: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : padrao
  return Math.max(min, Math.min(max, n))
}

function normalizarConfigOrq(bruto: unknown): ConfigOrq {
  const o = ehObjeto(bruto) ? bruto : {}
  const s = (v: unknown, padrao: string): string => (typeof v === 'string' ? v.trim() : padrao)
  return {
    maxParalelo: numeroEntre(o.maxParalelo, CONFIG_ORQ_PADRAO.maxParalelo, 1, 12),
    maxFrentes: numeroEntre(o.maxFrentes, CONFIG_ORQ_PADRAO.maxFrentes, 1, 8),
    rodadasRevisao: numeroEntre(o.rodadasRevisao, CONFIG_ORQ_PADRAO.rodadasRevisao, 0, 3),
    modeloPlanejador: s(o.modeloPlanejador, ''),
    modeloRevisor: s(o.modeloRevisor, ''),
    modeloSintese: s(o.modeloSintese, ''),
    poolSubagentes: Array.isArray(o.poolSubagentes) ? o.poolSubagentes.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 12) : [],
    agentePadrao: s(o.agentePadrao, CONFIG_ORQ_PADRAO.agentePadrao) || CONFIG_ORQ_PADRAO.agentePadrao,
    limiteAgenteMin: numeroEntre(o.limiteAgenteMin, CONFIG_ORQ_PADRAO.limiteAgenteMin, 5, 480)
  }
}

function normalizarConfigGeral(bruto: unknown): ConfigGeral {
  const o = ehObjeto(bruto) ? bruto : {}
  return {
    keepaliveSegundos: numeroEntre(o.keepaliveSegundos, CONFIG_GERAL_PADRAO.keepaliveSegundos, 5, 120),
    ferramentasDeHosts: typeof o.ferramentasDeHosts === 'boolean' ? o.ferramentasDeHosts : CONFIG_GERAL_PADRAO.ferramentasDeHosts,
    cliOrca: typeof o.cliOrca === 'string' ? o.cliOrca.trim() : ''
  }
}

function missaoPublica(m: Missao, saidaMax = 60_000, sinteseMax = 64_000): MissaoPublica {
  return {
    id: m.id,
    titulo: m.titulo,
    pedido: cortar(m.pedido, 8000),
    modo: m.modo,
    estado: m.estado,
    criadaEm: m.criadaEm,
    terminadaEm: m.terminadaEm,
    planejador: m.planejador,
    rodada: m.rodada,
    rodadasMax: m.rodadasMax,
    frentes: m.frentes.map((f) => ({
      id: f.id,
      indice: f.indice,
      papel: f.papel,
      titulo: f.titulo,
      objetivo: cortar(f.objetivo, 2000),
      estado: f.estado,
      saida: f.saida && saidaMax > 0 ? cortar(f.saida, saidaMax) : undefined,
      erro: f.erro,
      rota: f.rota,
      inicio: f.inicio,
      fim: f.fim,
      terminalId: f.terminalId,
      workspaceId: f.workspaceId
    })),
    pareceres: m.pareceres,
    sintese: m.sintese && sinteseMax > 0 ? cortar(m.sintese, sinteseMax) : undefined,
    erro: m.erro,
    agente: m.agente,
    eventos: m.eventos.slice(-60),
    uso: m.uso
  }
}

function provedorPublico(p: ReturnType<RegistroProvedores['listar']>[number]): ProvedorPublico {
  return {
    id: p.id,
    presetId: p.presetId,
    nome: p.nome,
    protocolo: p.protocolo,
    baseUrl: p.baseUrl,
    anthropicBaseUrl: p.anthropicBaseUrl,
    modelos: p.modelos.slice(0, 500),
    modeloPadrao: p.modeloPadrao,
    ativo: p.ativo,
    temChave: p.temChave,
    padrao: p.padrao,
    teste: p.teste
  }
}

function hostPublico(h: HostInfo): HostPublico {
  return { ...h }
}

/** Repete a última chamada no fim da janela (não perde a última mudança). */
function limitador(ms: number, fazer: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let ultimo = 0
  return () => {
    const agora = Date.now()
    if (timer) return
    const espera = Math.max(0, ultimo + ms - agora)
    timer = setTimeout(() => {
      timer = null
      ultimo = Date.now()
      fazer()
    }, espera)
  }
}

/** O Orca valida respostas, avisos e o armazenamento como JSON estrito: um `undefined` dentro de
 *  um objeto (ou NaN) faz a resposta inteira ser recusada. Passa tudo por JSON antes de sair. */
export function jsonEstrito(valor: unknown): JsonValue {
  if (valor === undefined) return null
  const texto = JSON.stringify(valor)
  return texto === undefined ? null : (JSON.parse(texto) as JsonValue)
}

/** Também segura cada pedido até a ativação terminar: um painel aberto pode pedir antes disso, e a
 *  resposta tem de vir completa (os hosts, por exemplo, só existem depois de lidos). */
function painelJsonEstrito(painel: PanelsApi, pronto: Promise<void>): PanelsApi {
  const handle = (nome: string, fazer: (entrada: JsonValue | undefined, ctx: PanelRequestContext) => unknown): Disposable =>
    painel.handle(nome as never, (async (entrada: JsonValue | undefined, ctx: PanelRequestContext) => {
      await pronto
      return jsonEstrito(await fazer(entrada, ctx))
    }) as never)
  const post = (evento: string, carga?: unknown, opcoes?: { panel?: string }): void => painel.post(evento as never, jsonEstrito(carga) as never, opcoes)
  return { handle: handle as PanelsApi['handle'], post: post as PanelsApi['post'] }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const log = (m: string): void => orca.log(m)
  let marcarPronto = (): void => undefined
  const pronto = new Promise<void>((resolver) => (marcarPronto = resolver))
  const painel = painelJsonEstrito(orca.panels, pronto)
  const armazenamento = {
    get: async (chave: string): Promise<unknown> => orca.storage.get(chave),
    set: async (chave: string, valor: unknown): Promise<void> => orca.storage.set(chave, jsonEstrito(valor))
  }
  const cofre = {
    get: (chave: string) => orca.secrets.get(chave),
    set: (chave: string, valor: string) => orca.secrets.set(chave, valor),
    delete: (chave: string) => orca.secrets.delete(chave)
  }

  const idiomaSalvo = await orca.storage.get('idioma')
  definirIdioma(typeof idiomaSalvo === 'string' ? idiomaSalvo : idiomaDoSistema())

  let configOrq = normalizarConfigOrq(await orca.storage.get('config.orq'))
  let configGeral = normalizarConfigGeral(await orca.storage.get('config.geral'))
  let claudeCode: ConfigClaudeCode | null = null
  {
    const bruto = await orca.storage.get('claudeCode')
    if (ehObjeto(bruto) && typeof bruto.provedorId === 'string' && bruto.provedorId) {
      claudeCode = {
        provedorId: bruto.provedorId,
        modelo: typeof bruto.modelo === 'string' ? bruto.modelo : '',
        modeloRapido: typeof bruto.modeloRapido === 'string' ? bruto.modeloRapido : undefined,
        remotos: bruto.remotos === true
      }
    }
  }

  const provedores = new RegistroProvedores(armazenamento, cofre)
  await provedores.carregar()

  const ponteOrca: PonteOrca = {
    chamar: <T>(metodo: string, params?: unknown) => (orca.host.call as (m: string, p?: unknown) => Promise<unknown>)(metodo, params) as Promise<T>,
    tem: (metodo: string) => orca.host.has(metodo)
  }

  const hosts = new RegistroHosts({
    armazenamento,
    log,
    cliOrca: () => configGeral.cliOrca,
    keepaliveSegundos: () => configGeral.keepaliveSegundos
  })

  const avisar = (titulo: string, corpo: string): void => {
    void orca.host.call('notifications.show', { title: titulo, body: corpo }).catch(() => undefined)
  }

  const orquestrador = new Orquestrador({
    provedores,
    armazenamento,
    log,
    config: () => configOrq,
    ponte: ponteOrca,
    avisar,
    diffRemoto: async (hostId, caminho) => {
      const id = `orca:${hostId.replace(/^ssh:/, '')}`
      const c = hosts.conexao(id)
      const q = aspasRemotas(caminho)
      const r = await c.exec(`git -C ${q} status --porcelain; echo; git -C ${q} diff HEAD --stat; echo; git -C ${q} diff HEAD`, { timeoutMs: 30_000, maxBytes: 2 * 1024 * 1024 })
      return r.stdout
    }
  })
  await orquestrador.carregar()

  const trabalhos = new Trabalhos()
  const titulosTrabalhos = new Map<string, string>()

  let agentesCache: { em: number; lista: AgenteInstalado[] } | null = null
  const agentes = async (): Promise<AgenteInstalado[]> => {
    if (agentesCache && Date.now() - agentesCache.em < 5 * 60_000) return agentesCache.lista
    const lista = await agentesInstalados(configGeral.cliOrca)
    agentesCache = { em: Date.now(), lista }
    return lista
  }

  const ferramentas = criarFerramentas({
    hosts,
    orquestrador,
    provedores,
    trabalhos,
    ponte: ponteOrca,
    agentes,
    hostsLiberados: () => configGeral.ferramentasDeHosts
  })

  const mcp = new ServidorMcp({
    porta: PORTA_MCP,
    versao: VERSAO,
    instrucoes: INSTRUCOES_MCP,
    ferramentas: () => ferramentas,
    log,
    aoChamar: () => postarGeral()
  })

  let tokenPonte = (await orca.secrets.get('ponte.token').catch(() => null)) ?? ''
  if (!tokenPonte) {
    tokenPonte = randomBytes(24).toString('hex')
    await orca.secrets.set('ponte.token', tokenPonte).catch((erro) => log(`token da ponte: ${textoDoErro(erro)}`))
  }
  const ponte = new PonteAnthropic({ porta: PORTA_PONTE, token: () => tokenPonte, provedores, log })

  instancia = { mcp, ponte, hosts, trabalhos, timers: [] }

  // ---------- eventos para os painéis ----------

  const estadoGeral = (): EstadoGeral => {
    const avisos: string[] = []
    if (!mcp.estado.ouvindo) avisos.push(t('geral.avisoMcp', { erro: erroDoServidor(mcp.estado) ?? '' }))
    if (claudeCode && !ponte.estado.ouvindo) avisos.push(t('geral.avisoPonte', { erro: erroDoServidor(ponte.estado) ?? '' }))
    return {
      versao: VERSAO,
      config: configGeral,
      mcp: { ...mcp.estado, erro: erroDoServidor(mcp.estado), url: mcp.url },
      ponte: { ...ponte.estado, erro: erroDoServidor(ponte.estado) },
      provedores: provedores.listar().filter((p) => p.ativo).length,
      hosts: hosts.listar().length,
      missoesRodando: orquestrador.listar().filter((m) => !['concluida', 'falhou', 'cancelada'].includes(m.estado)).length,
      claudeCode,
      avisos
    }
  }
  const postarGeral = limitador(1000, () => {
    painel.post('geral.mudou', { estado: estadoGeral() })
    void atualizarBarra()
  })

  const missoesPendentes = new Set<string>()
  const postarMissoes = limitador(350, () => {
    for (const id of missoesPendentes) {
      const m = orquestrador.obter(id)
      if (m) painel.post('missao.mudou', { missao: missaoPublica(m, 6000, 32_000) })
    }
    missoesPendentes.clear()
  })
  orquestrador.on('mudou', (m: Missao) => {
    missoesPendentes.add(m.id)
    postarMissoes()
    postarGeral()
  })
  orquestrador.on('lista', () => painel.post('missao.lista', { missoes: orquestrador.listar().map((m) => missaoPublica(m, 0, 0)) }))

  const parciais = new Map<string, Record<string, string>>()
  const postarParciais = limitador(700, () => {
    for (const [missaoId, partes] of parciais) painel.post('missao.parcial', { missaoId, partes })
    parciais.clear()
  })
  orquestrador.on('parcial', (p: { missaoId: string; frenteId: string; texto: string }) => {
    const partes = parciais.get(p.missaoId) ?? {}
    partes[p.frenteId] = p.texto
    parciais.set(p.missaoId, partes)
    postarParciais()
  })

  const postarHosts = limitador(500, () => {
    painel.post('hosts.mudou', { hosts: hosts.listar().map(hostPublico) })
    postarGeral()
  })
  hosts.on('mudou', postarHosts)

  const trabalhoPublico = (id: string): TrabalhoPublico | undefined => {
    const tr = trabalhos.listar().find((x) => x.id === id)
    return tr ? { ...tr, titulo: titulosTrabalhos.get(id) } : undefined
  }

  // ---------- barra de status ----------

  const atualizarBarra = async (): Promise<void> => {
    if (!orca.host.has('statusBar.update')) return
    const rodando = orquestrador.listar().filter((m) => !['concluida', 'falhou', 'cancelada'].includes(m.estado)).length
    const lista = hosts.listar().filter((h) => h.origem !== 'local')
    const conectados = lista.filter((h) => h.estado === 'conectado').length
    const pedemSenha = lista.filter((h) => h.orcaPedeSenha && !h.semSenhaEm)
    await orca.host
      .call('statusBar.update', {
        id: 'argus',
        text: rodando ? t('barra.argusRodando', { n: rodando }) : 'ARGUS',
        tone: rodando ? 'accent' : mcp.estado.ouvindo ? 'neutral' : 'warning',
        tooltip: t('barra.argusDica', { provedores: provedores.listar().filter((p) => p.ativo).length, mcp: mcp.estado.ouvindo ? mcp.url : (erroDoServidor(mcp.estado) ?? '-') })
      })
      .catch(() => undefined)
    await orca.host
      .call('statusBar.update', {
        id: 'argus-hosts',
        text: t('barra.hosts', { conectados, total: lista.length }),
        tone: pedemSenha.length ? 'warning' : conectados ? 'success' : 'neutral',
        tooltip: pedemSenha.length ? t('barra.hostsPedemSenha', { nomes: pedemSenha.map((h) => h.nome).join(', ') }) : t('barra.hostsDica')
      })
      .catch(() => undefined)
  }

  // ---------- hook: Claude Code com o provedor escolhido ----------

  let workspacesCache: { em: number; mapa: Map<string, string | null> } = { em: 0, mapa: new Map() }
  const atualizarWorkspaces = async (): Promise<void> => {
    try {
      const r = await orca.host.call('workspace.list', {})
      workspacesCache = { em: Date.now(), mapa: new Map(r.workspaces.map((w) => [w.id, w.hostId])) }
    } catch {
      // sem workspace:read ou Orca ocupado: segue com o que tem
    }
  }

  orca.hooks.on('agent.launch.before', async (evento, next) => {
    if (!claudeCode || !/^claude\b/i.test(evento.agent)) return next(evento)
    let hostId: string | null | undefined = null
    if (evento.workspaceId) {
      hostId = workspacesCache.mapa.get(evento.workspaceId)
      if (hostId === undefined) {
        await Promise.race([atualizarWorkspaces(), new Promise((r) => setTimeout(r, 1200))])
        hostId = workspacesCache.mapa.get(evento.workspaceId)
        // Workspace desconhecido: não arrisca mandar a ponte local para um servidor.
        if (hostId === undefined) return next(evento)
      }
    }
    const remoto = !!hostId && hostId !== 'local'
    const r = envDoClaudeCode(claudeCode, provedores, { ouvindo: ponte.estado.ouvindo, token: tokenPonte, baseUrl: (id) => ponte.baseUrl(id) }, remoto)
    if (!r) return next(evento)
    log(`Claude Code → ${provedores.obter(claudeCode.provedorId)?.nome ?? '?'} (${r.via})`)
    return next({ ...evento, env: { ...evento.env, ...r.env } })
  })

  orca.events.on('agent.status.changed', (p) => orquestrador.aoStatusAgente({ terminalId: p.terminalId, state: p.state }))
  orca.events.on('workspace.created', () => void atualizarWorkspaces())
  orca.events.on('workspace.removed', () => void atualizarWorkspaces())

  // ---------- comandos ----------

  orca.commands.register('argus.estado', () => {
    const e = estadoGeral()
    return [
      `ARGUS ${VERSAO}`,
      `MCP: ${e.mcp.ouvindo ? e.mcp.url : `${t('geral.parado')} (${e.mcp.erro ?? ''})`}`,
      `${t('geral.provedores')}: ${e.provedores}`,
      `${t('geral.hosts')}: ${e.hosts}`,
      `${t('geral.missoesRodando')}: ${e.missoesRodando}`
    ].join('\n')
  })
  orca.commands.register('argus.atualizarHosts', async () => {
    await hosts.atualizar()
    return t('hosts.atualizados', { n: hosts.listar().length })
  })

  // ---------- pedidos dos painéis ----------

  const exigir = (cond: unknown, mensagem: string): void => {
    if (!cond) throw Object.assign(new Error(mensagem), { code: 'invalid_params' })
  }

  painel.handle('geral.estado', () => estadoGeral())
  painel.handle('geral.idioma', async ({ idioma }) => {
    definirIdioma(idioma)
    await armazenamento.set('idioma', idiomaAtual())
    // Os avisos do estado geral são montados no worker: manda de novo, já no idioma do painel.
    postarGeral()
    return null
  })
  painel.handle('geral.config', async (mudancas) => {
    configGeral = normalizarConfigGeral({ ...configGeral, ...mudancas })
    await armazenamento.set('config.geral', configGeral)
    hosts.aplicarKeepalive()
    postarGeral()
    return configGeral
  })

  painel.handle('provedores.listar', () => ({
    presets: PRESETS.map((p) => ({
      id: p.id,
      nome: p.nome,
      protocolo: p.protocolo,
      baseUrl: p.baseUrl,
      precisaChave: p.precisaChave,
      site: p.site,
      local: p.local,
      anthropic: !!p.anthropicBaseUrl || p.protocolo === 'anthropic'
    })),
    provedores: provedores.listar().map(provedorPublico),
    claudeCode
  }))

  painel.handle('provedores.adicionar', async (dados, ctx) => {
    const p = await provedores.adicionar(dados)
    // Já busca os modelos e testa, para o provedor aparecer pronto.
    let teste: { ok: boolean; detalhe: string; latenciaMs?: number } | undefined
    try {
      const pronto = provedores.pronto(p.id)
      const r = await testarProvedor(pronto, undefined, ctx.signal)
      if (r.modelos?.length) await provedores.atualizar(p.id, { modelos: [...new Set([...p.modelos, ...r.modelos])] })
      if (!p.modeloPadrao && r.ok && r.modeloUsado) await provedores.atualizar(p.id, { modeloPadrao: r.modeloUsado })
      await provedores.atualizar(p.id, { teste: { ok: r.ok, em: Date.now(), detalhe: r.detalhe, latenciaMs: r.latenciaMs } })
      teste = { ok: r.ok, detalhe: r.detalhe, latenciaMs: r.latenciaMs }
    } catch (erro) {
      teste = { ok: false, detalhe: textoDoErro(erro) }
    }
    postarGeral()
    const final = provedores.listar().find((x) => x.id === p.id)!
    return { provedor: provedorPublico(final), teste }
  })

  painel.handle('provedores.atualizar', async ({ id, ...mudancas }) => {
    await provedores.atualizar(id, mudancas)
    postarGeral()
    return provedorPublico(provedores.listar().find((x) => x.id === id)!)
  })

  painel.handle('provedores.remover', async ({ id }) => {
    await provedores.remover(id)
    if (claudeCode?.provedorId === id) {
      claudeCode = null
      await orca.storage.delete('claudeCode')
    }
    postarGeral()
    return null
  })

  painel.handle('provedores.padrao', async ({ id }) => {
    await provedores.definirPadrao(id)
    return null
  })

  painel.handle('provedores.modelos', async ({ id }, ctx) => {
    const modelos = await listarModelos(provedores.pronto(id), ctx.signal)
    if (!modelos.length) throw new Error(t('provedor.semListaModelos'))
    const p = provedores.obter(id)!
    await provedores.atualizar(id, { modelos, ...(p.modeloPadrao ? {} : { modeloPadrao: modelos[0] }) })
    return { modelos }
  })

  painel.handle('provedores.testar', async ({ id, modelo }, ctx) => {
    const r = await testarProvedor(provedores.pronto(id), modelo, ctx.signal)
    if (r.modelos?.length) {
      const p = provedores.obter(id)!
      await provedores.atualizar(id, { modelos: [...new Set([...p.modelos, ...r.modelos])] })
    }
    await provedores.atualizar(id, { teste: { ok: r.ok, em: Date.now(), detalhe: r.detalhe, latenciaMs: r.latenciaMs } })
    return { ok: r.ok, detalhe: r.detalhe, latenciaMs: r.latenciaMs, modeloUsado: r.modeloUsado }
  })

  painel.handle('provedores.claudeCode', async (cfg) => {
    if (!cfg.provedorId) {
      claudeCode = null
      await orca.storage.delete('claudeCode')
    } else {
      exigir(provedores.obter(cfg.provedorId), t('provedor.naoEncontrado', { ref: cfg.provedorId }))
      claudeCode = { provedorId: cfg.provedorId, modelo: cfg.modelo ?? '', modeloRapido: cfg.modeloRapido || undefined, remotos: cfg.remotos === true }
      await armazenamento.set('claudeCode', claudeCode)
      if (!ponte.estado.ouvindo) await ponte.iniciar()
    }
    postarGeral()
    return claudeCode
  })

  painel.handle('orq.contexto', async (): Promise<ContextoOrq> => {
    let workspaces: WorkspacePublico[] = []
    let focado: string | undefined
    let erroOrca: string | undefined
    try {
      const r = await orca.host.call('workspace.list', {})
      workspaces = r.workspaces.map((w) => ({ id: w.id, nome: w.project && w.project !== w.name ? `${w.project} · ${w.name}` : w.name, caminho: w.path, hostId: w.hostId, tipo: w.kind, projectId: w.projectId, branch: w.branch }))
      workspacesCache = { em: Date.now(), mapa: new Map(r.workspaces.map((w) => [w.id, w.hostId])) }
    } catch (erro) {
      erroOrca = textoDoErro(erro)
    }
    try {
      focado = (await orca.host.call('workspace.readContext', {}))?.workspaceId
    } catch {
      // nada focado
    }
    const lista = await agentes().catch((erro) => {
      erroOrca = erroOrca ?? textoDoErro(erro)
      return [] as AgenteInstalado[]
    })
    const rotas = provedores
      .listar()
      .filter((p) => p.ativo)
      .flatMap((p) => [...new Set([p.modeloPadrao, ...p.modelos].filter(Boolean) as string[])].slice(0, 120).map((m) => ({ valor: `${p.id}/${m}`, rotulo: `${p.nome} · ${m}` })))
      .slice(0, 480)
    return { workspaces, focado, agentes: lista, papeis: PAPEIS.map((p) => ({ id: p.id, nome: p.nome })), config: configOrq, rotas, erroOrca }
  })

  painel.handle('orq.config', async (mudancas) => {
    configOrq = normalizarConfigOrq({ ...configOrq, ...mudancas })
    await armazenamento.set('config.orq', configOrq)
    return configOrq
  })

  painel.handle('orq.iniciar', async (dados) => {
    const m = await orquestrador.iniciar(dados)
    return { id: m.id }
  })
  painel.handle('orq.listar', () => orquestrador.listar().map((m) => missaoPublica(m, 0, 0)))
  painel.handle('orq.obter', ({ id }) => {
    const m = orquestrador.obter(id)
    return m ? missaoPublica(m) : null
  })
  painel.handle('orq.cancelar', ({ id }) => {
    orquestrador.cancelar(id)
    return null
  })
  painel.handle('orq.remover', async ({ id }) => {
    await orquestrador.remover(id)
    return null
  })
  painel.handle('orq.abrirTerminal', async ({ terminalId }) => {
    const r = await orca.host.call('terminal.focus', { terminalId })
    return { ok: r.focused }
  })

  painel.handle('hosts.listar', async ({ atualizar }) => {
    if (atualizar) await hosts.atualizar()
    return { hosts: hosts.listar().map(hostPublico), orcaLido: hosts.fonteOrca.ok, motivoOrca: hosts.fonteOrca.motivo }
  })
  painel.handle('hosts.conectar', async ({ id }) => hostPublico(await hosts.conectar(id)))
  painel.handle('hosts.desconectar', ({ id }) => {
    hosts.desconectar(id)
    return null
  })
  painel.handle('hosts.manter', async ({ id, manter }) => {
    await hosts.definirManter(id, manter)
    return null
  })
  painel.handle('hosts.adicionar', async (dados) => hostPublico(await hosts.adicionarManual(dados)))
  painel.handle('hosts.remover', async ({ id }) => {
    await hosts.removerManual(id)
    return null
  })
  painel.handle('hosts.semSenha', async ({ id, senha, keepaliveServidor, senhaSudo }) => {
    const r = await hosts.configurarSemSenha(id, senha, {
      keepaliveServidor,
      senhaSudo,
      aoPasso: (passo) => painel.post('semSenha.passo', { id, passo })
    })
    postarHosts()
    return r
  })
  painel.handle('hosts.ligar', async ({ origem, destino }) => hosts.ligarHosts(origem, destino))

  painel.handle('arquivos.listar', async ({ host, caminho }) => listar(hosts.lado(host), caminho))
  painel.handle('arquivos.ler', async ({ host, caminho }) => {
    const r = await lerArquivo(hosts.lado(host), caminho, 256 * 1024)
    return { caminho: r.caminho, tamanho: r.tamanho, truncado: r.truncado, binario: r.binario, texto: r.texto }
  })
  painel.handle('arquivos.criarPasta', async ({ host, caminho }) => {
    const lado = hosts.lado(host)
    if (lado.tipo === 'local') await import('node:fs/promises').then((fs) => fs.mkdir(caminho, { recursive: true }))
    else {
      const r = await executar(lado, `mkdir -p ${aspasRemotas(caminho)}`)
      if (r.codigo !== 0) throw new Error(r.stderr.trim() || `mkdir: ${r.codigo}`)
    }
    return null
  })
  painel.handle('arquivos.copiar', async ({ origem, destino, ignorar }) => {
    exigir(origem.length > 0, t('arquivos.nadaSelecionado'))
    const ladoDestino = hosts.lado(destino.host)
    const nomeDestino = hosts.obter(destino.host)?.nome ?? destino.host
    const ids: string[] = []
    for (const o of origem) {
      const ladoOrigem = hosts.lado(o.host)
      const nomeOrigem = hosts.obter(o.host)?.nome ?? o.host
      const trabalho = trabalhos.criar('copy', async (progresso, sinal) => {
        const r = await copiar(
          { lado: ladoOrigem, caminho: o.caminho },
          { lado: ladoDestino, caminho: destino.caminho },
          {
            ignorar,
            signal: sinal,
            aoProgresso: (p) => {
              progresso(`${formatarBytes(p.bytes)}${p.arquivos ? ` · ${p.arquivos}` : ''}`)
              const tr = trabalhoPublico(trabalho.id)
              if (tr) painel.post('trabalho.mudou', { trabalho: tr })
            }
          }
        )
        return t('arquivos.copiado', { destino: r.destinoFinal, host: nomeDestino, tamanho: formatarBytes(r.bytes) })
      })
      titulosTrabalhos.set(trabalho.id, `${nomeOrigem}:${o.caminho} → ${nomeDestino}:${destino.caminho}`)
      ids.push(trabalho.id)
      void trabalhos.aoTerminar(trabalho.id).then(() => {
        const tr = trabalhoPublico(trabalho.id)
        if (tr) painel.post('trabalho.mudou', { trabalho: tr })
        if (tr?.estado === 'erro') avisar(t('arquivos.copiaFalhou'), `${tr.titulo ?? ''}\n${tr.erro ?? ''}`)
      })
    }
    return { trabalhos: ids }
  })
  painel.handle('arquivos.trabalhos', () => trabalhos.listar().map((x) => ({ ...x, titulo: titulosTrabalhos.get(x.id) })))
  painel.handle('arquivos.cancelar', ({ id }) => {
    trabalhos.cancelar(id)
    return null
  })

  // ---------- partida ----------

  try {
    await mcp.iniciar()
    await ponte.iniciar()
    await hosts.iniciar().catch((erro) => log(`hosts: ${textoDoErro(erro)}`))
    postarHosts()
  } finally {
    marcarPronto()
  }
  void atualizarWorkspaces()
  instancia.timers.push(
    setInterval(() => hosts.limparOciosas(), 60_000),
    setInterval(() => void atualizarWorkspaces(), 60_000),
    // O Orca pode conectar/desconectar os hosts dele: relê a cada 2 min.
    setInterval(() => void hosts.atualizar().catch(() => undefined), 120_000)
  )
  void atualizarBarra()
  log(`ARGUS ${VERSAO} ativo (MCP ${mcp.estado.ouvindo ? mcp.url : mcp.estado.erro}; ponte ${ponte.estado.ouvindo ? 'ok' : ponte.estado.erro})`)
}

export async function deactivate(): Promise<void> {
  const i = instancia
  instancia = null
  if (!i) return
  for (const timer of i.timers) clearInterval(timer)
  i.trabalhos.cancelarTodos()
  i.hosts.fecharTudo()
  await Promise.all([i.mcp.parar(), i.ponte.parar()])
}
