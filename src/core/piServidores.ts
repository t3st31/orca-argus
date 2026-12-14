// O ARGUS nos servidores SSH do Orca. Um workspace SSH roda os agentes no próprio servidor (o
// orcad), que não roda plugins: o seletor de modelos de lá só mostra o que o Pi DE LÁ conhece, e os
// agentes de lá não recebem as ferramentas do ARGUS. Para cada servidor: abre um túnel da conexão
// SSH do plugin até a ponte deste computador (tunel.ts) e
// - registra as ferramentas do ARGUS (MCP) nos agentes de lá (mcpRemoto.ts): eles enxergam e usam os
//   outros servidores;
// - com o Pi lá (instalado pelo botão, piRemoto.ts), mantém o models.json de lá com os provedores.
// As chaves não saem deste computador: lá fica só um token por servidor, que só vale pelo túnel.
import { EventEmitter } from 'node:events'
import type { Armazenamento, HostInfo, RegistroHosts } from './ssh/hosts'
import { ehErroDeAutenticacao, type ConexaoSsh } from './ssh/conexoes'
import { TunelReverso } from './ssh/tunel'
import { instalarPiRemoto, ligarPiParaOrca, sincronizarPiRemoto, sondarPi, temPi, type CanalRemoto, type SondagemPi } from './piRemoto'
import { registrarMcp, tirarMcp, type RegistroMcp } from './mcpRemoto'
import type { MinhaEntrada, ProvedorPi } from './pi'
import type { InstalacaoPiPublica, PiRemotoPublico } from '../protocol'
import { cortar, ehObjeto, textoDoErro } from './util'
import { t } from '../i18n'

const CHAVE_CONFIG = 'pi.remotos'
/** As portas do túnel no 127.0.0.1 do servidor: a de antes primeiro, depois estas. */
export const PORTAS_TUNEL = Array.from({ length: 20 }, (_, i) => 47616 + i)
const LINHAS = 14
/** Um servidor visto há pouco não é olhado de novo a cada vez que o painel abre. */
const REVERIFICAR_MS = 2 * 60_000

type ConfigServidor = { levar?: boolean; ferramentas?: boolean; porta?: number }

type Interno = {
  verificando: boolean
  verificadoEm?: number
  sondagem?: SondagemPi
  orcaVe?: boolean | null
  semServidorOrca?: boolean
  sincronizado?: PiRemotoPublico['sincronizado']
  erroSincronizar?: string
  link?: string
  instalacao?: InstalacaoPiPublica
  /** As ferramentas do ARGUS registradas nos agentes de lá, e por qual porta do túnel. */
  mcp?: { porta: number; agentes: RegistroMcp[]; em: number }
  /** Registrar de novo na próxima escrita (a pessoa mandou verificar). */
  forcarMcp?: boolean
  erro?: string
}

export type OpcoesPiServidores = {
  hosts: RegistroHosts
  armazenamento: Armazenamento
  log: (mensagem: string) => void
  /** As entradas do models.json para um servidor (o endereço do túnel lá e o token daquele servidor). */
  desejados: (hostId: string, endereco: string) => Record<string, ProvedorPi>
  /** Entradas "argus-orca-*" deste plugin no models.json daquele servidor. */
  minha: (hostId: string) => MinhaEntrada
  /** Os agentes que o Orca acha no servidor; null quando o Orca não tem um servidor dele lá. */
  agentesDoOrca: (host: HostInfo) => Promise<string[] | null>
  /** A porta da ponte local (para onde o túnel leva). */
  portaPonte: () => number
  /** O token das ferramentas do ARGUS (MCP) para os agentes daquele servidor. */
  tokenMcp: (hostId: string) => string
  baixar?: (url: string) => Promise<string>
  /** O Pi acabou de ser instalado num servidor (para a notificação). */
  aoInstalar?: (host: HostInfo, versao: string, orcaVe: boolean | null) => void
}

