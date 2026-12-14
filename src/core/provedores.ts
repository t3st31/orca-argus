// Provedores externos de modelos (como no ARGUS Desktop): um catálogo de presets prontos e os que
// você adicionar, cada um com endereço, protocolo e modelos. A chave de API fica no cofre do
// sistema (secrets do Orca, criptografado); o resto fica no storage do plugin.
import { comoTexto, ehObjeto, novoId } from './util'
import { t } from '../i18n'
import { iconeAutomatico, lerIcone, proximoIcone } from '../icones'

export type Protocolo = 'openai' | 'anthropic'

export type Preset = {
  id: string
  nome: string
  protocolo: Protocolo
  baseUrl: string
  /** Endereço compatível com a API da Anthropic, quando o provedor oferece (o Claude Code usa direto). */
  anthropicBaseUrl?: string
  precisaChave: boolean
  /** Onde criar a chave. */
  site?: string
  modelos: string[]
  local?: boolean
  /** Pedidos ao mesmo tempo que o provedor aguenta (padrão 4; locais 1). */
  simultaneos?: number
}

export const PRESETS: Preset[] = [
  {
    id: 'anthropic',
    nome: 'Anthropic (Claude)',
    protocolo: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    anthropicBaseUrl: 'https://api.anthropic.com',
    precisaChave: true,
    site: 'https://console.anthropic.com/settings/keys',
    modelos: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']
  },
  {
    id: 'openai',
    nome: 'OpenAI',
    protocolo: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    precisaChave: true,
    site: 'https://platform.openai.com/api-keys',
    modelos: []
  },
  {
    id: 'openrouter',
    nome: 'OpenRouter',
    protocolo: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    precisaChave: true,
    site: 'https://openrouter.ai/keys',
    modelos: []
  },
  {
    id: 'deepseek',
    nome: 'DeepSeek',
    protocolo: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    anthropicBaseUrl: 'https://api.deepseek.com/anthropic',
    precisaChave: true,
    site: 'https://platform.deepseek.com/api_keys',
    modelos: ['deepseek-chat', 'deepseek-reasoner']
  },
  {
    id: 'gemini',
    nome: 'Google Gemini',
    protocolo: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    precisaChave: true,
    site: 'https://aistudio.google.com/apikey',
    modelos: []
  },
  {
    id: 'groq',
    nome: 'Groq',
    protocolo: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    precisaChave: true,
    site: 'https://console.groq.com/keys',
    modelos: []
  },
  {
    id: 'xai',
    nome: 'xAI (Grok)',
    protocolo: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    precisaChave: true,
    site: 'https://console.x.ai',
    modelos: []
  },
  {
    id: 'mistral',
    nome: 'Mistral',
    protocolo: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    precisaChave: true,
    site: 'https://console.mistral.ai/api-keys',
    modelos: []
  },
  {
    id: 'moonshot',
    nome: 'Moonshot (Kimi)',
    protocolo: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    anthropicBaseUrl: 'https://api.moonshot.ai/anthropic',
    precisaChave: true,
    site: 'https://platform.moonshot.ai/console/api-keys',
    modelos: []
  },
  {
    id: 'zai',
    nome: 'Z.ai (GLM)',
    protocolo: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    anthropicBaseUrl: 'https://api.z.ai/api/anthropic',
    precisaChave: true,
    site: 'https://z.ai/manage-apikey/apikey-list',
    modelos: []
  },
  {
    id: 'minimax',
    nome: 'MiniMax',
    protocolo: 'openai',
    baseUrl: 'https://api.minimax.io/v1',
    anthropicBaseUrl: 'https://api.minimax.io/anthropic',
    precisaChave: true,
    site: 'https://www.minimax.io/platform',
    modelos: []
  },
  {
    id: 'qwen',
    nome: 'Qwen (DashScope)',
    protocolo: 'openai',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    precisaChave: true,
    site: 'https://modelstudio.console.alibabacloud.com',
    modelos: []
  },
  {
    id: 'together',
    nome: 'Together AI',
    protocolo: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    precisaChave: true,
    site: 'https://api.together.ai/settings/api-keys',
    modelos: []
  },
  {
    id: 'fireworks',
    nome: 'Fireworks AI',
    protocolo: 'openai',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    precisaChave: true,
    site: 'https://fireworks.ai/account/api-keys',
    modelos: []
  },
  {
    id: 'cerebras',
    nome: 'Cerebras',
    protocolo: 'openai',
    baseUrl: 'https://api.cerebras.ai/v1',
    precisaChave: true,
    site: 'https://cloud.cerebras.ai',
    modelos: []
  },
  {
    id: 'nvidia',
    nome: 'NVIDIA NIM',
    protocolo: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    precisaChave: true,
    site: 'https://build.nvidia.com',
    modelos: []
  },
  {
    id: 'perplexity',
    nome: 'Perplexity',
    protocolo: 'openai',
    baseUrl: 'https://api.perplexity.ai',
    precisaChave: true,
    site: 'https://www.perplexity.ai/settings/api',
    modelos: ['sonar', 'sonar-pro']
  },
  // Gateways que o ARGUS Desktop e o ARGUS IDE já oferecem prontos.
  {
    id: 'cline',
    nome: 'Cline',
    protocolo: 'openai',
    baseUrl: 'https://api.cline.bot/api/v1',
    precisaChave: true,
    site: 'https://app.cline.bot',
    modelos: []
  },
  {
    id: 'kilo-code',
    nome: 'Kilo Code',
    protocolo: 'openai',
    baseUrl: 'https://api.kilo.ai/api/gateway',
    precisaChave: true,
    site: 'https://app.kilo.ai',
    modelos: []
  },
  {
    id: 'requesty',
    nome: 'Requesty',
    protocolo: 'openai',
    baseUrl: 'https://router.requesty.ai/v1',
    precisaChave: true,
    site: 'https://app.requesty.ai',
    modelos: []
  },
  {
    id: 'opencode-go',
    nome: 'OpenCode Go',
    protocolo: 'openai',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    precisaChave: true,
    site: 'https://opencode.ai/docs/go/',
    modelos: []
  },
  {
    id: 'opencode-zen',
    nome: 'OpenCode Zen',
    protocolo: 'openai',
    baseUrl: 'https://opencode.ai/zen/v1',
    precisaChave: true,
    site: 'https://opencode.ai/docs/zen/',
    modelos: []
  },
  {
    id: 'nano-gpt',
    nome: 'NanoGPT',
    protocolo: 'openai',
    baseUrl: 'https://nano-gpt.com/api/v1',
    precisaChave: true,
    site: 'https://nano-gpt.com',
    modelos: []
  },
  {
    id: 'profundo-ai',
    nome: 'Profundo AI',
    protocolo: 'openai',
    baseUrl: 'https://api.profundoai.com/v1',
    precisaChave: true,
    site: 'https://profundoai.com/',
    modelos: []
  },
  {
    id: 'flatt-ai',
    nome: 'Flatt AI',
    protocolo: 'openai',
    baseUrl: 'https://infer.flatt.com.br/v1',
    precisaChave: true,
    site: 'https://flatt.com.br/',
    modelos: [],
    simultaneos: 2
  },
  {
    id: 'arli-ai',
    nome: 'Arli AI',
    protocolo: 'openai',
    baseUrl: 'https://api.arliai.com/v1',
    precisaChave: true,
    site: 'https://www.arliai.com/',
    modelos: [],
    simultaneos: 2
  },
  {
    id: 'codeall-ai',
    nome: 'CodeALL AI',
    protocolo: 'openai',
    baseUrl: 'https://api.tn1.top/v1',
    precisaChave: true,
    site: 'https://codeall.tn1.top/',
    modelos: []
  },
  {
    id: 'vllm',
    nome: 'vLLM (local)',
    protocolo: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    precisaChave: false,
    site: 'https://docs.vllm.ai',
    modelos: [],
    local: true,
    simultaneos: 2
  },
  {
    id: 'ollama',
    nome: 'Ollama (local)',
    protocolo: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    precisaChave: false,
    site: 'https://ollama.com/download',
    modelos: [],
    local: true,
    simultaneos: 1
  },
  {
    id: 'lmstudio',
    nome: 'LM Studio (local)',
    protocolo: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    precisaChave: false,
    site: 'https://lmstudio.ai',
    modelos: [],
    local: true,
    simultaneos: 1
  },
  {
    id: 'custom-openai',
    nome: 'Personalizado (compatível com OpenAI)',
    protocolo: 'openai',
    baseUrl: '',
    precisaChave: false,
    modelos: []
  },
  {
    id: 'custom-anthropic',
    nome: 'Personalizado (compatível com Anthropic)',
    protocolo: 'anthropic',
    baseUrl: '',
    precisaChave: false,
    modelos: []
  }
]

