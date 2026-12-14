// Troca de conta automática do Claude Code e do Codex. O Orca guarda várias contas de cada um
// (Configurações → Contas de provedores de IA) e o CLI `orca account` lista e escolhe a que os
// próximos lançamentos usam. Quando a conta em uso bate o limite — pelo uso que o Orca mede (100%
// da janela de 5 h, da semana ou do mês) ou pela mensagem de limite no terminal de um agente —,
// o plugin marca essa conta até o horário em que ela volta e passa para outra que esteja livre.
import { t } from '../i18n'
import { textoDoErro } from './util'

export type AgenteConta = 'claude' | 'codex'
export const AGENTES_CONTA: readonly AgenteConta[] = ['claude', 'codex']

export type Janela = { usado: number; reiniciaEm?: number }
export type UsoConta = { status: string; contaLida?: string; sessao?: Janela; semanal?: Janela; mensal?: Janela; plano?: string; erro?: string; atualizadoEm?: number }
export type ContaLida = { id: string; email: string; rotulo: string; identidade?: string }
export type AgenteLido = { agente: AgenteConta; contas: ContaLida[]; ativa: string | null; identidadeDoSistema?: string; uso?: UsoConta }

const ehObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const texto = (v: unknown): string => (typeof v === 'string' ? v : '')
const numero = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function janela(v: unknown): Janela | undefined {
  if (!ehObj(v)) return undefined
  const usado = numero(v.usedPercent)
  if (usado === undefined) return undefined
  return { usado, reiniciaEm: numero(v.resetsAt) }
}

/** Lê o `result` de `orca account list --json`: as contas de cada agente e o uso da conta ativa. */
export function lerContas(r: unknown): AgenteLido[] {
  const raiz = ehObj(r) ? r : {}
  const limites = ehObj(raiz.rateLimits) ? raiz.rateLimits : {}
  const saida: AgenteLido[] = []
  for (const agente of AGENTES_CONTA) {
    const bloco = ehObj(raiz[agente]) ? (raiz[agente] as Record<string, unknown>) : null
    if (!bloco) continue
    const contas: ContaLida[] = (Array.isArray(bloco.accounts) ? bloco.accounts : []).filter(ehObj).map((c) => {
      const email = texto(c.email)
      const extra = texto(c.workspaceLabel) || texto(c.organizationName)
      return {
        id: texto(c.id),
        email,
        rotulo: extra && extra !== `${email}'s Organization` ? `${email} · ${extra}` : email || texto(c.id),
        // O login do sistema é uma destas quando a identidade bate (mesma conta, outra pasta).
        identidade: agente === 'codex' ? texto(c.providerAccountId) || texto(c.workspaceAccountId) || undefined : texto(c.organizationUuid) || undefined
      }
    }).filter((c) => c.id)
    const sistema = ehObj(bloco.systemDefault) ? bloco.systemDefault : {}
    const identidadeDoSistema = agente === 'codex' ? texto(sistema.providerAccountId) || undefined : texto(bloco.systemDefaultOrganizationUuid) || undefined
    const limite = ehObj(limites[agente]) ? (limites[agente] as Record<string, unknown>) : null
    let uso: UsoConta | undefined
    if (limite) {
      const meta = ehObj(limite.usageMetadata) ? limite.usageMetadata : {}
      const lida = ehObj(meta.readingAccount) ? meta.readingAccount : ehObj(meta.attemptedAccount) ? meta.attemptedAccount : {}
      uso = {
        status: texto(limite.status) || 'unavailable',
        contaLida: texto(lida.accountId) || undefined,
        sessao: janela(limite.session),
        semanal: janela(limite.weekly),
        mensal: janela(limite.monthly),
        plano: texto(limite.planType) || undefined,
        erro: texto(limite.error) || undefined,
        atualizadoEm: numero(limite.updatedAt)
      }
    }
    saida.push({ agente, contas, ativa: texto(bloco.activeAccountId) || null, identidadeDoSistema, uso })
  }
  return saida
}

/** A conta que está de fato em uso: a escolhida ou, no login do sistema, a conta igual a ele. */
export function contaEmUso(a: AgenteLido): string | null {
  if (a.ativa) return a.ativa
  if (!a.identidadeDoSistema) return null
  return a.contas.find((c) => c.identidade === a.identidadeDoSistema)?.id ?? null
}