function canalDe(c: ConexaoSsh): CanalRemoto {
  return {
    exec: (comando, opcoes) => c.exec(comando, opcoes),
    fluxo: (comando, aoLinha, opcoes) => c.fluxo(comando, aoLinha, opcoes)
  }
}

export class PiNosServidores extends EventEmitter {
  private config: Record<string, ConfigServidor> = {}
  private readonly internos = new Map<string, Interno>()
  private readonly tuneis = new Map<string, TunelReverso>()
  private readonly instalando = new Map<string, AbortController>()
  private readonly filas = new Map<string, Promise<void>>()
  private readonly agendados = new Map<string, ReturnType<typeof setTimeout>>()
  private parado = false

  constructor(private readonly o: OpcoesPiServidores) {
    super()
  }

  private mudou(): void {
    this.emit('mudou')
  }

  private interno(hostId: string): Interno {
    let i = this.internos.get(hostId)
    if (!i) {
      i = { verificando: false }
      this.internos.set(hostId, i)
    }
    return i
  }

  private nome(hostId: string): string {
    return this.o.hosts.obter(hostId)?.nome ?? hostId
  }

  levar(hostId: string): boolean {
    return this.config[hostId]?.levar !== false
  }

  /** As ferramentas do ARGUS para os agentes daquele servidor (ligadas por padrão). */
  ferramentas(hostId: string): boolean {
    return this.config[hostId]?.ferramentas !== false
  }

  /** O túnel serve às ferramentas e aos provedores do Pi: fica aberto se um dos dois precisa dele. */
  private precisaTunel(hostId: string): boolean {
    return this.ferramentas(hostId) || (this.levar(hostId) && temPi(this.internos.get(hostId)?.sondagem))
  }

  private async salvar(): Promise<void> {
    await this.o.armazenamento.set(CHAVE_CONFIG, this.config).catch((erro) => this.o.log(`Pi (servidores): ${textoDoErro(erro)}`))
  }

  /** Lê o que foi combinado e, nos servidores que já recebiam os provedores, liga o túnel de novo. */
  async carregar(): Promise<void> {
    const bruto = await this.o.armazenamento.get(CHAVE_CONFIG)
    if (ehObjeto(bruto)) {
      for (const [id, valor] of Object.entries(bruto)) {
        if (!ehObjeto(valor)) continue
        this.config[id] = {
          ...(valor.levar === false ? { levar: false } : {}),
          ...(valor.ferramentas === false ? { ferramentas: false } : {}),
          ...(typeof valor.porta === 'number' ? { porta: valor.porta } : {})
        }
      }
    }
    for (const [id, cfg] of Object.entries(this.config)) {
      if ((cfg.levar === false && cfg.ferramentas === false) || !cfg.porta || !this.o.hosts.obter(id)) continue
      // A conexão (mantida) abre sozinha; o túnel e a lista de lá vêm quando ela abrir.
      void this.ligarTunel(id).catch((erro) => this.o.log(`Pi ${this.nome(id)}: ${textoDoErro(erro)}`))
    }
  }

  /** As portas dos túneis abertos (o Host que a ponte aceita). */
  portasAtivas(): number[] {
    return [...this.tuneis.values()].filter((x) => x.estado.ativo && x.estado.porta).map((x) => x.estado.porta!)
  }

  /** Os servidores com túnel (cada um tem o seu token). */
  servidoresComTunel(): string[] {
    return [...this.tuneis.entries()].filter(([, x]) => x.estado.ativo).map(([id]) => id)
  }

  listar(): PiRemotoPublico[] {
    return this.o.hosts
      .listar()
      .filter((h) => h.origem !== 'local' && (h.origem === 'orca' || h.id in this.config || this.internos.has(h.id)))
      .map((h) => this.publico(h))
  }

  obter(hostId: string): PiRemotoPublico {
    const h = this.o.hosts.obter(hostId)
    if (!h || h.origem === 'local') throw new Error(t('hosts.naoEncontrado', { ref: hostId }))
    return this.publico(h)
  }

