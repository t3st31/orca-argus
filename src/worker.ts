// O worker do ARGUS: liga provedores, missões (orquestração e subagentes), hosts SSH, o servidor
// MCP para os agentes, a ponte do Claude Code e o hook de lançamento. O Orca o mantém rodando
// enquanto o plugin está ligado (ele tem itens na barra de status).
import { randomBytes } from 'node:crypto'
import type { Disposable, JsonValue, OrcaWorkerApi, PanelRequestContext, PanelsApi } from 'orca/worker'
import type {
  ConfigGeral,
  ConfigOrq,
  ContextoOrq,
  EstadoContasPublico,
  EstadoGeral,
  EstadoPiPublico,
  HostPublico,
  InstalacaoPiPublica,
  MissaoPublica,
  ProvedorPublico,
  TrabalhoPublico,
  WorkspacePublico
} from './protocol'
import { modelosAtivos, RegistroProvedores, PRESETS } from './core/provedores'
import { listarModelosComDetalhes, testarProvedor } from './core/chat'
import { caminhoDoIcone, marcaDoProvedor } from './icones'
import { pastaDoPi, PREFIXO_PI, provedoresParaPi, sincronizarPi, type EstadoPi } from './core/pi'
import { PiNosServidores } from './core/piServidores'
import { instalarPi, type ResultadoInstalarPi } from './core/instalarPi'
import { agenteDeConta, limiteNoTerminal, TrocaDeContas, type AgenteConta } from './core/contas'
import { listarAmbientesOrca, rodarOrca, type AmbienteOrca } from './core/orcaCli'
import { Orquestrador, type Missao } from './core/orquestrador'
import { CONTINUAR_SESSAO, PAPEIS } from './core/prompts'
import { RegistroHosts, type HostInfo } from './core/ssh/hosts'
import { aspasRemotas, ehErroDeAutenticacao } from './core/ssh/conexoes'
import { copiar, executar, lerArquivo, listar } from './core/ssh/arquivos'
import { atenderMcp, erroDoServidor, ServidorMcp } from './core/mcp'
import { criarFerramentas, instrucoesParaServidor, INSTRUCOES_MCP, Trabalhos, type DepsFerramentas } from './core/ferramentas'
import { PonteAnthropic, tokenDerivado, tokenDoServidor, tokenMcpDoServidor } from './core/ponteAnthropic'
import { envDoClaudeCode, type ConfigClaudeCode } from './core/lancamento'
import { agentesInstalados, enviarAoAgente, estadoDoAgente, lerTerminal, type AgenteInstalado, type PonteOrca } from './core/orcaAgentes'
import { cortar, ehObjeto, formatarBytes, textoDoErro } from './core/util'
import { definirIdioma, idiomaAtual, idiomaDoSistema, t } from './i18n'

export const VERSAO = '1.2.0'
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
  piServidores?: PiNosServidores
  trabalhos: Trabalhos
  timers: ReturnType<typeof setInterval>[]
  /** Cancela a instalação do Pi que estiver rodando. */
  pararInstalacao?: () => void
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

/** Quantos modelos vão ao painel (a busca do editor de modelos corre sobre eles). */
const MODELOS_NO_PAINEL = 3000

