// Orquestração e subagentes, como no ARGUS: um planejador divide o pedido em frentes, os
// subagentes trabalham em paralelo, um revisor independente (outro modelo, camada igual ou acima)
// confere a entrega e devolve o que falhou, e o Master junta tudo numa resposta só.
//
// Dois modos:
// - "api": os subagentes são modelos dos provedores externos (sem acesso a arquivos).
// - "orca": os subagentes são agentes do Orca (Claude Code, Codex…) lançados em workspaces de
//   verdade; o relatório volta pelo terminal e as reprovações voltam para o mesmo agente.
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { conversar, ErroProvedor, type Mensagem } from './chat'
import { PRESETS, type ProvedorPronto, type RegistroProvedores } from './provedores'
import * as P from './prompts'
import {
  enviarAoAgente,
  estadoDoAgente,
  extrairRelatorio,
  finalDoTerminal,
  instrucaoDeRelatorio,
  lancarAgente,
  lerTerminal,
  type EstadoAgente,
  type PonteOrca
} from './orcaAgentes'
import { cortar, cortarFim, emParalelo, erroCancelado, extrairJson, foiCancelado, novoId, slug, textoDoErro } from './util'
import { t } from '../i18n'

export type ModoMissao = 'api' | 'orca'
export type EstadoFrente = 'fila' | 'rodando' | 'esperando' | 'concluida' | 'falhou' | 'cancelada'
export type EstadoMissao = 'planejando' | 'executando' | 'revisando' | 'sintetizando' | 'concluida' | 'falhou' | 'cancelada'

export type Frente = P.FrentePlanejada & {
  id: string
  indice: number
  estado: EstadoFrente
  saida?: string
  erro?: string
  /** "Provedor · modelo" ou "agente claude". */
  rota?: string
  inicio?: number
  fim?: number
  agente?: string
  terminalId?: string
  workspaceId?: string
  nonce?: string
  blocosVistos?: number
  /** O prompt do lançamento (para relançar na conta nova quando a conta bate o limite). */
  prompt?: string
  relancamentos?: number
}

export type RegistroParecer = { rodada: number; revisor: string; aprovado: boolean; resumo: string; falhas: P.Falha[] }

export type Missao = {
  id: string
  titulo: string
  pedido: string
  contexto?: string
  modo: ModoMissao
  podeEscrever: boolean
  estado: EstadoMissao
  criadaEm: number
  terminadaEm?: number
  frentes: Frente[]
  planejador?: string
  rodada: number
  rodadasMax: number
  pareceres: RegistroParecer[]
  sintese?: string
  erro?: string
  workspaceId?: string
  agente?: string
  isolar?: boolean
  eventos: { em: number; texto: string }[]
  uso: { entrada: number; saida: number }
}

export type ConfigOrquestracao = {
  maxParalelo: number
  maxFrentes: number
  rodadasRevisao: number
  modeloPlanejador: string
  modeloRevisor: string
  modeloSintese: string
  poolSubagentes: string[]
  agentePadrao: string
  limiteAgenteMin: number
}

export type NovaMissao = {
  pedido: string
  modo: ModoMissao
  contexto?: string
  podeEscrever?: boolean
  workspaceId?: string
  agente?: string
  isolar?: boolean
  /** Tarefas escritas à mão (uma por item): pula o planejador. */
  tarefas?: string[]
  revisar?: boolean
}

type Rota = { provedor: ProvedorPronto; modelo: string; rotulo: string }

type InfoWorkspace = { id: string; path: string; hostId: string | null; projectId?: string | null; kind: 'worktree' | 'folder' }

export type Dependencias = {
  provedores: RegistroProvedores
  armazenamento: { get(chave: string): Promise<unknown>; set(chave: string, valor: unknown): Promise<void> }
  log: (mensagem: string) => void
  config: () => ConfigOrquestracao
  ponte?: PonteOrca
  /** Avisa a pessoa (notificação do sistema). */
  avisar?: (titulo: string, corpo: string) => void
  /** `git diff` de um workspace num host SSH (o worker liga às conexões do plugin). */
  diffRemoto?: (hostId: string, caminho: string) => Promise<string>
  /**
   * Olha o fim do terminal de um agente: com a mensagem de limite da conta, troca de conta (contas.ts).
   * `null` quando não há limite; `trocou` diz se o agente pode ser relançado na conta nova.
   */
  limiteDeConta?: (dados: { agente: string; terminalId: string; saida: string }) => Promise<{ trocou: boolean; para?: string; motivo?: string } | null>
}

const CHAVE_MISSOES = 'missoes'
const MAX_MISSOES = 30
const FINAIS: EstadoMissao[] = ['concluida', 'falhou', 'cancelada']

class Semaforo {
  private livres: number
  private fila: (() => void)[] = []
  constructor(limite: number) {
    this.livres = Math.max(1, limite)
  }
  async usar<T>(fazer: () => Promise<T>): Promise<T> {
    if (this.livres > 0) this.livres--
    else await new Promise<void>((resolve) => this.fila.push(resolve))
    try {
      return await fazer()
    } finally {
      const proximo = this.fila.shift()
      if (proximo) proximo()
      else this.livres++
    }
  }
}