  private publico(h: HostInfo): PiRemotoPublico {
    const i = this.internos.get(h.id)
    const s = i?.sondagem
    const tunel = this.tuneis.get(h.id)?.estado
    return {
      hostId: h.id,
      nome: h.nome,
      origem: h.origem,
      acesso: h.estado === 'local' ? 'conectado' : h.estado,
      erroAcesso: h.erro,
      orcaConectado: h.orcaConectado,
      verificando: i?.verificando === true,
      verificadoEm: i?.verificadoEm,
      semShell: h.plataforma === 'windows' ? true : undefined,
      pi: s?.ok ? (temPi(s) ? { versao: s.versao, caminho: s.pi ?? s.gerenciado } : null) : undefined,
      orcaVe: i?.orcaVe,
      semServidorOrca: i?.semServidorOrca ? true : undefined,
      levar: this.levar(h.id),
      ferramentas: this.ferramentas(h.id),
      mcp: i?.mcp ? { agentes: i.mcp.agentes.map((r) => ({ agente: r.agente, ok: r.ok, erro: r.erro })), em: i.mcp.em } : undefined,
      sincronizado: i?.sincronizado,
      erroSincronizar: i?.erroSincronizar,
      tunel: tunel && (tunel.ativo || tunel.erro) ? { ativo: tunel.ativo, porta: tunel.porta, erro: tunel.erro } : undefined,
      link: i?.link,
      instalacao: i?.instalacao ? { ...i.instalacao, linhas: [...i.instalacao.linhas] } : undefined,
      erro: i?.erro
    }
  }

  /**
   * O painel abriu: olha os servidores que o Orca tem conectados (entrando por chave) e os que o
   * plugin já tem abertos. Os outros esperam um clique em Verificar.
   */
  async verificarConectados(): Promise<void> {
    const alvos = this.o.hosts.listar().filter((h) => h.origem === 'orca' && h.plataforma !== 'windows')
    await Promise.all(
      alvos.map(async (h) => {
        const i = this.internos.get(h.id)
        if (i?.verificando || i?.instalacao?.rodando) return
        if (i?.verificadoEm && Date.now() - i.verificadoEm < REVERIFICAR_MS) return
        const conectar = h.orcaConectado === true && h.estado !== 'sem-acesso'
        if (!conectar && h.estado !== 'conectado') return
        await this.verificar(h.id, conectar).catch((erro) => this.o.log(`Pi ${h.nome}: ${textoDoErro(erro)}`))
      })
    )
  }

  /** Entra no servidor (por chave; `conectar`) e olha o Pi. Com o Pi lá, leva os provedores. */
  async verificar(hostId: string, conectar = true): Promise<void> {
    const h = this.o.hosts.obter(hostId)
    if (!h || h.origem === 'local') throw new Error(t('hosts.naoEncontrado', { ref: hostId }))
    const i = this.interno(hostId)
    if (i.verificando) return
    i.verificando = true
    this.mudou()
    try {
      const c = this.o.hosts.conexao(hostId)
      if (c.estado !== 'conectado') {
        if (!conectar) return
        try {
          await this.o.hosts.conectar(hostId)
        } catch (erro) {
          // Sem acesso por chave: o painel mostra o campo da senha (o estado da conexão já diz).
          if (!ehErroDeAutenticacao(erro)) i.erro = textoDoErro(erro)
          return
        }
      }
      if (c.plataforma === 'windows') return
      i.erro = undefined
      const s = await sondarPi(canalDe(c))
      i.sondagem = s
      i.verificadoEm = Date.now()
      if (!s.ok) {
        i.erro = s.erro
        return
      }
      i.forcarMcp = true
      await this.comServidor(hostId)
    } finally {
      i.verificando = false
      this.mudou()
    }
  }

  /** O servidor respondeu: túnel, ferramentas nos agentes de lá e, com o Pi lá, a lista de modelos. */
  private async comServidor(hostId: string): Promise<void> {
    if (this.precisaTunel(hostId)) {
      await this.ligarTunel(hostId).catch((erro) => this.o.log(`${this.nome(hostId)}: túnel: ${textoDoErro(erro)}`))
    }
    await this.sincronizar(hostId)
    if (temPi(this.internos.get(hostId)?.sondagem)) await this.conferirOrca(hostId)
  }