/** O que a rota /models conta de cada modelo (quando conta). */
export type DetalheModelo = { contexto?: number; saidaMax?: number; imagem?: boolean; raciocinio?: boolean }

export type Provedor = {
  id: string
  presetId: string
  nome: string
  protocolo: Protocolo
  baseUrl: string
  anthropicBaseUrl?: string
  /** Todos os modelos que o provedor oferece (os da rota /models e os adicionados à mão). */
  modelos: string[]
  /** Os que aparecem no Orca, nas missões e no Claude Code. */
  modelosAtivos?: string[]
  /** Adicionados pelo nome: ficam mesmo quando a rota /models não os lista. */
  modelosManuais?: string[]
  /** A pessoa já escolheu os ativos: uma nova busca de modelos não marca os novos sozinha. */
  modelosEditados?: boolean
  detalhes?: Record<string, DetalheModelo>
  modeloPadrao?: string
  ativo: boolean
  criadoEm: number
  /** `marca:<chave>` ou `gerado:<letra>:<cor>` (src/icones.ts). */
  icone?: string
  /** Escolhido no "Trocar ícone": não muda mais sozinho com o nome. */
  iconeManual?: boolean
  /** Aparece na lista de modelos do Orca (pelo Pi). Padrão: sim. */
  noOrca?: boolean
  /** Resultado do último teste. */
  teste?: { ok: boolean; em: number; detalhe?: string; latenciaMs?: number }
}