function familiaDoAgente(agente: string): string {
  const a = agente.toLowerCase()
  if (/claude/.test(a)) return 'claude'
  if (/codex|copilot/.test(a)) return 'openai'
  if (/gemini|antigravity/.test(a)) return 'google'
  if (/qwen|qoder/.test(a)) return 'qwen'
  if (/grok/.test(a)) return 'xai'
  if (/kimi/.test(a)) return 'kimi'
  if (/dsh|deepseek/.test(a)) return 'deepseek'
  return a
}

export class Orquestrador extends EventEmitter {
  private missoes: Missao[] = []
  private controles = new Map<string, AbortController>()
  private semaforos = new Map<string, Semaforo>()
  private estadosAgente = new Map<string, EstadoAgente>()
  private acordar = new EventEmitter()
  private cursorPool = 0
  private salvando: ReturnType<typeof setTimeout> | null = null
  private parciais = new Map<string, { texto: string; ultimo: number }>()

  constructor(private readonly deps: Dependencias) {
    super()
    this.acordar.setMaxListeners(200)
  }

  async carregar(): Promise<void> {
    const bruto = await this.deps.armazenamento.get(CHAVE_MISSOES)
    this.missoes = Array.isArray(bruto) ? (bruto as Missao[]).filter((m) => m && typeof m === 'object' && typeof m.id === 'string') : []
    let mudou = false
    for (const m of this.missoes) {
      if (!FINAIS.includes(m.estado)) {
        m.estado = 'falhou'
        m.erro = t('missao.interrompida')
        for (const f of m.frentes) if (f.estado === 'rodando' || f.estado === 'fila' || f.estado === 'esperando') f.estado = 'cancelada'
        mudou = true
      }
    }
    if (mudou) await this.salvarAgora()
  }

  listar(): Missao[] {
    return this.missoes
  }

  obter(id: string): Missao | undefined {
    return this.missoes.find((m) => m.id === id)
  }

  /** Recebe o `agent.status.changed` do Orca (o worker repassa). */
  aoStatusAgente(evento: { terminalId?: string; state: EstadoAgente }): void {
    if (!evento.terminalId) return
    this.estadosAgente.set(evento.terminalId, evento.state)
    this.acordar.emit(evento.terminalId)
  }

  /** O terminal é de uma frente de missão em andamento (a missão cuida dele, inclusive do limite de conta). */
  temTerminal(terminalId: string): boolean {
    return this.listar().some((m) => !FINAIS.includes(m.estado) && m.frentes.some((f) => f.terminalId === terminalId))
  }

  // ---------- ciclo de vida ----------

  async iniciar(dados: NovaMissao): Promise<Missao> {
    const pedido = dados.pedido.trim()
    if (!pedido) throw new Error(t('missao.semPedido'))
    if (dados.modo === 'orca') {
      if (!this.deps.ponte) throw new Error(t('missao.semOrca'))
      if (!dados.workspaceId) throw new Error(t('missao.semWorkspace'))
    }
    const cfg = this.deps.config()
    const tarefas = (dados.tarefas ?? []).map((x) => x.trim()).filter(Boolean)
    const temProvedor = this.deps.provedores.listar().some((p) => p.ativo)
    if (!temProvedor && !tarefas.length && dados.modo === 'api') throw new Error(t('provedor.nenhum'))
    const m: Missao = {
      id: novoId('missao'),
      titulo: cortarFim(pedido.split('\n')[0], 80),
      pedido,
      contexto: dados.contexto?.trim() || undefined,
      modo: dados.modo,
      podeEscrever: dados.modo === 'orca' ? dados.podeEscrever !== false : false,
      estado: 'planejando',
      criadaEm: Date.now(),
      frentes: [],
      rodada: 0,
      rodadasMax: dados.revisar === false || !temProvedor ? 0 : Math.max(0, Math.min(3, cfg.rodadasRevisao)),
      pareceres: [],
      workspaceId: dados.workspaceId,
      agente: dados.agente || cfg.agentePadrao,
      isolar: dados.isolar === true,
      eventos: [],
      uso: { entrada: 0, saida: 0 }
    }
    this.missoes.unshift(m)
    this.missoes = this.missoes.slice(0, MAX_MISSOES)
    const controle = new AbortController()
    this.controles.set(m.id, controle)
    this.mudou(m)
    void this.executar(m, tarefas, controle.signal).finally(() => {
      this.controles.delete(m.id)
      this.mudou(m, true)
    })
    return m
  }

  cancelar(id: string): void {
    const c = this.controles.get(id)
    if (!c) throw new Error(t('missao.naoRodando'))
    c.abort()
  }

  async remover(id: string): Promise<void> {
    this.controles.get(id)?.abort()
    this.missoes = this.missoes.filter((m) => m.id !== id)
    await this.salvarAgora()
    this.emit('lista')
  }

  // ---------- execução ----------

  private evento(m: Missao, texto: string): void {
    m.eventos.push({ em: Date.now(), texto })
    if (m.eventos.length > 120) m.eventos.splice(0, m.eventos.length - 120)
    this.deps.log(`missão ${m.id}: ${texto}`)
  }

  private mudou(m: Missao, agora = false): void {
    this.emit('mudou', m)
    if (this.salvando) clearTimeout(this.salvando)
    if (agora) void this.salvarAgora()
    else this.salvando = setTimeout(() => void this.salvarAgora(), 1500)
  }