/** Uma leitura de uso que confirma o limite da conta em uso (100% de alguma janela). */
export function limitePeloUso(a: AgenteLido, agora: number): { ate: number; janela: 'sessao' | 'semanal' | 'mensal' } | null {
  const uso = a.uso
  const conta = contaEmUso(a)
  if (!uso || uso.status !== 'ok' || !conta) return null
  // Leitura de outra conta (a troca acabou de acontecer) ou velha demais: não conta.
  if (uso.contaLida && uso.contaLida !== conta) return null
  if (uso.atualizadoEm && agora - uso.atualizadoEm > 3 * 60 * 60_000) return null
  const cheias = (['sessao', 'semanal', 'mensal'] as const).filter((j) => (uso[j]?.usado ?? 0) >= 100)
  if (!cheias.length) return null
  const ate = Math.max(...cheias.map((j) => uso[j]?.reiniciaEm ?? agora + 60 * 60_000))
  return { ate: Math.max(ate, agora + 60_000), janela: cheias[cheias.length - 1] }
}

// Mensagens de limite do Claude Code e do Codex (nunca "context limit", que é outra coisa).
const MENSAGEM_DE_LIMITE =
  /(you'?ve hit your (?:usage |weekly |session )?limit|usage limit (?:reached|exceeded|hit)|claude ai usage limit reached|(?:5-hour|five-hour|weekly|session|daily|opus weekly|sonnet weekly|fable weekly) limit reached|reached your (?:usage|weekly|session|daily) limit|limit reached\s*[·∙•|-]\s*resets|out of (?:usage|credits) (?:for|until))/i

const DIAS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6, 'sáb': 6 }

function horaDoTexto(s: string): { h: number; min: number } | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i.exec(s)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2] ?? 0)
  const ampm = (m[3] ?? '').toLowerCase().replace(/\./g, '')
  if (ampm === 'pm' && h < 12) h += 12
  if (ampm === 'am' && h === 12) h = 0
  if (h > 23 || min > 59 || (!m[2] && !ampm)) return null
  return { h, min }
}

/** Quando a conta volta, pelo que a mensagem diz ("resets 3pm", "try again in 2 hours", "|1734567890"). */
export function retornoDaMensagem(linha: string, agora: number): number | undefined {
  const epoca = /limit reached\|(\d{10,13})/i.exec(linha)
  if (epoca) {
    const n = Number(epoca[1])
    return n < 1e12 ? n * 1000 : n
  }
  const em = /(?:try again|available again|resets?)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)(?![a-z])\s*(?:and\s*)?,?\s*)+)/i.exec(linha)
  if (em) {
    let ms = 0
    for (const p of em[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)(?![a-z])/gi)) {
      const n = Number(p[1])
      const u = p[2].toLowerCase()
      ms += u.startsWith('d') ? n * 86_400_000 : u.startsWith('h') ? n * 3_600_000 : n * 60_000
    }
    if (ms > 0) return agora + ms
  }
  const as = /(?:resets?|try again|available again)(?:\s+at)?\s+(?:(sun|mon|tue|wed|thu|fri|sat|dom|seg|ter|qua|qui|sex|s[áa]b)[a-z.]*\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)/i.exec(linha)
  if (as) {
    const hora = horaDoTexto(as[2])
    if (hora) {
      const d = new Date(agora)
      d.setHours(hora.h, hora.min, 0, 0)
      const dia = as[1] ? DIAS[as[1].toLowerCase().slice(0, 3)] ?? DIAS[as[1].toLowerCase()] : undefined
      if (dia !== undefined) {
        const falta = (dia - d.getDay() + 7) % 7
        d.setDate(d.getDate() + falta)
      }
      if (d.getTime() <= agora) d.setDate(d.getDate() + (dia !== undefined ? 7 : 1))
      return d.getTime()
    }
  }
  return undefined
}

/** A mensagem de limite nas últimas linhas de um terminal de agente (só as últimas contam). */
export function limiteNoTerminal(saida: string, agora: number, ultimas = 30): { linha: string; ate?: number; semanal: boolean } | null {
  const linhas = saida.split(/\r?\n/).filter((l) => l.trim())
  for (const linha of linhas.slice(-ultimas).reverse()) {
    if (!MENSAGEM_DE_LIMITE.test(linha)) continue
    return { linha: linha.trim().slice(0, 300), ate: retornoDaMensagem(linha, agora), semanal: /weekly|semanal/i.test(linha) }
  }
  return null
}

export type ConfigContas = { ligado: boolean; retomar: boolean }
export type ResultadoTroca = { trocou: boolean; para?: string; motivo?: string }
type Marca = { ate: number; motivo: string; em: number }
export type EventoContas = { em: number; texto: string }