/** Até quantos modelos ficam todos ativos sozinhos; acima disso, só o padrão (a pessoa escolhe o resto). */
export const LIMITE_ATIVOS_AUTOMATICOS = 40

/** Os modelos ativos de um provedor (o padrão vem primeiro). */
export function modelosAtivos(p: Pick<Provedor, 'modelos' | 'modelosAtivos' | 'modeloPadrao'>): string[] {
  let lista: string[]
  if (p.modelosAtivos) lista = [...p.modelosAtivos]
  else {
    // Ninguém escolheu ainda: poucos modelos entram todos; muitos, só o padrão (ou o primeiro).
    lista = p.modelos.length <= LIMITE_ATIVOS_AUTOMATICOS ? [...p.modelos] : []
    if (p.modeloPadrao && !lista.includes(p.modeloPadrao)) lista.unshift(p.modeloPadrao)
    if (!lista.length && p.modelos[0]) lista.push(p.modelos[0])
  }
  return p.modeloPadrao && lista.includes(p.modeloPadrao) ? [p.modeloPadrao, ...lista.filter((m) => m !== p.modeloPadrao)] : lista
}

/** Junta os modelos de uma busca com os adicionados à mão, sem repetir, em ordem. */
function juntarModelos(...listas: (readonly string[] | undefined)[]): string[] {
  return [...new Set(listas.flatMap((l) => l ?? []).map((m) => m.trim()).filter(Boolean))].sort()
}

/** O que o resto do plugin usa para chamar o provedor (com a chave já lida). */
export type ProvedorPronto = Provedor & { chave: string }

export type Cofre = { get(chave: string): Promise<string | null>; set(chave: string, valor: string): Promise<void>; delete(chave: string): Promise<void> }
export type Armazenamento = { get(chave: string): Promise<unknown>; set(chave: string, valor: unknown): Promise<void> }

const CHAVE_LISTA = 'provedores'
const CHAVE_PADRAO = 'provedores.padrao'
const segredo = (id: string): string => `provedor:${id}`

export function normalizarBaseUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, '')
  if (!u) return ''
  if (!/^https?:\/\//i.test(u)) throw new Error(t('provedor.urlInvalida'))
  try {
    new URL(u)
  } catch {
    throw new Error(t('provedor.urlInvalida'))
  }
  return u
}

/** Aceita "provedor/modelo", "provedor:modelo" ou só o modelo do provedor padrão. */
export function separarReferencia(ref: string): { provedor?: string; modelo?: string } {
  const r = ref.trim()
  if (!r) return {}
  const m = /^([^/:]+)[/:](.+)$/.exec(r)
  return m ? { provedor: m[1], modelo: m[2] } : { modelo: r }
}

export class RegistroProvedores {
  private lista: Provedor[] = []
  private padrao = ''
  /** Chaves em memória: o hook de lançamento tem 2 s e não pode esperar o cofre. */
  private chaves = new Map<string, string>()
  private carregado = false
  /** Chamado depois de cada mudança salva (o worker sincroniza o Pi do Orca). */
  aoMudar: (() => void) | null = null