  private async salvarAgora(): Promise<void> {
    if (this.salvando) {
      clearTimeout(this.salvando)
      this.salvando = null
    }
    const enxuto = this.missoes.map((m) => ({
      ...m,
      sintese: m.sintese ? cortar(m.sintese, 60_000) : undefined,
      frentes: m.frentes.map((f) => ({ ...f, saida: f.saida ? cortar(f.saida, 30_000) : undefined }))
    }))
    await this.deps.armazenamento.set(CHAVE_MISSOES, enxuto).catch((erro) => this.deps.log(`salvar missões: ${textoDoErro(erro)}`))
  }

  private parcial(m: Missao, f: Frente, delta: string, substituir = false): void {
    const chave = `${m.id}:${f.id}`
    const atual = this.parciais.get(chave) ?? { texto: '', ultimo: 0 }
    atual.texto = cortar(substituir ? delta : atual.texto + delta, 4000)
    const agora = Date.now()
    if (agora - atual.ultimo > 400) {
      atual.ultimo = agora
      this.emit('parcial', { missaoId: m.id, frenteId: f.id, texto: atual.texto.slice(-1500) })
    }
    this.parciais.set(chave, atual)
  }

  private async executar(m: Missao, tarefas: string[], sinal: AbortSignal): Promise<void> {
    try {
      // 1. Plano.
      const planejadas = tarefas.length ? tarefas.map((x) => this.frenteManual(x, m.podeEscrever)) : await this.planejar(m, sinal)
      m.frentes = planejadas.map((f, i) => ({ ...f, id: `f${i + 1}`, indice: i, estado: 'fila' as EstadoFrente }))
      m.estado = 'executando'
      this.evento(m, t('missao.evPlano', { n: m.frentes.length }))
      this.mudou(m)

      // 2. Frentes em paralelo.
      await this.rodarFrentes(m, m.frentes, sinal)

      // 3. Revisão independente (com rodadas de correção).
      let anteriores: P.Falha[] = []
      while (m.rodada < m.rodadasMax) {
        if (sinal.aborted) throw erroCancelado()
        if (!m.frentes.some((f) => f.estado === 'concluida')) break
        m.estado = 'revisando'
        m.rodada++
        this.mudou(m)
        const revisao = await this.revisar(m, anteriores, sinal)
        if (!revisao) break
        const { parecer, revisor } = revisao
        m.pareceres.push({ rodada: m.rodada, revisor, aprovado: parecer.aprovado, resumo: parecer.resumo, falhas: parecer.falhas })
        this.evento(m, parecer.aprovado ? t('missao.evAprovada', { revisor }) : t('missao.evReprovada', { revisor, n: parecer.falhas.length }))
        this.mudou(m)
        if (parecer.aprovado || m.rodada >= m.rodadasMax) break
        const repetiu = P.semProgresso(anteriores, parecer.falhas)
        anteriores = parecer.falhas
        const aviso = P.avisoDeReprovacao(revisor, m.rodada, m.rodadasMax, parecer.falhas, repetiu)
        const alvo = this.frentesDasFalhas(m, parecer.falhas)
        m.estado = 'executando'
        this.mudou(m)
        // Duas reprovações seguidas: a próxima rodada sobe uma camada de modelo (modo api).
        const escalar = m.pareceres.filter((p) => !p.aprovado).length >= 2
        await this.refazer(m, alvo, aviso, escalar, sinal)
      }

      // 4. Síntese.
      m.estado = 'sintetizando'
      this.mudou(m)
      m.sintese = await this.sintetizar(m, sinal)
      m.estado = m.frentes.some((f) => f.estado === 'concluida') ? 'concluida' : 'falhou'
      if (m.estado === 'falhou') m.erro = m.erro ?? t('missao.nenhumaFrente')
      m.terminadaEm = Date.now()
      this.evento(m, m.estado === 'concluida' ? t('missao.evConcluida') : t('missao.evFalhou'))
      this.deps.avisar?.(t('missao.avisoTitulo'), `${m.titulo} — ${m.estado === 'concluida' ? t('missao.evConcluida') : t('missao.evFalhou')}`)
    } catch (erro) {
      m.terminadaEm = Date.now()
      if (sinal.aborted || foiCancelado(erro)) {
        m.estado = 'cancelada'
        for (const f of m.frentes) if (f.estado === 'fila' || f.estado === 'rodando' || f.estado === 'esperando') f.estado = 'cancelada'
        this.evento(m, t('missao.evCancelada'))
      } else {
        m.estado = 'falhou'
        m.erro = textoDoErro(erro)
        this.evento(m, `${t('missao.evFalhou')}: ${m.erro}`)
      }
    }
  }

  private frenteManual(tarefa: string, podeEscrever: boolean): P.FrentePlanejada {
    return {
      papel: podeEscrever ? 'generalist' : 'researcher',
      titulo: cortarFim(tarefa.split('\n')[0], 60),
      objetivo: tarefa,
      escopo: '',
      foraDeEscopo: '',
      entregavel: '',
      prontoQuando: ''
    }
  }

  // ---------- rotas e modelos ----------

  private semaforo(p: ProvedorPronto): Semaforo {
    let s = this.semaforos.get(p.id)
    if (!s) {
      const preset = PRESETS.find((x) => x.id === p.presetId)
      s = new Semaforo(preset?.simultaneos ?? 4)
      this.semaforos.set(p.id, s)
    }
    return s
  }