  private tunel(hostId: string): TunelReverso {
    let tunel = this.tuneis.get(hostId)
    if (tunel) return tunel
    tunel = new TunelReverso(this.o.hosts.conexao(hostId), {
      portas: () => {
        const antes = this.config[hostId]?.porta
        return antes ? [antes, ...PORTAS_TUNEL.filter((p) => p !== antes)] : PORTAS_TUNEL
      },
      destino: this.o.portaPonte,
      log: (m) => this.o.log(`${this.nome(hostId)}: ${m}`)
    })
    tunel.on('mudou', (estado: TunelReverso['estado']) => {
      if (estado.ativo && estado.porta) {
        if (this.config[hostId]?.porta !== estado.porta) {
          this.config[hostId] = { ...this.config[hostId], porta: estado.porta }
          void this.salvar()
        }
        // Túnel novo (ou porta nova): a lista de lá passa a apontar para ele.
        this.agendar(hostId)
      }
      this.mudou()
    })
    this.tuneis.set(hostId, tunel)
    return tunel
  }

  private async ligarTunel(hostId: string): Promise<void> {
    // O túnel vive na sessão do plugin: ela fica aberta (e reconecta sozinha) enquanto os provedores vão para lá.
    const h = this.o.hosts.obter(hostId)
    if (h && !h.manter) await this.o.hosts.definirManter(hostId, true)
    await this.tunel(hostId).ligar()
  }

  /** Os provedores mudaram: os servidores com túnel recebem a lista nova. */
  provedoresMudaram(): void {
    for (const [id, tunel] of this.tuneis) if (tunel.estado.ativo) this.agendar(id)
  }

  private agendar(hostId: string): void {
    if (this.parado || this.agendados.has(hostId)) return
    this.agendados.set(
      hostId,
      setTimeout(() => {
        this.agendados.delete(hostId)
        void this.sincronizar(hostId)
      }, 400)
    )
  }

  /** Uma escrita por vez em cada servidor. */
  private sincronizar(hostId: string): Promise<void> {
    const antes = this.filas.get(hostId) ?? Promise.resolve()
    const agora = antes
      .then(() => this.sincronizarAgora(hostId))
      .catch((erro) => {
        this.interno(hostId).erroSincronizar = textoDoErro(erro)
        this.o.log(`Pi ${this.nome(hostId)}: ${textoDoErro(erro)}`)
        this.mudou()
      })
    this.filas.set(hostId, agora)
    return agora
  }