  constructor(private readonly armazenamento: Armazenamento, private readonly cofre: Cofre) {}

  async carregar(): Promise<void> {
    const bruto = await this.armazenamento.get(CHAVE_LISTA)
    const texto = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
    this.lista = Array.isArray(bruto)
      ? (bruto.filter(ehObjeto) as Provedor[]).map((p) => ({
          ...p,
          modelos: Array.isArray(p.modelos) ? p.modelos.filter(texto) : [],
          modelosAtivos: Array.isArray(p.modelosAtivos) ? p.modelosAtivos.filter(texto) : undefined,
          modelosManuais: Array.isArray(p.modelosManuais) ? p.modelosManuais.filter(texto) : undefined,
          detalhes: ehObjeto(p.detalhes) ? (p.detalhes as Record<string, DetalheModelo>) : undefined
        }))
      : []
    this.padrao = comoTexto(await this.armazenamento.get(CHAVE_PADRAO))
    for (const p of this.lista) {
      const chave = await this.cofre.get(segredo(p.id)).catch(() => null)
      if (chave) this.chaves.set(p.id, chave)
    }
    // Provedores de antes dos ícones: cada um ganha o seu, na ordem em que foram criados.
    let mudou = false
    for (const p of [...this.lista].sort((a, b) => (a.criadoEm ?? 0) - (b.criadoEm ?? 0))) {
      if (lerIcone(p.icone)) continue
      p.icone = iconeAutomatico(p, this.iconesDosOutros(p.id))
      mudou = true
    }
    this.carregado = true
    if (mudou) await this.salvar()
  }

  private iconesDosOutros(id: string): string[] {
    return this.lista.filter((x) => x.id !== id && x.icone).map((x) => x.icone as string)
  }

  private async salvar(): Promise<void> {
    await this.armazenamento.set(CHAVE_LISTA, this.lista)
    await this.armazenamento.set(CHAVE_PADRAO, this.padrao)
    if (this.carregado) this.aoMudar?.()
  }

  listar(): (Provedor & { temChave: boolean; padrao: boolean })[] {
    return this.lista.map((p) => ({ ...p, temChave: this.chaves.has(p.id), padrao: p.id === this.idPadrao() }))
  }

  idPadrao(): string {
    if (this.padrao && this.lista.some((p) => p.id === this.padrao && p.ativo)) return this.padrao
    return this.lista.find((p) => p.ativo)?.id ?? ''
  }

  obter(id: string): Provedor | undefined {
    return this.lista.find((p) => p.id === id)
  }

  /** Acha pelo id ou pelo nome (sem diferenciar maiúsculas). */
  achar(ref: string): Provedor | undefined {
    const r = ref.trim().toLowerCase()
    return (
      this.lista.find((p) => p.id.toLowerCase() === r) ??
      this.lista.find((p) => p.nome.toLowerCase() === r) ??
      this.lista.find((p) => p.presetId.toLowerCase() === r)
    )
  }

  pronto(id: string): ProvedorPronto {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    const preset = PRESETS.find((x) => x.id === p.presetId)
    const chave = this.chaves.get(id) ?? ''
    if (!chave && preset?.precisaChave) throw new Error(t('provedor.semChave', { nome: p.nome }))
    return { ...p, chave }
  }

  chaveEmMemoria(id: string): string {
    return this.chaves.get(id) ?? ''
  }

  /**
   * Resolve "provedor/modelo" (ou só o modelo) para o provedor e o modelo a usar. Sem nada, usa o
   * provedor padrão e o modelo padrão dele.
   */
  resolver(ref?: string): { provedor: ProvedorPronto; modelo: string } {
    if (!this.carregado) throw new Error(t('provedor.carregando'))
    const { provedor: nomeProv, modelo } = separarReferencia(ref ?? '')
    let p: Provedor | undefined
    if (nomeProv) p = this.achar(nomeProv)
    if (!p && modelo) p = this.lista.find((x) => x.ativo && x.modelos.includes(modelo))
    if (!p && nomeProv && !modelo) p = this.achar(nomeProv)
    if (!p) p = this.obter(this.idPadrao())
    if (!p) throw new Error(t('provedor.nenhum'))
    // "provedor/modelo" com provedor desconhecido: o texto inteiro pode ser um modelo do OpenRouter.
    const modeloFinal = (nomeProv && !this.achar(nomeProv) ? `${nomeProv}/${modelo}` : modelo) || p.modeloPadrao || modelosAtivos(p)[0] || p.modelos[0]
    if (!modeloFinal) throw new Error(t('provedor.semModelo', { nome: p.nome }))
    return { provedor: this.pronto(p.id), modelo: modeloFinal }
  }