  private rota(ref?: string): Rota | null {
    try {
      const { provedor, modelo } = this.deps.provedores.resolver(ref)
      return { provedor, modelo, rotulo: `${provedor.nome} · ${modelo}` }
    } catch {
      return null
    }
  }

  /** Rotas conhecidas: as escolhidas nas configurações e o modelo padrão de cada provedor ativo. */
  private rotasConhecidas(): Rota[] {
    const cfg = this.deps.config()
    const refs = [cfg.modeloPlanejador, cfg.modeloRevisor, cfg.modeloSintese, ...cfg.poolSubagentes].filter(Boolean)
    const rotas: Rota[] = []
    const vistas = new Set<string>()
    const somar = (r: Rota | null): void => {
      if (!r) return
      const chave = `${r.provedor.id}|${r.modelo}`
      if (vistas.has(chave)) return
      vistas.add(chave)
      rotas.push(r)
    }
    for (const ref of refs) somar(this.rota(ref))
    for (const p of this.deps.provedores.listar()) {
      if (!p.ativo) continue
      for (const modelo of [p.modeloPadrao, ...p.modelos].filter(Boolean).slice(0, 12) as string[]) somar(this.rota(`${p.id}/${modelo}`))
    }
    return rotas
  }

  /** Até 3 rotas para um subagente: a do pool (em rodízio) e depois o padrão. */
  private rotasDoSubagente(preferida?: string): Rota[] {
    const cfg = this.deps.config()
    const lista: Rota[] = []
    const somar = (r: Rota | null): void => {
      if (r && !lista.some((x) => x.provedor.id === r.provedor.id && x.modelo === r.modelo)) lista.push(r)
    }
    if (preferida) somar(this.rota(preferida))
    const pool = cfg.poolSubagentes.filter(Boolean)
    if (pool.length) {
      const inicio = this.cursorPool++ % pool.length
      for (let i = 0; i < pool.length; i++) somar(this.rota(pool[(inicio + i) % pool.length]))
    }
    somar(this.rota(undefined))
    return lista.slice(0, 3)
  }

  private rotaDoRevisor(m: Missao): Rota | null {
    const cfg = this.deps.config()
    if (cfg.modeloRevisor) return this.rota(cfg.modeloRevisor)
    const autores = m.modo === 'orca' ? [m.agente ?? ''] : m.frentes.map((f) => f.rota ?? '').filter(Boolean)
    const familias = new Set(autores.map((a) => (m.modo === 'orca' ? familiaDoAgente(a) : P.familiaDoModelo(a.split(' · ').pop() ?? a))))
    const provedoresAutores = new Set(autores.map((a) => a.split(' · ')[0]))
    const camadaAutor = Math.max(
      P.ordemDaCamada('B'),
      ...m.frentes.map((f) => (f.rota && m.modo === 'api' ? P.ordemDaCamada(P.camadaDoModelo(f.rota.split(' · ').pop() ?? '')) : 0))
    )
    let melhor: { r: Rota; pontos: number } | null = null
    for (const r of this.rotasConhecidas()) {
      const camada = P.ordemDaCamada(P.camadaDoModelo(r.modelo))
      let pontos = 0
      if (!familias.has(P.familiaDoModelo(r.modelo))) pontos += 100
      if (!provedoresAutores.has(r.provedor.nome)) pontos += 10
      pontos += camada >= camadaAutor ? -20 * (camada - camadaAutor) : -200
      if (!melhor || pontos > melhor.pontos) melhor = { r, pontos }
    }
    return melhor?.r ?? this.rota(undefined)
  }

  /** Uma camada acima da rota atual (mesmo provedor e família ganham pontos). */
  private rotaEscalada(atual?: string): Rota | null {
    if (!atual) return null
    const modeloAtual = atual.split(' · ').pop() ?? ''
    const provAtual = atual.split(' · ')[0]
    const alvo = Math.min(3, P.ordemDaCamada(P.camadaDoModelo(modeloAtual)) + 1)
    let melhor: { r: Rota; pontos: number } | null = null
    for (const r of this.rotasConhecidas()) {
      if (P.ordemDaCamada(P.camadaDoModelo(r.modelo)) !== alvo) continue
      let pontos = 0
      if (r.provedor.nome === provAtual) pontos += 50
      if (P.familiaDoModelo(r.modelo) === P.familiaDoModelo(modeloAtual)) pontos += 20
      if (!melhor || pontos > melhor.pontos) melhor = { r, pontos }
    }
    return melhor?.r ?? null
  }

  private async chamarModelo(m: Missao, rota: Rota, mensagens: Mensagem[], sinal: AbortSignal, maxTokens: number, aoTexto?: (d: string) => void): Promise<string> {
    const r = await this.semaforo(rota.provedor).usar(() => conversar(rota.provedor, rota.modelo, mensagens, { signal: sinal, maxTokens, aoTexto }))
    m.uso.entrada += r.entrada ?? 0
    m.uso.saida += r.saida ?? 0
    return r.texto
  }

  // ---------- etapas ----------