  private async sincronizarAgora(hostId: string): Promise<void> {
    if (this.parado || !this.o.hosts.obter(hostId)) return
    const c = this.o.hosts.conexao(hostId)
    if (c.estado !== 'conectado') return
    const i = this.interno(hostId)
    if (!i.sondagem?.ok) {
      i.sondagem = await sondarPi(canalDe(c))
      i.verificadoEm = Date.now()
    }
    const s = i.sondagem
    if (!s?.ok) return this.mudou()
    const tunel = this.tuneis.get(hostId)?.estado
    const porta = tunel?.ativo ? tunel.porta : undefined

    // As ferramentas do ARGUS nos agentes de lá: de novo quando a porta muda ou a pessoa verifica.
    if (this.ferramentas(hostId)) {
      if (porta && (i.forcarMcp || i.mcp?.porta !== porta)) {
        i.forcarMcp = false
        const agentes = await registrarMcp(canalDe(c), s, `http://127.0.0.1:${porta}/mcp`, this.o.tokenMcp(hostId))
        i.mcp = { porta, agentes, em: Date.now() }
        const ok = agentes.filter((r) => r.ok).map((r) => r.agente)
        const falhas = agentes.filter((r) => !r.ok).map((r) => `${r.agente} (${r.erro ?? '?'})`)
        this.o.log(`${this.nome(hostId)}: ferramentas do ARGUS para ${ok.join(', ') || 'nenhum agente'}${falhas.length ? `; falhou: ${falhas.join(', ')}` : ''}`)
      }
    } else if (i.mcp) {
      await tirarMcp(canalDe(c), s)
      i.mcp = undefined
    }

    // Os provedores no Pi de lá (só com o Pi instalado).
    if (s.pastaPi && temPi(s)) {
      const levar = this.levar(hostId)
      // Sem o túnel aberto não escreve: o endereço não levaria a lugar nenhum (o que já está lá fica).
      if (!levar || porta) {
        const desejados = levar ? this.o.desejados(hostId, `http://127.0.0.1:${porta}`) : {}
        const r = await sincronizarPiRemoto(canalDe(c), s.pastaPi, desejados, this.o.minha(hostId))
        if (r.erro) {
          i.erroSincronizar = r.erro
          this.o.log(`Pi ${this.nome(hostId)}: ${r.erro}`)
        } else {
          i.erroSincronizar = undefined
          i.sincronizado = levar ? { provedores: r.provedores, modelos: r.modelos, em: Date.now(), arquivo: r.arquivo } : undefined
          if (r.mudou) this.o.log(`Pi ${this.nome(hostId)}: ${r.provedores} provedor(es), ${r.modelos} modelo(s) no servidor`)
        }
      }
    }
    this.mudou()
  }

  /** O Orca de lá lista o Pi? Se não, põe um link `pi` numa pasta onde ele já acha outro agente. */
  private async conferirOrca(hostId: string): Promise<void> {
    const h = this.o.hosts.obter(hostId)
    const i = this.interno(hostId)
    if (!h) return
    let agentes: string[] | null
    try {
      agentes = await this.o.agentesDoOrca(h)
    } catch (erro) {
      i.orcaVe = null
      this.o.log(`Pi ${h.nome}: orca agent installed: ${textoDoErro(erro)}`)
      return
    }
    if (agentes === null) {
      i.semServidorOrca = true
      i.orcaVe = null
      return
    }
    i.semServidorOrca = false
    if (agentes.includes('pi')) {
      i.orcaVe = true
      return
    }
    const s = i.sondagem
    if (!s || !temPi(s)) {
      i.orcaVe = false
      return
    }
    const link = await ligarPiParaOrca(canalDe(this.o.hosts.conexao(hostId)), s, agentes)
    if (!link) {
      i.orcaVe = false
      return
    }
    i.link = link
    this.o.log(`Pi ${h.nome}: link ${link} (o Orca de lá procura nessa pasta)`)
    const deNovo = await this.o.agentesDoOrca(h).catch(() => null)
    i.orcaVe = deNovo ? deNovo.includes('pi') : null
  }