export type ContaPublica = { id: string; rotulo: string; email: string; emUso: boolean; limitadaAte?: number; motivo?: string }
export type AgenteContasPublico = { agente: AgenteConta; contas: ContaPublica[]; sistema: boolean; uso?: UsoConta }
export type EstadoContas = ConfigContas & { agentes: AgenteContasPublico[]; historico: EventoContas[]; verificadoEm?: number; erro?: string; verificando: boolean }

export type DepsContas = {
  listar: () => Promise<unknown>
  selecionar: (agente: AgenteConta, conta: string) => Promise<unknown>
  armazenamento: { get(chave: string): Promise<unknown>; set(chave: string, valor: unknown): Promise<void> }
  log: (m: string) => void
  avisar: (titulo: string, corpo: string) => void
  aoMudar?: () => void
  agora?: () => number
}

const CHAVE = 'contas'
const NOMES: Record<AgenteConta, string> = { claude: 'Claude Code', codex: 'Codex' }

export function nomeDoAgente(a: AgenteConta): string {
  return NOMES[a]
}

export function agenteDeConta(id: string | null | undefined): AgenteConta | null {
  const a = (id ?? '').toLowerCase()
  if (/^claude/.test(a)) return 'claude'
  if (/^codex/.test(a)) return 'codex'
  return null
}

export class TrocaDeContas {
  config: ConfigContas = { ligado: true, retomar: true }
  private marcas: Record<string, Marca> = {}
  private historico: EventoContas[] = []
  private lidos: AgenteLido[] = []
  private verificadoEm?: number
  private erro?: string
  private emAndamento: Promise<AgenteLido[]> | null = null
  private ultimaTroca: Partial<Record<AgenteConta, number>> = {}

  constructor(private readonly deps: DepsContas) {}

  private agora(): number {
    return this.deps.agora?.() ?? Date.now()
  }

  async carregar(): Promise<void> {
    const bruto = await this.deps.armazenamento.get(CHAVE)
    if (!ehObj(bruto)) return
    if (typeof bruto.ligado === 'boolean') this.config.ligado = bruto.ligado
    if (typeof bruto.retomar === 'boolean') this.config.retomar = bruto.retomar
    if (ehObj(bruto.marcas)) for (const [k, v] of Object.entries(bruto.marcas)) if (ehObj(v) && typeof v.ate === 'number') this.marcas[k] = { ate: v.ate, motivo: texto(v.motivo), em: numero(v.em) ?? 0 }
    if (Array.isArray(bruto.historico)) this.historico = bruto.historico.filter(ehObj).map((e) => ({ em: numero(e.em) ?? 0, texto: texto(e.texto) })).slice(-40)
  }

  private async salvar(): Promise<void> {
    const agora = this.agora()
    for (const [k, m] of Object.entries(this.marcas)) if (m.ate < agora - 86_400_000) delete this.marcas[k]
    await this.deps.armazenamento.set(CHAVE, { ...this.config, marcas: this.marcas, historico: this.historico.slice(-40) }).catch(() => undefined)
    this.deps.aoMudar?.()
  }

  async configurar(mudancas: Partial<ConfigContas>): Promise<void> {
    if (typeof mudancas.ligado === 'boolean') this.config.ligado = mudancas.ligado
    if (typeof mudancas.retomar === 'boolean') this.config.retomar = mudancas.retomar
    await this.salvar()
    if (this.config.ligado) void this.verificar().catch(() => undefined)
  }

  private registrar(textoEvento: string): void {
    this.historico.push({ em: this.agora(), texto: textoEvento })
    this.deps.log(`contas: ${textoEvento}`)
  }

  limitadaAte(agente: AgenteConta, conta: string): number | undefined {
    const m = this.marcas[`${agente}:${conta}`]
    return m && m.ate > this.agora() ? m.ate : undefined
  }

  private marcar(agente: AgenteConta, conta: string, ate: number, motivo: string): boolean {
    const chave = `${agente}:${conta}`
    const antes = this.marcas[chave]
    this.marcas[chave] = { ate, motivo, em: this.agora() }
    return !antes || antes.ate <= this.agora()
  }

  /** Lê as contas do Orca (uma leitura por vez; pedidos juntos esperam a mesma). */
  private async ler(): Promise<AgenteLido[]> {
    if (this.emAndamento) return this.emAndamento
    this.emAndamento = (async () => {
      try {
        this.lidos = lerContas(await this.deps.listar())
        this.erro = undefined
      } catch (erro) {
        this.erro = textoDoErro(erro)
      } finally {
        this.verificadoEm = this.agora()
      }
      return this.lidos
    })()
    try {
      return await this.emAndamento
    } finally {
      this.emAndamento = null
    }
  }