  private async planejar(m: Missao, sinal: AbortSignal): Promise<P.FrentePlanejada[]> {
    const cfg = this.deps.config()
    const rota = this.rota(cfg.modeloPlanejador || undefined)
    if (!rota) return [this.frenteManual(m.pedido, m.podeEscrever)]
    m.planejador = rota.rotulo
    this.mudou(m)
    const maximo = Math.max(1, Math.min(8, cfg.maxFrentes))
    const mensagens: Mensagem[] = [
      { role: 'system', content: P.sistemaDoPlanejador(maximo, m.modo, m.podeEscrever) },
      { role: 'user', content: P.pedidoDoPlanejador(m.pedido, m.contexto ?? '') }
    ]
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      try {
        const texto = await this.chamarModelo(m, rota, mensagens, sinal, 4000)
        const plano = P.lerPlano(extrairJson(texto), maximo, m.podeEscrever)
        if (plano.length) return plano
        mensagens.push({ role: 'assistant', content: texto }, { role: 'user', content: 'Reply ONLY with the JSON object {"frentes":[...]} described above.' })
      } catch (erro) {
        if (sinal.aborted || foiCancelado(erro)) throw erroCancelado()
        this.evento(m, t('missao.evPlanoFalhou', { erro: textoDoErro(erro) }))
        break
      }
    }
    return [this.frenteManual(m.pedido, m.podeEscrever)]
  }

  private async rodarFrentes(m: Missao, frentes: Frente[], sinal: AbortSignal, aviso?: string, escalar = false): Promise<void> {
    const cfg = this.deps.config()
    await emParalelo(frentes, Math.max(1, Math.min(12, cfg.maxParalelo)), async (f) => {
      if (sinal.aborted) return
      try {
        if (m.modo === 'orca') await this.rodarFrenteOrca(m, f, sinal, aviso)
        else await this.rodarFrenteApi(m, f, sinal, aviso, escalar)
      } catch (erro) {
        if (sinal.aborted || foiCancelado(erro)) {
          f.estado = 'cancelada'
          return
        }
        f.estado = 'falhou'
        f.erro = textoDoErro(erro)
        f.fim = Date.now()
      } finally {
        this.mudou(m)
      }
    })
    if (sinal.aborted) throw erroCancelado()
  }

  private contextoDoTrabalho(m: Missao, f: Frente): string {
    const base = P.tarefaDaFrente(f, f.indice, m.frentes, m.pedido)
    return m.contexto ? `${base}\n\nCONTEXT PROVIDED BY THE USER:\n${cortar(m.contexto, 12_000)}` : base
  }

  private async rodarFrenteApi(m: Missao, f: Frente, sinal: AbortSignal, aviso?: string, escalar = false): Promise<void> {
    const papel = P.papelPorId(f.papel)
    const mensagens: Mensagem[] = [
      { role: 'system', content: [papel.prompt, P.REGRAS_COMUNS, P.CONTRATO_DE_RETORNO].join('\n\n') },
      { role: 'user', content: this.contextoDoTrabalho(m, f) }
    ]
    if (aviso && f.saida) mensagens.push({ role: 'assistant', content: f.saida }, { role: 'user', content: aviso })
    const rotas = this.rotasDoSubagente()
    if (escalar) {
      const acima = this.rotaEscalada(f.rota)
      if (acima) {
        rotas.unshift(acima)
        this.evento(m, t('missao.evEscalada', { frente: f.indice + 1, rota: acima.rotulo }))
      }
    }
    if (!rotas.length) throw new Error(t('provedor.nenhum'))
    f.inicio = f.inicio ?? Date.now()
    let ultimoErro: unknown
    for (const rota of rotas.slice(0, 3)) {
      if (sinal.aborted) throw erroCancelado()
      f.estado = 'rodando'
      f.rota = rota.rotulo
      f.erro = undefined
      this.parciais.delete(`${m.id}:${f.id}`)
      this.mudou(m)
      try {
        f.saida = await this.chamarModelo(m, rota, mensagens, sinal, 8192, (d) => this.parcial(m, f, d))
        f.estado = 'concluida'
        f.fim = Date.now()
        return
      } catch (erro) {
        if (sinal.aborted || foiCancelado(erro)) throw erroCancelado()
        ultimoErro = erro
        this.evento(m, t('missao.evRotaFalhou', { frente: f.indice + 1, rota: rota.rotulo, erro: cortarFim(textoDoErro(erro), 200) }))
        // Pedido inválido não melhora trocando de modelo.
        if (erro instanceof ErroProvedor && erro.tipo === 'pedido') break
      }
    }
    throw ultimoErro instanceof Error ? ultimoErro : new Error(textoDoErro(ultimoErro))
  }

  private async infoWorkspace(id: string): Promise<InfoWorkspace | null> {
    if (!this.deps.ponte) return null
    try {
      const r = await this.deps.ponte.chamar<{ workspaces: InfoWorkspace[] }>('workspace.list', {})
      return r.workspaces.find((w) => w.id === id) ?? null
    } catch {
      return null
    }
  }

  private async rodarFrenteOrca(m: Missao, f: Frente, sinal: AbortSignal, aviso?: string): Promise<void> {
    const ponte = this.deps.ponte
    if (!ponte) throw new Error(t('missao.semOrca'))
    if (aviso && f.terminalId) {
      // Rodada de correção: a reprovação volta para o mesmo agente.
      const antes = f.blocosVistos ?? 0
      f.estado = 'rodando'
      this.mudou(m)
      await enviarAoAgente(ponte, f.terminalId, `${aviso} ${instrucaoDeRelatorio(f.nonce ?? '')}`)
      await this.esperarRelatorio(m, f, sinal, antes)
      return
    }
    f.nonce = f.nonce ?? randomBytes(4).toString('hex')
    f.agente = m.agente
    const papel = P.papelPorId(f.papel)
    const prompt = [papel.prompt, '', this.contextoDoTrabalho(m, f), '', P.REGRAS_COMUNS, '', P.CONTRATO_DE_RETORNO, '', instrucaoDeRelatorio(f.nonce)].join('\n')
    let isolar: { projectId: string; hostId?: string; nome: string } | undefined
    if (m.isolar && m.workspaceId) {
      const ws = await this.infoWorkspace(m.workspaceId)
      if (ws?.kind === 'worktree' && ws.projectId) isolar = { projectId: ws.projectId, hostId: ws.hostId ?? undefined, nome: `argus-${slug(f.titulo, 24)}-${f.nonce.slice(0, 4)}` }
    }
    f.estado = 'rodando'
    f.inicio = Date.now()
    f.rota = t('missao.rotaAgente', { agente: m.agente ?? '' })
    f.prompt = prompt
    this.mudou(m)
    const r = await lancarAgente(ponte, { workspaceId: m.workspaceId ?? '', agente: m.agente ?? '', prompt, isolar })
    f.terminalId = r.terminalId
    f.workspaceId = r.workspaceId
    this.evento(m, t('missao.evAgenteLancado', { frente: f.indice + 1, agente: m.agente ?? '' }))
    this.mudou(m)
    await this.esperarRelatorio(m, f, sinal, 0)
  }

  private esperar(terminalId: string, ms: number, sinal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const fim = (): void => {
        clearTimeout(timer)
        this.acordar.off(terminalId, fim)
        sinal.removeEventListener('abort', aoAbortar)
        resolve()
      }
      const aoAbortar = (): void => {
        clearTimeout(timer)
        this.acordar.off(terminalId, fim)
        reject(erroCancelado())
      }
      const timer = setTimeout(fim, ms)
      this.acordar.on(terminalId, fim)
      sinal.addEventListener('abort', aoAbortar, { once: true })
    })
  }

  private async esperarRelatorio(m: Missao, f: Frente, sinal: AbortSignal, blocosAntes: number): Promise<void> {
    const ponte = this.deps.ponte!
    const limite = Date.now() + Math.max(5, this.deps.config().limiteAgenteMin) * 60_000
    let marcaFim: number | undefined
    let avisou = false
    let falhasLeitura = 0
    let antes = blocosAntes
    for (;;) {
      if (sinal.aborted) throw erroCancelado()
      const terminalId = f.terminalId!
      const estado = this.estadosAgente.get(terminalId) ?? (await estadoDoAgente(ponte, f.workspaceId ?? '', terminalId))
      let saida = ''
      try {
        saida = await lerTerminal(ponte, terminalId, 2000)
        falhasLeitura = 0
      } catch (erro) {
        if (++falhasLeitura >= 3) {
          f.estado = 'falhou'
          f.erro = t('missao.terminalFechado', { erro: textoDoErro(erro) })
          f.fim = Date.now()
          return
        }
      }
      const rel = saida ? extrairRelatorio(saida, f.nonce ?? '') : null
      const novo = !!rel && rel.blocos > antes
      // A conta do agente bateu o limite: com outra conta livre, relança a frente nela; sem, a frente para.
      if (!novo && saida && this.deps.limiteDeConta) {
        const limiteConta = await this.deps.limiteDeConta({ agente: f.agente ?? m.agente ?? '', terminalId, saida }).catch(() => null)
        if (limiteConta?.trocou && f.prompt && (f.relancamentos ?? 0) < 3) {
          f.relancamentos = (f.relancamentos ?? 0) + 1
          this.evento(m, t('missao.evContaTrocada', { frente: f.indice + 1, conta: limiteConta.para ?? '' }))
          await ponte.chamar('terminal.close', { terminalId }).catch(() => undefined)
          const r = await lancarAgente(ponte, { workspaceId: f.workspaceId ?? m.workspaceId ?? '', agente: f.agente ?? m.agente ?? '', prompt: `${P.CONTINUAR_APOS_LIMITE}\n\n${f.prompt}` })
          f.terminalId = r.terminalId
          f.workspaceId = r.workspaceId
          f.estado = 'rodando'
          antes = 0
          marcaFim = undefined
          avisou = false
          this.mudou(m)
          await this.esperar(r.terminalId, 6000, sinal)
          continue
        }
        if (limiteConta) {
          f.estado = 'falhou'
          f.erro = t('missao.limiteDaConta', { motivo: limiteConta.trocou ? t('missao.relancamentosEsgotados') : (limiteConta.motivo ?? '') })
          f.saida = finalDoTerminal(saida)
          f.fim = Date.now()
          return
        }
      }
      const agora = Date.now()
      if (novo && estado !== 'working') {
        f.saida = rel.texto
        f.blocosVistos = rel.blocos
        f.estado = 'concluida'
        f.fim = agora
        return
      }
      if (novo || estado === 'done') {
        marcaFim = marcaFim ?? agora
        if (novo && agora - marcaFim > 20_000) {
          f.saida = rel.texto
          f.blocosVistos = rel.blocos
          f.estado = 'concluida'
          f.fim = agora
          return
        }
        if (!novo && agora - marcaFim > 45_000) {
          f.saida = finalDoTerminal(saida)
          f.erro = t('missao.semRelatorio')
          f.blocosVistos = rel?.blocos ?? blocosAntes
          f.estado = 'concluida'
          f.fim = agora
          return
        }
      } else {
        marcaFim = undefined
      }
      if (estado === 'blocked' || estado === 'waiting') {
        if (f.estado !== 'esperando') {
          f.estado = 'esperando'
          this.mudou(m)
        }
        if (!avisou) {
          avisou = true
          this.deps.avisar?.(t('missao.agentePrecisaTitulo'), t('missao.agentePrecisa', { frente: f.indice + 1, titulo: f.titulo }))
        }
      } else if (f.estado === 'esperando') {
        f.estado = 'rodando'
        this.mudou(m)
      }
      if (saida) this.parcial(m, f, finalDoTerminal(saida, 25), true)
      if (agora > limite) {
        f.estado = 'falhou'
        f.erro = t('missao.tempoEsgotado', { min: this.deps.config().limiteAgenteMin })
        f.saida = finalDoTerminal(saida)
        f.fim = agora
        return
      }
      await this.esperar(terminalId, 6000, sinal)
    }
  }

  private frentesDasFalhas(m: Missao, falhas: P.Falha[]): Frente[] {
    const numeros = new Set(falhas.map((f) => f.frente).filter((n) => n > 0))
    const alvo = m.frentes.filter((f) => numeros.has(f.indice + 1))
    // Falha sem frente indicada: todas as que entregaram voltam (e as que falharam tentam de novo).
    return alvo.length ? alvo : m.frentes.filter((f) => f.estado === 'concluida' || f.estado === 'falhou')
  }

  private async refazer(m: Missao, frentes: Frente[], aviso: string, escalar: boolean, sinal: AbortSignal): Promise<void> {
    this.evento(m, t('missao.evRefazendo', { n: frentes.length }))
    for (const f of frentes) {
      if (m.modo === 'orca' && !f.terminalId) f.estado = 'fila'
    }
    await this.rodarFrentes(m, frentes, sinal, aviso, escalar && m.modo === 'api')
  }

  private relatorios(m: Missao): string {
    return m.frentes
      .map(
        (f) =>
          `## Front ${f.indice + 1} · ${f.titulo} [${f.estado}]${f.rota ? ` (${f.rota})` : ''}\n${f.saida ? cortar(f.saida, 12_000) : f.erro ? `(failed: ${f.erro})` : '(no report)'}`
      )
      .join('\n\n')
  }

  private async diffDaMissao(m: Missao): Promise<string> {
    if (m.modo !== 'orca' || !this.deps.ponte) return ''
    const ids = [...new Set(m.frentes.map((f) => f.workspaceId).filter(Boolean) as string[])]
    const partes: string[] = []
    for (const id of ids) {
      const ws = await this.infoWorkspace(id)
      if (!ws?.path) continue
      let diff = ''
      try {
        if (!ws.hostId || ws.hostId === 'local') diff = await diffLocal(ws.path)
        else if (ws.hostId.startsWith('ssh:') && this.deps.diffRemoto) diff = await this.deps.diffRemoto(ws.hostId, ws.path)
      } catch (erro) {
        diff = `(diff unavailable: ${textoDoErro(erro)})`
      }
      if (diff.trim()) partes.push(`### Workspace ${ws.path}\n${cortar(diff, Math.floor(26_000 / ids.length))}`)
    }
    return partes.join('\n\n')
  }

  private async revisar(m: Missao, anteriores: P.Falha[], sinal: AbortSignal): Promise<{ parecer: P.Parecer; revisor: string } | null> {
    const rota = this.rotaDoRevisor(m)
    if (!rota) return null
    const diff = await this.diffDaMissao(m)
    const falhasAnteriores = anteriores.map((f) => `- ${f.criterio}: ${f.motivo}${f.onde ? ` (${f.onde})` : ''}`).join('\n')
    const mensagens: Mensagem[] = [
      { role: 'system', content: P.SISTEMA_DO_REVISOR },
      { role: 'user', content: P.pedidoDaRevisao(m.pedido, this.relatorios(m), diff, falhasAnteriores, m.rodada, m.rodadasMax) }
    ]
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      try {
        const texto = await this.chamarModelo(m, rota, mensagens, sinal, 3000)
        const parecer = P.lerParecer(extrairJson(texto))
        if (parecer) return { parecer, revisor: rota.rotulo }
        mensagens.push({ role: 'assistant', content: texto }, { role: 'user', content: 'Reply ONLY with the JSON object described above.' })
      } catch (erro) {
        if (sinal.aborted || foiCancelado(erro)) throw erroCancelado()
        this.evento(m, t('missao.evRevisaoFalhou', { erro: textoDoErro(erro) }))
        return null
      }
    }
    return null
  }

  private async sintetizar(m: Missao, sinal: AbortSignal): Promise<string> {
    const cfg = this.deps.config()
    const relatorios = this.relatorios(m)
    const ultimo = m.pareceres[m.pareceres.length - 1]
    const rota = this.rota(cfg.modeloSintese || cfg.modeloPlanejador || undefined)
    const concluidas = m.frentes.filter((f) => f.estado === 'concluida')
    // Uma frente só e aprovada: o relatório dela já é a resposta.
    if (!rota || (concluidas.length === 1 && m.frentes.length === 1 && (!ultimo || ultimo.aprovado))) {
      return [concluidas[0]?.saida ?? relatorios, ultimo ? `\n\n---\n${ultimo.aprovado ? '✓' : '✗'} ${ultimo.resumo}` : ''].join('')
    }
    try {
      return await this.chamarModelo(
        m,
        rota,
        [
          { role: 'system', content: P.SISTEMA_DA_SINTESE },
          { role: 'user', content: P.pedidoDaSintese(m.pedido, relatorios, ultimo ? { aprovado: ultimo.aprovado, falhas: ultimo.falhas, resumo: ultimo.resumo } : undefined) }
        ],
        sinal,
        8192
      )
    } catch (erro) {
      if (sinal.aborted || foiCancelado(erro)) throw erroCancelado()
      this.evento(m, t('missao.evSinteseFalhou', { erro: textoDoErro(erro) }))
      return relatorios
    }
  }

  // ---------- subagentes diretos (ferramenta MCP e painel) ----------

  /** Roda tarefas em paralelo nos modelos dos provedores, sem planejador nem revisão. */
  async subagentes(
    tarefas: { tarefa: string; papel?: string; modelo?: string }[],
    opcoes: { contexto?: string; signal?: AbortSignal } = {}
  ): Promise<{ indice: number; papel: string; rota?: string; ok: boolean; saida: string }[]> {
    const lista = tarefas.map((x) => ({ ...x, tarefa: x.tarefa.trim() })).filter((x) => x.tarefa)
    if (!lista.length) throw new Error(t('missao.semPedido'))
    for (let i = 0; i < lista.length; i++)
      for (let j = i + 1; j < lista.length; j++)
        if (P.tarefasRepetidas(lista[i].tarefa, lista[j].tarefa)) throw new Error(t('missao.tarefasRepetidas', { a: i + 1, b: j + 1 }))
    const cfg = this.deps.config()
    const sinal = opcoes.signal ?? new AbortController().signal
    const falsa: Missao = {
      id: 'direto',
      titulo: '',
      pedido: '',
      modo: 'api',
      podeEscrever: false,
      estado: 'executando',
      criadaEm: Date.now(),
      frentes: [],
      rodada: 0,
      rodadasMax: 0,
      pareceres: [],
      eventos: [],
      uso: { entrada: 0, saida: 0 }
    }
    return emParalelo(lista, Math.max(1, Math.min(12, cfg.maxParalelo)), async (item, indice) => {
      const papel = P.papelPorId(item.papel)
      const mensagens: Mensagem[] = [
        { role: 'system', content: [papel.prompt, P.REGRAS_COMUNS, P.CONTRATO_DE_RETORNO].join('\n\n') },
        { role: 'user', content: opcoes.contexto ? `${item.tarefa}\n\nCONTEXT:\n${cortar(opcoes.contexto, 12_000)}` : item.tarefa }
      ]
      let ultimo = ''
      for (const rota of this.rotasDoSubagente(item.modelo)) {
        try {
          const saida = await this.chamarModelo(falsa, rota, mensagens, sinal, 8192)
          return { indice, papel: papel.id, rota: rota.rotulo, ok: true, saida }
        } catch (erro) {
          if (sinal.aborted || foiCancelado(erro)) throw erroCancelado()
          ultimo = `${rota.rotulo}: ${textoDoErro(erro)}`
          if (erro instanceof ErroProvedor && erro.tipo === 'pedido') break
        }
      }
      return { indice, papel: papel.id, ok: false, saida: ultimo || t('provedor.nenhum') }
    })
  }

  /** Uma pergunta para um modelo (ferramenta MCP `argus_ask`). */
  async perguntar(pergunta: string, opcoes: { modelo?: string; sistema?: string; signal?: AbortSignal; maxTokens?: number } = {}): Promise<{ texto: string; rota: string }> {
    const rota = this.rota(opcoes.modelo)
    if (!rota) throw new Error(t('provedor.nenhum'))
    const mensagens: Mensagem[] = []
    if (opcoes.sistema) mensagens.push({ role: 'system', content: opcoes.sistema })
    mensagens.push({ role: 'user', content: pergunta })
    const r = await this.semaforo(rota.provedor).usar(() =>
      conversar(rota.provedor, rota.modelo, mensagens, { signal: opcoes.signal, maxTokens: opcoes.maxTokens ?? 8192 })
    )
    return { texto: r.texto, rota: rota.rotulo }
  }
}

function diffLocal(caminho: string): Promise<string> {
  const git = (args: string[]): Promise<string> =>
    new Promise((resolve) => {
      execFile('git', ['-C', caminho, ...args], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (erro, stdout) =>
        resolve(erro ? '' : String(stdout))
      )
    })
  return Promise.all([git(['status', '--porcelain']), git(['diff', 'HEAD', '--stat']), git(['diff', 'HEAD'])]).then(([status, stat, diff]) =>
    [status.trim() && `git status:\n${status.trim()}`, stat.trim() && `diff --stat:\n${stat.trim()}`, diff.trim()].filter(Boolean).join('\n\n')
  )
}