  async adicionar(dados: {
    presetId: string
    nome?: string
    baseUrl?: string
    chave?: string
    modeloPadrao?: string
    modelos?: string[]
    protocolo?: Protocolo
    anthropicBaseUrl?: string
  }): Promise<Provedor> {
    const preset = PRESETS.find((p) => p.id === dados.presetId)
    if (!preset) throw new Error(t('provedor.presetDesconhecido'))
    const baseUrl = normalizarBaseUrl(dados.baseUrl?.trim() || preset.baseUrl)
    if (!baseUrl) throw new Error(t('provedor.urlObrigatoria'))
    const protocolo = preset.id.startsWith('custom-') ? (dados.protocolo ?? preset.protocolo) : preset.protocolo
    const chave = dados.chave?.trim() ?? ''
    if (preset.precisaChave && !chave) throw new Error(t('provedor.chaveObrigatoria'))
    const repetidos = this.lista.filter((p) => p.presetId === preset.id).length
    const modeloPadrao = dados.modeloPadrao?.trim() || undefined
    const p: Provedor = {
      id: novoId(preset.id),
      presetId: preset.id,
      nome: dados.nome?.trim() || (repetidos ? `${preset.nome} ${repetidos + 1}` : preset.nome),
      protocolo,
      baseUrl,
      anthropicBaseUrl: dados.anthropicBaseUrl ? normalizarBaseUrl(dados.anthropicBaseUrl) : protocolo === 'anthropic' ? baseUrl : preset.anthropicBaseUrl,
      // O modelo digitado no cadastro conta como adicionado à mão: fica mesmo que /models não o liste.
      modelos: juntarModelos(dados.modelos, preset.modelos, modeloPadrao ? [modeloPadrao] : []),
      modelosManuais: modeloPadrao ? [modeloPadrao] : undefined,
      modeloPadrao,
      ativo: true,
      criadoEm: Date.now()
    }
    p.icone = iconeAutomatico(p, this.iconesDosOutros(p.id))
    if (chave) {
      await this.cofre.set(segredo(p.id), chave)
      this.chaves.set(p.id, chave)
    }
    this.lista.push(p)
    if (!this.padrao) this.padrao = p.id
    await this.salvar()
    return p
  }

  async atualizar(
    id: string,
    mudancas: Partial<Pick<Provedor, 'nome' | 'baseUrl' | 'anthropicBaseUrl' | 'modeloPadrao' | 'ativo' | 'modelos' | 'detalhes' | 'teste' | 'noOrca'>> & { chave?: string }
  ): Promise<Provedor> {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    const identidade = `${p.nome}|${p.baseUrl}`
    if (mudancas.nome !== undefined && mudancas.nome.trim()) p.nome = mudancas.nome.trim()
    if (mudancas.baseUrl !== undefined) {
      const url = normalizarBaseUrl(mudancas.baseUrl)
      const antiga = p.baseUrl
      if (url) p.baseUrl = url
      // Provedor no formato Anthropic: o endereço Anthropic acompanha a URL base.
      if (p.protocolo === 'anthropic' && (!p.anthropicBaseUrl || p.anthropicBaseUrl === antiga)) p.anthropicBaseUrl = p.baseUrl
    }
    // Outro nome ou endereço pode ser outra marca (ou outra inicial), a menos que a pessoa tenha escolhido.
    if (!p.iconeManual && `${p.nome}|${p.baseUrl}` !== identidade) p.icone = iconeAutomatico(p, this.iconesDosOutros(p.id))
    if (mudancas.anthropicBaseUrl !== undefined)
      p.anthropicBaseUrl = mudancas.anthropicBaseUrl ? normalizarBaseUrl(mudancas.anthropicBaseUrl) : p.protocolo === 'anthropic' ? p.baseUrl : undefined
    if (mudancas.ativo !== undefined) p.ativo = mudancas.ativo
    if (mudancas.noOrca !== undefined) p.noOrca = mudancas.noOrca
    if (mudancas.modelos !== undefined) {
      const ativosAntes = modelosAtivos(p)
      p.modelos = juntarModelos(mudancas.modelos, p.modelosManuais)
      // Escolha da pessoa: fica o que ainda existe. Sem escolha: a regra automática na lista nova.
      if (p.modelosEditados) p.modelosAtivos = ativosAntes.filter((m) => p.modelos.includes(m))
      else p.modelosAtivos = undefined
    }
    if (mudancas.detalhes !== undefined) p.detalhes = { ...p.detalhes, ...mudancas.detalhes }
    if (mudancas.modeloPadrao !== undefined) {
      p.modeloPadrao = mudancas.modeloPadrao.trim() || undefined
      // O padrão escolhido entra nos ativos (e na lista, se veio digitado).
      if (p.modeloPadrao) {
        if (!p.modelos.includes(p.modeloPadrao)) {
          p.modelosManuais = juntarModelos(p.modelosManuais, [p.modeloPadrao])
          p.modelos = juntarModelos(p.modelos, [p.modeloPadrao])
        }
        if (p.modelosAtivos && !p.modelosAtivos.includes(p.modeloPadrao)) p.modelosAtivos = [p.modeloPadrao, ...p.modelosAtivos]
      }
    }
    if (mudancas.teste !== undefined) p.teste = mudancas.teste
    if (mudancas.chave !== undefined) {
      const chave = mudancas.chave.trim()
      if (chave) {
        await this.cofre.set(segredo(id), chave)
        this.chaves.set(id, chave)
      } else {
        await this.cofre.delete(segredo(id))
        this.chaves.delete(id)
      }
    }
    await this.salvar()
    return p
  }