function provedorPublico(p: ReturnType<RegistroProvedores['listar']>[number]): ProvedorPublico {
  const modelos = p.modelos.slice(0, MODELOS_NO_PAINEL)
  const ativos = modelosAtivos(p)
  const detalhes: ProvedorPublico['detalhes'] = {}
  for (const m of modelos) if (p.detalhes?.[m]) detalhes[m] = p.detalhes[m]
  return {
    id: p.id,
    presetId: p.presetId,
    nome: p.nome,
    protocolo: p.protocolo,
    baseUrl: p.baseUrl,
    anthropicBaseUrl: p.anthropicBaseUrl,
    // Os ativos e os manuais sempre vão, mesmo além do corte.
    modelos: [...new Set([...modelos, ...ativos, ...(p.modelosManuais ?? [])])],
    totalModelos: p.modelos.length,
    modelosAtivos: ativos,
    modelosManuais: p.modelosManuais ?? [],
    detalhes,
    modeloPadrao: p.modeloPadrao,
    ativo: p.ativo,
    temChave: p.temChave,
    padrao: p.padrao,
    icone: caminhoDoIcone(p.icone),
    noOrca: p.noOrca !== false,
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

  // ---------- contas do Claude Code e do Codex: troca quando uma bate o limite ----------

  const contas = new TrocaDeContas({
    listar: () => rodarOrca(['account', 'list'], { preferido: configGeral.cliOrca, timeoutMs: 30_000 }),
    selecionar: (agente, conta) => rodarOrca(['account', 'select', '--agent', agente, '--account', conta], { preferido: configGeral.cliOrca, timeoutMs: 30_000 }),
    armazenamento,
    log,
    avisar,
    aoMudar: () => postarContas()
  })
  await contas.carregar().catch((erro) => log(`contas: ${textoDoErro(erro)}`))
  const postarContas = limitador(800, () => {
    void contas
      .estado()
      .then((estado: EstadoContasPublico) => painel.post('contas.mudou', { estado }))
      .catch(() => undefined)
  })
  /** A mensagem de limite no fim de um terminal de agente: marca a conta e troca (contas.ts). */
  const limiteDoTerminal = async (agenteBruto: string, terminalId: string, saida: string) => {
    const agente = agenteDeConta(agenteBruto)
    if (!agente) return null
    const mensagem = limiteNoTerminal(saida, Date.now())
    if (!mensagem) return null
    return contas.aoLimite(agente, mensagem, terminalId)
  }

  const orquestrador = new Orquestrador({
    provedores,
    armazenamento,
    log,
    config: () => configOrq,
    ponte: ponteOrca,
    avisar,
    limiteDeConta: ({ agente, terminalId, saida }) => limiteDoTerminal(agente, terminalId, saida),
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

  const depsFerramentas: DepsFerramentas = {
    hosts,
    orquestrador,
    provedores,
    trabalhos,
    ponte: ponteOrca,
    agentes,
    hostsLiberados: () => configGeral.ferramentasDeHosts
  }
  const ferramentas = criarFerramentas(depsFerramentas)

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
  // O Pi dos servidores SSH chega à ponte pelos túneis (piServidores, criado logo abaixo).
  let piServidores: PiNosServidores | null = null
  const ponte = new PonteAnthropic({
    porta: PORTA_PONTE,
    token: () => tokenPonte,
    provedores,
    log,
    tuneis: () => ({
      portas: piServidores?.portasAtivas() ?? [],
      tokens: (provedorId) => (piServidores?.servidoresComTunel() ?? []).map((hostId) => tokenDoServidor(tokenPonte, hostId, provedorId)),
      mcp: {
        servidorDoToken: (token) => (piServidores?.servidoresComTunel() ?? []).find((hostId) => tokenMcpDoServidor(tokenPonte, hostId) === token) ?? null,
        atender: (req, res, hostId) => {
          const chamador = { hostId, nome: hosts.obter(hostId)?.nome ?? hostId }
          return atenderMcp(req, res, {
            versao: VERSAO,
            instrucoes: instrucoesParaServidor(chamador),
            ferramentas: () => criarFerramentas(depsFerramentas, chamador),
            log,
            aoChamar: (nome) => mcp.contar(nome)
          })
        }
      }
    })
  })

  instancia = { mcp, ponte, hosts, trabalhos, timers: [] }

  // ---------- os provedores na lista de modelos do Orca (pelo agente Pi) ----------

  let estadoPi: EstadoPi = { arquivo: `${pastaDoPi()}${process.platform === 'win32' ? '\\' : '/'}models.json`, existe: false, provedores: 0, modelos: 0, mudou: false, em: 0 }
  let piInstalado: boolean | null = null
  /** O botão "Instalar o Pi": a instalação que roda ou a última que terminou. */
  let instalacaoPi: InstalacaoPiPublica | undefined
  let cancelarPi: AbortController | null = null
  /** Entradas "argus-orca-*" deste plugin: o token é o nosso, ou apontam para a ponte que este plugin ouve. */
  const minhaEntrada = (chave: string, entrada: unknown): boolean => {
    if (!ehObjeto(entrada)) return false
    if (entrada.apiKey === tokenDerivado(tokenPonte, chave.slice(PREFIXO_PI.length))) return true
    return ponte.estado.ouvindo && typeof entrada.baseUrl === 'string' && entrada.baseUrl.startsWith(`${ponte.endereco}/`)
  }
  let sincronizandoPi = false
  let repetirPi = false
  const sincronizarOrca = async (): Promise<EstadoPi> => {
    if (sincronizandoPi) {
      repetirPi = true
      return estadoPi
    }
    sincronizandoPi = true
    try {
      do {
        repetirPi = false
        const desejados = provedoresParaPi(provedores.listar(), { ponte: ponte.endereco, token: (id) => tokenDerivado(tokenPonte, id) })
        estadoPi = await sincronizarPi(desejados, { minha: minhaEntrada, criarPasta: piInstalado === true })
        if (estadoPi.erro) log(`Pi: ${estadoPi.erro}`)
        else if (estadoPi.mudou) log(`Pi: ${estadoPi.provedores} provedor(es), ${estadoPi.modelos} modelo(s) na lista do Orca`)
      } while (repetirPi)
    } finally {
      sincronizandoPi = false
    }
    postarGeral()
    return estadoPi
  }
  const agendarPi = limitador(1200, () => void sincronizarOrca())
  const postarProvedores = limitador(400, () => painel.post('provedores.mudou', { provedores: provedores.listar().map(provedorPublico) }))
  provedores.aoMudar = () => {
    agendarPi()
    servidoresPi.provedoresMudaram()
    postarProvedores()
  }
  const estadoPiPublico = (): EstadoPiPublico => ({
    ...estadoPi,
    instalado: piInstalado,
    ...(instalacaoPi ? { instalacao: { ...instalacaoPi, linhas: [...instalacaoPi.linhas] } } : {})
  })

  // ---------- o Pi nos servidores SSH (um workspace SSH roda os agentes no servidor) ----------

  /** O servidor Orca (orcad) que o Orca pôs num host SSH: é por ele que o Orca acha os agentes de lá. */
  let ambientesCache: { em: number; lista: AmbienteOrca[] } | null = null
  const ambienteDoHost = async (h: HostInfo): Promise<string | null> => {
    if (!h.orcaId) return null
    if (!ambientesCache || Date.now() - ambientesCache.em > 60_000) ambientesCache = { em: Date.now(), lista: await listarAmbientesOrca(configGeral.cliOrca) }
    return ambientesCache.lista.find((a) => a.sshTargetId === h.orcaId)?.id ?? null
  }
  piServidores = new PiNosServidores({
    hosts,
    armazenamento,
    log,
    desejados: (hostId, endereco) => provedoresParaPi(provedores.listar(), { ponte: endereco, token: (id) => tokenDoServidor(tokenPonte, hostId, id) }),
    minha: (hostId) => (chave, entrada) => ehObjeto(entrada) && entrada.apiKey === tokenDoServidor(tokenPonte, hostId, chave.slice(PREFIXO_PI.length)),
    agentesDoOrca: async (h) => {
      const ambiente = await ambienteDoHost(h)
      if (!ambiente) return null
      return (await agentesInstalados(configGeral.cliOrca, ambiente)).map((a) => a.id)
    },
    portaPonte: () => ponte.estado.porta,
    tokenMcp: (hostId) => tokenMcpDoServidor(tokenPonte, hostId),
    aoInstalar: (h, versao, orcaVe) => avisar(t('pr.notificacaoTitulo', { versao, host: h.nome }), orcaVe ? t('pr.notificacaoPronto') : t('pr.notificacaoAbrir'))
  })
  const servidoresPi = piServidores
  if (instancia) instancia.piServidores = servidoresPi
  const postarPiServidores = limitador(400, () => painel.post('piRemoto.mudou', { hosts: servidoresPi.listar() }))
  servidoresPi.on('mudou', postarPiServidores)
  hosts.on('mudou', postarPiServidores)

  // ---------- eventos para os painéis ----------

  const estadoGeral = (): EstadoGeral => {
    const avisos: string[] = []
    if (!mcp.estado.ouvindo) avisos.push(t('geral.avisoMcp', { erro: erroDoServidor(mcp.estado) ?? '' }))
    if (claudeCode && !ponte.estado.ouvindo) avisos.push(t('geral.avisoPonte', { erro: erroDoServidor(ponte.estado) ?? '' }))
    if (estadoPi.erro) avisos.push(t('geral.avisoPi', { erro: estadoPi.erro }))
    return {
      versao: VERSAO,
      config: configGeral,
      mcp: { ...mcp.estado, erro: erroDoServidor(mcp.estado), url: mcp.url },
      ponte: { ...ponte.estado, erro: erroDoServidor(ponte.estado) },
      provedores: provedores.listar().filter((p) => p.ativo).length,
      hosts: hosts.listar().length,
      missoesRodando: orquestrador.listar().filter((m) => !['concluida', 'falhou', 'cancelada'].includes(m.estado)).length,
      claudeCode,
      pi: estadoPiPublico(),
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
    // Qual conta este terminal usa: se ele bater o limite depois, é essa que fica marcada.
    const agenteConta = agenteDeConta(evento.agent)
    if (agenteConta && evento.terminalId) contas.registrarLancamento(agenteConta, evento.terminalId)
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

  // Um agente parou (fora das missões, que olham o próprio terminal): a mensagem de limite da conta
  // no fim do terminal troca a conta e, com "retomar" ligado, abre a mesma sessão na conta nova.
  const olhando = new Map<string, ReturnType<typeof setTimeout>>()
  const retomarNaContaNova = async (dados: { workspaceId: string; agente: AgenteConta; sessionId: string; terminalId: string; para: string }): Promise<void> => {
    const nome = dados.agente === 'claude' ? 'Claude Code' : 'Codex'
    try {
      await orca.host.call('terminal.close', { terminalId: dados.terminalId })
    } catch {
      // Terminal de outro workspace (o Orca só deixa fechar os do workspace em foco): a pessoa retoma.
      avisar(t('contas.retomarTitulo', { agente: nome }), t('contas.retomarManual', { agente: nome, para: dados.para }))
      return
    }
    try {
      const r = await orca.host.call('agent.resume', { workspaceId: dados.workspaceId, agent: dados.agente, sessionId: dados.sessionId })
      if (!r.started) throw new Error(t('contas.sessaoAberta'))
      // O agente abre a sessão antes de aceitar texto: espera ele parar de carregar.
      const fim = Date.now() + 90_000
      await new Promise((res) => setTimeout(res, 5000))
      while (Date.now() < fim) {
        const estado = await estadoDoAgente(ponteOrca, dados.workspaceId, r.terminalId)
        if (estado && estado !== 'working') break
        await new Promise((res) => setTimeout(res, 3000))
      }
      await enviarAoAgente(ponteOrca, r.terminalId, CONTINUAR_SESSAO)
      log(`contas: ${nome} retomado na conta ${dados.para}`)
      avisar(t('contas.retomadoTitulo', { agente: nome }), t('contas.retomadoTexto', { para: dados.para }))
    } catch (erro) {
      avisar(t('contas.retomarTitulo', { agente: nome }), `${t('contas.retomarManual', { agente: nome, para: dados.para })} (${textoDoErro(erro)})`)
    }
  }
  const olharTerminal = async (p: { workspaceId: string | null; terminalId?: string; sessionId?: string }): Promise<void> => {
    if (!p.terminalId || orquestrador.temTerminal(p.terminalId)) return
    const lista = await orca.host.call('agents.list', p.workspaceId ? { workspaceId: p.workspaceId } : undefined).catch(() => null)
    const agente = lista?.agents.find((a) => a.terminalId === p.terminalId)
    if (!agente || !agenteDeConta(agente.agent)) return
    const saida = await lerTerminal(ponteOrca, p.terminalId, 120).catch(() => '')
    const r = await limiteDoTerminal(agente.agent ?? '', p.terminalId, saida)
    if (!r?.trocou || !contas.config.retomar) return
    const sessao = agente.sessionId ?? p.sessionId
    const workspaceId = p.workspaceId
    if (!sessao || !workspaceId) return
    await retomarNaContaNova({ workspaceId, agente: agenteDeConta(agente.agent) as AgenteConta, sessionId: sessao, terminalId: p.terminalId, para: r.para ?? '' })
  }
  orca.events.on('agent.status.changed', (p) => {
    orquestrador.aoStatusAgente({ terminalId: p.terminalId, state: p.state })
    const terminalId = p.terminalId
    if (!terminalId || p.state === 'working') return
    // Vários avisos seguidos do mesmo terminal: olha uma vez só, depois que ele assenta.
    clearTimeout(olhando.get(terminalId))
    olhando.set(
      terminalId,
      setTimeout(() => {
        olhando.delete(terminalId)
        void olharTerminal({ workspaceId: p.workspaceId, terminalId, sessionId: p.sessionId }).catch((erro) => log(`contas: ${textoDoErro(erro)}`))
      }, 2500)
    )
  })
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

  const publicoDe = (id: string): ProvedorPublico => provedorPublico(provedores.listar().find((x) => x.id === id)!)

  painel.handle('provedores.listar', () => ({
    presets: PRESETS.map((p) => {
      const marca = p.id.startsWith('custom-') ? null : marcaDoProvedor({ presetId: p.id, nome: p.nome, baseUrl: p.baseUrl })
      return {
        id: p.id,
        nome: p.nome,
        protocolo: p.protocolo,
        baseUrl: p.baseUrl,
        precisaChave: p.precisaChave,
        site: p.site,
        local: p.local,
        anthropic: !!p.anthropicBaseUrl || p.protocolo === 'anthropic',
        icone: marca ? caminhoDoIcone(`marca:${marca}`) : ''
      }
    }),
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
      if (r.modelos?.length) await provedores.atualizar(p.id, { modelos: [...new Set([...p.modelos, ...r.modelos])], detalhes: r.detalhes })
      if (!p.modeloPadrao && r.ok && r.modeloUsado) await provedores.atualizar(p.id, { modeloPadrao: r.modeloUsado })
      await provedores.atualizar(p.id, { teste: { ok: r.ok, em: Date.now(), detalhe: r.detalhe, latenciaMs: r.latenciaMs } })
      teste = { ok: r.ok, detalhe: r.detalhe, latenciaMs: r.latenciaMs }
    } catch (erro) {
      teste = { ok: false, detalhe: textoDoErro(erro) }
    }
    postarGeral()
    return { provedor: publicoDe(p.id), teste }
  })

  painel.handle('provedores.atualizar', async ({ id, ...mudancas }) => {
    await provedores.atualizar(id, mudancas)
    postarGeral()
    return publicoDe(id)
  })

  painel.handle('provedores.ativos', async ({ id, ativos }) => {
    exigir(Array.isArray(ativos), 'ativos')
    await provedores.definirAtivos(id, ativos)
    return publicoDe(id)
  })
  painel.handle('provedores.adicionarModelo', async ({ id, modelo }) => {
    await provedores.adicionarModelo(id, modelo)
    return publicoDe(id)
  })
  painel.handle('provedores.removerModelo', async ({ id, modelo }) => {
    await provedores.removerModelo(id, modelo)
    return publicoDe(id)
  })
  painel.handle('provedores.icone', async ({ id }) => {
    await provedores.trocarIcone(id)
    return publicoDe(id)
  })
  painel.handle('pi.sincronizar', async () => {
    if (piInstalado === null) {
      agentesCache = null
      piInstalado = await agentes()
        .then((l) => l.some((a) => a.id === 'pi'))
        .catch(() => null)
    }
    await sincronizarOrca()
    return estadoPiPublico()
  })

  // "Instalar o Pi": o instalador oficial do pi.dev, sem perguntas, com o progresso no painel.
  const LINHAS_DA_INSTALACAO = 14
  painel.handle('pi.instalar', async () => {
    if (instalacaoPi?.rodando) return estadoPiPublico()
    const controle = new AbortController()
    cancelarPi = controle
    instancia!.pararInstalacao = () => controle.abort()
    const atual: InstalacaoPiPublica = { rodando: true, etapa: 'baixar', linhas: [], inicio: Date.now() }
    instalacaoPi = atual
    log('Pi: instalando pelo instalador oficial (pi.dev)')
    postarGeral()
    void (async () => {
      const r: ResultadoInstalarPi = await instalarPi({
        sinal: controle.signal,
        aoProgresso: (p) => {
          atual.etapa = p.etapa
          if (p.linha) {
            atual.linhas.push(cortar(p.linha, 300))
            if (atual.linhas.length > LINHAS_DA_INSTALACAO) atual.linhas.splice(0, atual.linhas.length - LINHAS_DA_INSTALACAO)
          }
          postarGeral()
        }
      }).catch((erro): ResultadoInstalarPi => ({ ok: false, falha: 'saida', erro: textoDoErro(erro), ultimas: [] }))
      if (r.ok) {
        atual.etapa = 'orca'
        postarGeral()
        // O Pi responde: a lista de modelos do Orca já pode ser escrita, e o Orca é consultado de novo.
        piInstalado = true
        await sincronizarOrca().catch((erro) => log(`Pi: ${textoDoErro(erro)}`))
        agentesCache = null
        const orcaVe = await agentes()
          .then((lista) => lista.some((a) => a.id === 'pi'))
          .catch(() => false)
        Object.assign(atual, { rodando: false, ok: true, versao: r.versao, comando: r.comando, orcaVe, fim: Date.now() })
        log(`Pi ${r.versao ?? ''} instalado (${r.comando ?? '?'}); o Orca ${orcaVe ? 'já o lista' : 'ainda não o lista'}`)
        avisar(t('pi.notificacaoTitulo', { versao: r.versao ?? '' }), orcaVe ? t('pi.notificacaoPronto') : t('pi.notificacaoAbrir'))
      } else {
        Object.assign(atual, { rodando: false, ok: false, falha: r.falha ?? 'saida', ...(r.erro ? { detalhe: cortar(r.erro, 600) } : {}), fim: Date.now() })
        if (r.ultimas.length) atual.linhas = r.ultimas.slice(-LINHAS_DA_INSTALACAO).map((l) => cortar(l, 300))
        log(`Pi: a instalação parou (${r.falha ?? '?'}): ${r.erro ?? ''}`)
      }
      if (cancelarPi === controle) cancelarPi = null
      postarGeral()
    })()
    return estadoPiPublico()
  })
  painel.handle('pi.cancelarInstalacao', async () => {
    cancelarPi?.abort()
    return estadoPiPublico()
  })

  // O Pi nos servidores SSH: o trabalho roda em segundo plano e o painel acompanha por piRemoto.mudou.
  painel.handle('piRemoto.listar', ({ verificar }) => {
    if (verificar) void servidoresPi.verificarConectados()
    return servidoresPi.listar()
  })
  painel.handle('piRemoto.verificar', ({ hostId }) => {
    const atual = servidoresPi.obter(hostId)
    void servidoresPi.verificar(hostId, true).catch((erro) => log(`Pi ${atual.nome}: ${textoDoErro(erro)}`))
    return servidoresPi.obter(hostId)
  })
  painel.handle('piRemoto.instalar', ({ hostId }) => {
    servidoresPi.instalar(hostId)
    return servidoresPi.obter(hostId)
  })
  painel.handle('piRemoto.cancelar', ({ hostId }) => {
    servidoresPi.cancelar(hostId)
    return servidoresPi.obter(hostId)
  })
  painel.handle('piRemoto.levar', async ({ hostId, levar }) => {
    exigir(typeof levar === 'boolean', 'levar')
    await servidoresPi.definirLevar(hostId, levar)
    return servidoresPi.obter(hostId)
  })
  painel.handle('piRemoto.ferramentas', async ({ hostId, ligadas }) => {
    exigir(typeof ligadas === 'boolean', 'ligadas')
    await servidoresPi.definirFerramentas(hostId, ligadas)
    return servidoresPi.obter(hostId)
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
    const { modelos, detalhes } = await listarModelosComDetalhes(provedores.pronto(id), ctx.signal)
    if (!modelos.length) throw new Error(t('provedor.semListaModelos'))
    const p = provedores.obter(id)!
    await provedores.atualizar(id, { modelos, detalhes, ...(p.modeloPadrao ? {} : { modeloPadrao: modelos[0] }) })
    return { modelos }
  })

  painel.handle('provedores.testar', async ({ id, modelo }, ctx) => {
    const r = await testarProvedor(provedores.pronto(id), modelo, ctx.signal)
    if (r.modelos?.length) {
      const p = provedores.obter(id)!
      await provedores.atualizar(id, { modelos: [...new Set([...p.modelos, ...r.modelos])], detalhes: r.detalhes })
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
    // Só os modelos ativos de cada provedor (o Select do Orca aceita até 500 opções).
    const rotas = provedores
      .listar()
      .filter((p) => p.ativo)
      .flatMap((p) => modelosAtivos(p).slice(0, 120).map((m) => ({ valor: `${p.id}/${m}`, rotulo: `${p.nome} · ${m}` })))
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
  painel.handle('hosts.conectar', async ({ id, senha }) => {
    try {
      const h = hostPublico(await hosts.conectar(id, senha ? { senha } : undefined))
      if (h.origem === 'orca') void servidoresPi.verificar(id, false).catch(() => undefined)
      return h
    } catch (erro) {
      // O texto do ssh2 ("All configured authentication methods failed") não diz o que fazer.
      if (ehErroDeAutenticacao(erro)) throw new Error(senha ? t('hosts.senhaRecusada') : t('hosts.semAcessoChave'))
      throw erro
    }
  })

  painel.handle('contas.estado', async ({ atualizar }) => contas.estado(atualizar === true))
  painel.handle('contas.config', async (mudancas) => {
    await contas.configurar(mudancas)
    return contas.estado()
  })
  painel.handle('contas.usar', async ({ agente, conta }) => {
    exigir(agente === 'claude' || agente === 'codex', 'agente')
    await contas.usar(agente, conta)
    return contas.estado(true)
  })
  painel.handle('contas.liberar', async ({ agente, conta }) => {
    exigir(agente === 'claude' || agente === 'codex', 'agente')
    await contas.liberar(agente, conta)
    return contas.estado()
  })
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
    if (r.ok) void servidoresPi.verificar(id, true).catch(() => undefined)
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
    await servidoresPi.carregar().catch((erro) => log(`Pi (servidores): ${textoDoErro(erro)}`))
    postarHosts()
  } finally {
    marcarPronto()
  }
  void atualizarWorkspaces()
  // A lista de modelos do Orca: já escreve o que tem e, quando souber se o Pi está instalado, de novo.
  void sincronizarOrca().catch((erro) => log(`Pi: ${textoDoErro(erro)}`))
  void agentes()
    .then((lista) => {
      piInstalado = lista.some((a) => a.id === 'pi')
      return sincronizarOrca()
    })
    .catch(() => undefined)
  const verificarContas = (): void => {
    if (contas.config.ligado) void contas.verificar().catch((erro) => log(`contas: ${textoDoErro(erro)}`))
  }
  instancia.timers.push(
    setInterval(() => hosts.limparOciosas(), 60_000),
    setInterval(() => void atualizarWorkspaces(), 60_000),
    // O Orca pode conectar/desconectar os hosts dele: relê a cada 2 min.
    setInterval(() => void hosts.atualizar().catch(() => undefined), 120_000),
    // O uso das contas (o Orca mede): a cada 3 min, e logo depois de abrir.
    setInterval(verificarContas, 3 * 60_000),
    setTimeout(verificarContas, 20_000)
  )
  void atualizarBarra()
  log(`ARGUS ${VERSAO} ativo (MCP ${mcp.estado.ouvindo ? mcp.url : mcp.estado.erro}; ponte ${ponte.estado.ouvindo ? 'ok' : ponte.estado.erro})`)
}

export async function deactivate(): Promise<void> {
  const i = instancia
  instancia = null
  if (!i) return
  for (const timer of i.timers) clearInterval(timer)
  i.pararInstalacao?.()
  i.trabalhos.cancelarTodos()
  await i.piServidores?.parar().catch(() => undefined)
  i.hosts.fecharTudo()
  await Promise.all([i.mcp.parar(), i.ponte.parar()])
}