  /** "Instalar o Pi neste servidor": o instalador oficial, com o progresso no painel. */
  instalar(hostId: string): void {
    const h = this.o.hosts.obter(hostId)
    if (!h || h.origem === 'local') throw new Error(t('hosts.naoEncontrado', { ref: hostId }))
    const i = this.interno(hostId)
    if (i.instalacao?.rodando) return
    const controle = new AbortController()
    this.instalando.set(hostId, controle)
    const atual: InstalacaoPiPublica = { rodando: true, etapa: 'baixar', linhas: [], inicio: Date.now() }
    i.instalacao = atual
    this.o.log(`Pi ${h.nome}: instalando pelo instalador oficial (pi.dev)`)
    this.mudou()
    void (async () => {
      try {
        const c = this.o.hosts.conexao(hostId)
        await c.obterCliente()
        const caminho = i.sondagem?.caminhoLogin ?? (await sondarPi(canalDe(c))).caminhoLogin
        const r = await instalarPiRemoto(canalDe(c), caminho, {
          sinal: controle.signal,
          baixar: this.o.baixar,
          aoProgresso: (p) => {
            atual.etapa = p.etapa
            if (p.linha) {
              atual.linhas.push(cortar(p.linha, 300))
              if (atual.linhas.length > LINHAS) atual.linhas.splice(0, atual.linhas.length - LINHAS)
            }
            this.mudou()
          }
        })
        if (r.sondagem) {
          i.sondagem = r.sondagem
          i.verificadoEm = Date.now()
        }
        if (r.ok) {
          atual.etapa = 'orca'
          this.mudou()
          await this.comServidor(hostId)
          const s = i.sondagem
          Object.assign(atual, { rodando: false, ok: true, versao: s?.versao, comando: s?.pi ?? s?.gerenciado, orcaVe: i.orcaVe === true, fim: Date.now() })
          this.o.log(`Pi ${s?.versao ?? ''} instalado em ${h.nome}; o Orca de lá ${i.orcaVe ? 'já o lista' : 'ainda não o lista'}`)
          this.o.aoInstalar?.(h, s?.versao ?? '', i.orcaVe ?? null)
        } else {
          Object.assign(atual, {
            rodando: false,
            ok: false,
            falha: r.falha ?? 'saida',
            detalhe: r.erro ? cortar(r.erro, 600) : undefined,
            fim: Date.now()
          })
          if (r.ultimas.length) atual.linhas = r.ultimas.slice(-LINHAS).map((l) => cortar(l, 300))
          this.o.log(`Pi ${h.nome}: a instalação parou (${r.falha ?? '?'}): ${r.erro ?? ''}`)
        }
      } catch (erro) {
        Object.assign(atual, { rodando: false, ok: false, falha: 'saida', detalhe: cortar(textoDoErro(erro), 600), fim: Date.now() })
      } finally {
        if (this.instalando.get(hostId) === controle) this.instalando.delete(hostId)
        this.mudou()
      }
    })()
  }

  cancelar(hostId: string): void {
    this.instalando.get(hostId)?.abort()
  }

  /** Liga ou desliga os provedores neste servidor. Desligado, as entradas do ARGUS saem de lá. */
  async definirLevar(hostId: string, levar: boolean): Promise<void> {
    const antes = this.config[hostId] ?? {}
    const { levar: _l, ...resto } = antes
    this.config[hostId] = levar ? resto : { ...resto, levar: false }
    await this.salvar()
    const i = this.interno(hostId)
    if (!levar) i.sincronizado = undefined
    await this.depoisDeMudar(hostId)
  }

  /** Liga ou desliga as ferramentas do ARGUS para os agentes deste servidor. */
  async definirFerramentas(hostId: string, ligadas: boolean): Promise<void> {
    const { ferramentas: _f, ...resto } = this.config[hostId] ?? {}
    this.config[hostId] = ligadas ? resto : { ...resto, ferramentas: false }
    await this.salvar()
    if (ligadas) this.interno(hostId).forcarMcp = true
    await this.depoisDeMudar(hostId)
  }

  private async depoisDeMudar(hostId: string): Promise<void> {
    const c = this.o.hosts.conexao(hostId)
    if (c.estado === 'conectado' && this.internos.get(hostId)?.sondagem?.ok) {
      if (this.precisaTunel(hostId)) await this.comServidor(hostId)
      else {
        // Primeiro tira o que está lá (precisa da conexão), depois fecha o túnel.
        await this.sincronizar(hostId)
        await this.tuneis.get(hostId)?.desligar()
        this.tuneis.delete(hostId)
      }
    } else if (!this.precisaTunel(hostId)) {
      await this.tuneis.get(hostId)?.desligar()
      this.tuneis.delete(hostId)
    }
    this.mudou()
  }

  /** O plugin vai parar: fecha os túneis e para as instalações (as listas de lá ficam). */
  async parar(): Promise<void> {
    this.parado = true
    for (const timer of this.agendados.values()) clearTimeout(timer)
    this.agendados.clear()
    for (const controle of this.instalando.values()) controle.abort()
    await Promise.all([...this.tuneis.values()].map((x) => x.desligar().catch(() => undefined)))
    this.tuneis.clear()
  }
}