  /** A próxima conta livre do agente: nunca limitada antes primeiro, depois a que voltou há mais tempo. */
  proximaLivre(a: AgenteLido, emUso: string | null): ContaLida | null {
    const livres = a.contas.filter((c) => c.id !== emUso && !this.limitadaAte(a.agente, c.id))
    livres.sort((x, y) => (this.marcas[`${a.agente}:${x.id}`]?.ate ?? 0) - (this.marcas[`${a.agente}:${y.id}`]?.ate ?? 0))
    return livres[0] ?? null
  }

  private hora(ms: number): string {
    const d = new Date(ms)
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return ms - this.agora() > 20 * 60 * 60_000 ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${hh}:${mm}` : `${hh}:${mm}`
  }

  /**
   * A conta em uso do agente bateu o limite: marca até `ate` e, com a troca ligada, passa para a
   * próxima livre. Devolve para qual conta foi (ou por que não foi).
   */
  private async trocar(a: AgenteLido, ate: number, motivo: string): Promise<ResultadoTroca> {
    const emUso = contaEmUso(a)
    if (!emUso) return { trocou: false, motivo: t('contas.semConta') }
    const atual = a.contas.find((c) => c.id === emUso)
    const nova = this.marcar(a.agente, emUso, ate, motivo)
    if (nova) this.registrar(t('contas.evLimite', { agente: NOMES[a.agente], conta: atual?.rotulo ?? emUso, ate: this.hora(ate) }))
    if (!this.config.ligado) {
      await this.salvar()
      return { trocou: false, motivo: t('contas.desligado') }
    }
    const proxima = this.proximaLivre(a, emUso)
    if (!proxima) {
      const voltas = a.contas.map((c) => this.limitadaAte(a.agente, c.id)).filter((x): x is number => !!x)
      const primeira = voltas.length ? Math.min(...voltas) : ate
      if (nova) {
        this.registrar(t('contas.evTodasNoLimite', { agente: NOMES[a.agente], ate: this.hora(primeira) }))
        this.deps.avisar(t('contas.todasTitulo', { agente: NOMES[a.agente] }), t('contas.todasTexto', { ate: this.hora(primeira) }))
      }
      await this.salvar()
      return { trocou: false, motivo: t('contas.todasTexto', { ate: this.hora(primeira) }) }
    }
    try {
      await this.deps.selecionar(a.agente, proxima.id)
    } catch (erro) {
      this.registrar(t('contas.evFalhou', { agente: NOMES[a.agente], erro: textoDoErro(erro) }))
      await this.salvar()
      return { trocou: false, motivo: textoDoErro(erro) }
    }
    this.ultimaTroca[a.agente] = this.agora()
    a.ativa = proxima.id
    this.registrar(t('contas.evTrocou', { agente: NOMES[a.agente], de: atual?.rotulo ?? emUso, para: proxima.rotulo, ate: this.hora(ate) }))
    this.deps.avisar(t('contas.trocouTitulo', { agente: NOMES[a.agente] }), t('contas.trocouTexto', { de: atual?.rotulo ?? emUso, para: proxima.rotulo, ate: this.hora(ate) }))
    await this.salvar()
    return { trocou: true, para: proxima.rotulo }
  }

  /** Verificação periódica: o uso que o Orca mede da conta em uso. */
  async verificar(): Promise<void> {
    const lidos = await this.ler()
    const agora = this.agora()
    for (const a of lidos) {
      const limite = limitePeloUso(a, agora)
      if (!limite) continue
      // Acabou de trocar: a leitura ainda pode ser da conta anterior.
      if (agora - (this.ultimaTroca[a.agente] ?? 0) < 60_000) continue
      const emUso = contaEmUso(a)
      if (emUso && this.limitadaAte(a.agente, emUso) && !this.config.ligado) continue
      await this.trocar(a, limite.ate, t(`contas.janela.${limite.janela}` as 'contas.janela.sessao'))
    }
    this.deps.aoMudar?.()
  }

  private contaDoTerminal = new Map<string, { agente: AgenteConta; conta: string }>()
  private tratados = new Map<string, { linha: string; resultado: ResultadoTroca }>()

  /** O hook de lançamento conta qual conta estava em uso quando cada terminal de agente abriu. */
  registrarLancamento(agente: AgenteConta, terminalId: string): void {
    const a = this.lidos.find((x) => x.agente === agente)
    const recente = !!this.verificadoEm && this.agora() - this.verificadoEm < 15 * 60_000
    const conta = a && recente ? contaEmUso(a) : null
    if (!conta) return
    this.contaDoTerminal.set(terminalId, { agente, conta })
    if (this.contaDoTerminal.size > 300) this.contaDoTerminal.delete(this.contaDoTerminal.keys().next().value as string)
  }

  /** Um agente mostrou a mensagem de limite no terminal (a mesma mensagem do mesmo terminal conta uma vez). */
  async aoLimite(agente: AgenteConta, mensagem: { linha: string; ate?: number; semanal: boolean }, terminalId?: string): Promise<ResultadoTroca> {
    const antes = terminalId ? this.tratados.get(terminalId) : undefined
    if (antes && antes.linha === mensagem.linha) return antes.resultado
    const resultado = await this.tratarLimite(agente, mensagem, terminalId)
    if (terminalId) {
      this.tratados.set(terminalId, { linha: mensagem.linha, resultado })
      if (this.tratados.size > 300) this.tratados.delete(this.tratados.keys().next().value as string)
    }
    return resultado
  }

  private async tratarLimite(agente: AgenteConta, mensagem: { linha: string; ate?: number; semanal: boolean }, terminalId?: string): Promise<ResultadoTroca> {
    const lidos = await this.ler()
    const a = lidos.find((x) => x.agente === agente)
    if (!a || a.contas.length === 0) return { trocou: false, motivo: t('contas.semContas', { agente: NOMES[agente] }) }
    const agora = this.agora()
    const emUso = contaEmUso(a)
    const peloUso = limitePeloUso(a, agora)?.ate
    const ate = mensagem.ate ?? peloUso ?? agora + (mensagem.semanal ? 24 : 1) * 60 * 60_000
    const rotulo = (id: string): string => a.contas.find((c) => c.id === id)?.rotulo ?? id
    // O terminal abriu noutra conta (a pessoa ou o plugin trocou depois): o limite é daquela.
    const daAbertura = terminalId ? this.contaDoTerminal.get(terminalId) : undefined
    if (daAbertura && daAbertura.agente === agente && daAbertura.conta !== emUso && a.contas.some((c) => c.id === daAbertura.conta)) {
      if (this.marcar(agente, daAbertura.conta, ate, mensagem.linha)) this.registrar(t('contas.evLimite', { agente: NOMES[agente], conta: rotulo(daAbertura.conta), ate: this.hora(ate) }))
      await this.salvar()
      if (emUso && !this.limitadaAte(agente, emUso)) return { trocou: true, para: rotulo(emUso) }
      return this.trocar(a, this.limitadaAte(agente, emUso ?? '') ?? ate, mensagem.linha)
    }
    // Sem saber a conta da abertura: se acabou de trocar, o terminal ainda é da conta anterior.
    if (!daAbertura && agora - (this.ultimaTroca[agente] ?? 0) < 90_000 && emUso && !this.limitadaAte(agente, emUso)) return { trocou: true, para: rotulo(emUso) }
    return this.trocar(a, ate, mensagem.linha)
  }

  /** Escolha manual no painel. */
  async usar(agente: AgenteConta, conta: string): Promise<void> {
    await this.deps.selecionar(agente, conta)
    this.ultimaTroca[agente] = this.agora()
    delete this.marcas[`${agente}:${conta}`]
    const a = this.lidos.find((x) => x.agente === agente)
    if (a) a.ativa = conta
    this.registrar(t('contas.evManual', { agente: NOMES[agente], para: a?.contas.find((c) => c.id === conta)?.rotulo ?? conta }))
    await this.salvar()
  }

  /** Esquece a marca de limite de uma conta (a pessoa sabe que ela já voltou). */
  async liberar(agente: AgenteConta, conta: string): Promise<void> {
    delete this.marcas[`${agente}:${conta}`]
    await this.salvar()
  }

  async estado(atualizar = false): Promise<EstadoContas> {
    if (atualizar || !this.verificadoEm) await this.ler()
    const agentes: AgenteContasPublico[] = this.lidos.map((a) => {
      const emUso = contaEmUso(a)
      return {
        agente: a.agente,
        sistema: !a.ativa,
        uso: a.uso && (!a.uso.contaLida || a.uso.contaLida === emUso) ? a.uso : undefined,
        contas: a.contas.map((c) => {
          const ate = this.limitadaAte(a.agente, c.id)
          return { id: c.id, rotulo: c.rotulo, email: c.email, emUso: c.id === emUso, limitadaAte: ate, motivo: ate ? this.marcas[`${a.agente}:${c.id}`]?.motivo : undefined }
        })
      }
    })
    return { ...this.config, agentes, historico: this.historico.slice(-20).reverse(), verificadoEm: this.verificadoEm, erro: this.erro, verificando: !!this.emAndamento }
  }
}