  /**
   * Os modelos que aparecem no Orca, nas missões e no Claude Code. O padrão segue os ativos: se ele
   * sai, o primeiro ativo vira o padrão.
   */
  async definirAtivos(id: string, ativos: string[]): Promise<Provedor> {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    const pedidos = new Set(ativos.map((m) => m.trim()).filter(Boolean))
    p.modelosAtivos = p.modelos.filter((m) => pedidos.has(m))
    p.modelosEditados = true
    if (p.modelosAtivos.length && (!p.modeloPadrao || !p.modelosAtivos.includes(p.modeloPadrao))) p.modeloPadrao = p.modelosAtivos[0]
    await this.salvar()
    return p
  }

  /** Um modelo pelo nome (o provedor pode não listá-lo em /models): entra já ativo. */
  async adicionarModelo(id: string, modelo: string): Promise<Provedor> {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    const m = modelo.trim()
    if (!m || /\s/.test(m) || m.length > 200) throw new Error(t('provedor.modeloInvalido'))
    const ativos = modelosAtivos(p)
    if (!p.modelos.includes(m)) p.modelosManuais = juntarModelos(p.modelosManuais, [m])
    p.modelos = juntarModelos(p.modelos, [m])
    p.modelosAtivos = ativos.includes(m) ? ativos : [...ativos, m]
    p.modelosEditados = true
    if (!p.modeloPadrao) p.modeloPadrao = m
    await this.salvar()
    return p
  }

  /** Tira um modelo adicionado à mão (os da rota /models voltam a cada busca: esses só se desmarcam). */
  async removerModelo(id: string, modelo: string): Promise<Provedor> {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    const ativos = modelosAtivos(p)
    p.modelosManuais = (p.modelosManuais ?? []).filter((x) => x !== modelo)
    p.modelos = p.modelos.filter((x) => x !== modelo)
    p.modelosAtivos = ativos.filter((x) => x !== modelo)
    p.modelosEditados = true
    if (p.modeloPadrao === modelo) p.modeloPadrao = p.modelosAtivos[0]
    await this.salvar()
    return p
  }

  /** O botão "Trocar ícone": o próximo do ciclo que nenhum outro provedor usa. */
  async trocarIcone(id: string): Promise<Provedor> {
    const p = this.obter(id)
    if (!p) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    p.icone = proximoIcone(p, p.icone, this.iconesDosOutros(p.id))
    p.iconeManual = true
    await this.salvar()
    return p
  }

  async remover(id: string): Promise<void> {
    if (!this.obter(id)) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    this.lista = this.lista.filter((p) => p.id !== id)
    this.chaves.delete(id)
    await this.cofre.delete(segredo(id)).catch(() => undefined)
    if (this.padrao === id) this.padrao = this.lista[0]?.id ?? ''
    await this.salvar()
  }

  async definirPadrao(id: string): Promise<void> {
    if (!this.obter(id)) throw new Error(t('provedor.naoEncontrado', { ref: id }))
    this.padrao = id
    await this.salvar()
  }
}
