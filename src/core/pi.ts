// Os provedores do ARGUS na lista de modelos do Orca. O seletor de modelos do Orca é dele (um
// plugin não acrescenta agentes), mas o agente Pi lê ~/.pi/agent/models.json e o Orca mostra os
// modelos que o Pi oferece. Aqui o plugin escreve lá um provedor "argus-orca-<id>" por provedor
// ativo, só com os modelos ativos, apontando para a ponte local do plugin (127.0.0.1): a chave de
// verdade fica no cofre do Orca e o arquivo leva só um token derivado, que não serve fora desta
// máquina nem sem o plugin rodando. O resto do arquivo (de você, do ARGUS IDE…) fica como está.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { modelosAtivos, type DetalheModelo, type Provedor } from './provedores'
import { textoDoErro } from './util'

export const PREFIXO_PI = 'argus-orca-'

export function pastaDoPi(env: NodeJS.ProcessEnv = process.env): string {
  const propria = env.PI_CODING_AGENT_DIR?.trim()
  return propria ? path.resolve(propria) : path.join(os.homedir(), '.pi', 'agent')
}

type ModeloPi = { id: string; name: string; reasoning: boolean; input: ('text' | 'image')[]; contextWindow: number; maxTokens: number }
export type ProvedorPi = { name: string; baseUrl: string; api: 'openai-completions' | 'anthropic-messages'; apiKey: string; compat?: Record<string, unknown>; models: ModeloPi[] }

const RACIOCINIO =
  /(?:^|[^a-z0-9])(?:o[1-9](?:-|$)|gpt-(?:5|6|oss)|reason|think|r1(?:[^0-9]|$)|qwq|deepseek|claude|gemini-(?:2\.5|[3-9])|grok-[3-9]|glm-(?:4\.[5-9]|[5-9])|kimi-k[2-9]|minimax-m|magistral|qwen[3-9]|seed-oss|hermes-4|phi-4-reasoning|nemotron)/i
const IMAGEM =
  /(?:vision|(?:^|[^a-z])vl(?:[^a-z]|$)|gpt-4o|gpt-4\.1|gpt-(?:5|6)|(?:^|[^a-z0-9])o[34](?:-|$)|claude|gemini|gemma-3|llava|pixtral|llama-4|glm-4(?:\.\d+)?v|grok-4|kimi-k2\.5|mistral-(?:medium|small)-3|step-3)/i

/** O que o Pi precisa saber de cada modelo (detalhes da rota /models; senão, pelo nome). */
export function modeloParaPi(nomeProvedor: string, modelo: string, d: DetalheModelo | undefined): ModeloPi {
  const contexto = d?.contexto && d.contexto >= 1024 ? d.contexto : 128_000
  const saida = Math.max(1024, Math.min(d?.saidaMax ?? 16_384, Math.floor(contexto / 2)))
  return {
    id: modelo,
    name: `${nomeProvedor} · ${modelo}`,
    reasoning: d?.raciocinio ?? RACIOCINIO.test(modelo),
    input: (d?.imagem ?? IMAGEM.test(modelo)) ? ['text', 'image'] : ['text'],
    contextWindow: contexto,
    maxTokens: saida
  }
}

/**
 * O Pi decide vários campos do pedido pelo endereço do provedor; como aqui o endereço é a ponte
 * local, o que ele deduziria do endereço real vai escrito (o resto a ponte ajusta ao repassar).
 */
export function compatDoProvedor(p: Pick<Provedor, 'baseUrl' | 'protocolo' | 'anthropicBaseUrl'>): Record<string, unknown> {
  if (p.protocolo === 'anthropic') {
    const oficial = /(^|\/\/)api\.anthropic\.com/i.test(p.anthropicBaseUrl ?? p.baseUrl)
    return oficial ? {} : { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false }
  }
  const u = p.baseUrl.toLowerCase()
  if (/\/\/api\.openai\.com/.test(u)) return { supportsDeveloperRole: true, supportsStore: true, maxTokensField: 'max_completion_tokens', promptCacheKeyMode: 'enabled' }
  const c: Record<string, unknown> = { supportsDeveloperRole: false, supportsStore: false, maxTokensField: 'max_tokens', supportsLongCacheRetention: false }
  if (/deepseek/.test(u)) Object.assign(c, { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true })
  else if (/openrouter\.ai/.test(u)) Object.assign(c, { thinkingFormat: 'openrouter', sendSessionAffinityHeaders: true, sessionAffinityFormat: 'openrouter' })
  else if (/(?:^|[./])z\.ai|bigmodel\.cn/.test(u)) Object.assign(c, { thinkingFormat: 'zai', supportsReasoningEffort: false })
  else if (/together\.(?:xyz|ai)/.test(u)) Object.assign(c, { thinkingFormat: 'together', supportsReasoningEffort: false })
  else if (/moonshot|(?:^|[./])x\.ai|nvidia\.com|cloudflare|chutes\.ai/.test(u)) c.supportsReasoningEffort = false
  return c
}

export type OpcoesPi = {
  /** http://127.0.0.1:<porta> da ponte. */
  ponte: string
  /** O token que a ponte aceita para este provedor. */
  token: (provedorId: string) => string
}

/** Os provedores que vão para o Pi: ativos, com "Mostrar no Orca" e ao menos um modelo ativo. */
export function provedoresParaPi(lista: Provedor[], opcoes: OpcoesPi): Record<string, ProvedorPi> {
  const saida: Record<string, ProvedorPi> = {}
  for (const p of lista) {
    if (!p.ativo || p.noOrca === false) continue
    const modelos = modelosAtivos(p)
    if (!modelos.length) continue
    const anthropic = p.protocolo === 'anthropic'
    const id = encodeURIComponent(p.id)
    const entrada: ProvedorPi = {
      name: `ARGUS · ${p.nome}`,
      baseUrl: anthropic ? `${opcoes.ponte}/a/${id}` : `${opcoes.ponte}/o/${id}/v1`,
      api: anthropic ? 'anthropic-messages' : 'openai-completions',
      apiKey: opcoes.token(p.id),
      models: modelos.map((m) => modeloParaPi(p.nome, m, p.detalhes?.[m]))
    }
    const compat = compatDoProvedor(p)
    if (Object.keys(compat).length) entrada.compat = compat
    saida[`${PREFIXO_PI}${p.id}`] = entrada
  }
  return saida
}

export type EstadoPi = { arquivo: string; existe: boolean; provedores: number; modelos: number; mudou: boolean; erro?: string; em: number }

export type MinhaEntrada = (chave: string, entrada: unknown) => boolean

/** O models.json com as entradas do ARGUS no lugar: `novo` só quando precisa escrever. */
export type Mescla = { novo?: string; existe: boolean; erro?: string }

/**
 * Junta as entradas "argus-orca-*" desejadas ao models.json que já existe (o do PC ou o de um
 * servidor). Só mexe nas entradas que são deste plugin (`minha`): tira as que não valem mais e põe
 * as novas; o resto fica igual. Um arquivo que não é JSON válido não é tocado.
 */
export function mesclarModelsJson(original: string | null, desejados: Record<string, ProvedorPi>, minha: MinhaEntrada, arquivo: string): Mescla {
  let raiz: Record<string, unknown> = {}
  if (original !== null && original.trim()) {
    try {
      const lido = JSON.parse(original.replace(/^﻿/, '')) as unknown
      if (!lido || typeof lido !== 'object' || Array.isArray(lido)) throw new Error('not an object')
      raiz = lido as Record<string, unknown>
    } catch (erro) {
      return { existe: true, erro: `${arquivo}: ${textoDoErro(erro)}` }
    }
  }
  const antes = raiz.providers
  if (antes !== undefined && (!antes || typeof antes !== 'object' || Array.isArray(antes))) return { existe: original !== null, erro: `${arquivo}: "providers" is not an object` }
  const provedores: Record<string, unknown> = {}
  for (const [chave, valor] of Object.entries((antes as Record<string, unknown>) ?? {})) {
    if (chave.startsWith(PREFIXO_PI) && !(chave in desejados) && minha(chave, valor)) continue
    provedores[chave] = chave in desejados ? desejados[chave] : valor
  }
  for (const [chave, valor] of Object.entries(desejados)) if (!(chave in provedores)) provedores[chave] = valor
  // Igual ao que já está (mesmo que formatado de outro jeito): não reescreve, para o Orca não
  // reconsultar o Pi à toa.
  if (original !== null && JSON.stringify(provedores) === JSON.stringify(antes ?? {})) return { existe: true }
  // Nada do ARGUS para escrever e nada nosso para tirar: não cria o arquivo à toa.
  if (original === null && !Object.keys(desejados).length) return { existe: false }
  return { existe: original !== null, novo: `${JSON.stringify({ ...raiz, providers: provedores }, null, 2)}\n` }
}

/** Provedores e modelos que um conjunto de entradas leva. */
export function contarPi(desejados: Record<string, ProvedorPi>): { provedores: number; modelos: number } {
  return { provedores: Object.keys(desejados).length, modelos: Object.values(desejados).reduce((n, p) => n + p.models.length, 0) }
}

/**
 * Escreve os provedores do ARGUS no models.json do Pi deste computador (ver `mesclarModelsJson`).
 * Antes da primeira escrita guarda uma cópia.
 */
export async function sincronizarPi(
  desejados: Record<string, ProvedorPi>,
  opcoes: { pasta?: string; minha: MinhaEntrada; criarPasta?: boolean }
): Promise<EstadoPi> {
  const pasta = opcoes.pasta ?? pastaDoPi()
  const arquivo = path.join(pasta, 'models.json')
  const estado = (extra: Partial<EstadoPi>): EstadoPi => ({ arquivo, existe: false, ...contarPi(desejados), mudou: false, em: Date.now(), ...extra })
  let original: string | null = null
  try {
    original = await fs.readFile(arquivo, 'utf8')
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code !== 'ENOENT') return estado({ erro: textoDoErro(erro) })
  }
  const mescla = mesclarModelsJson(original, desejados, opcoes.minha, arquivo)
  if (mescla.erro || mescla.novo === undefined) return estado({ existe: mescla.existe, ...(mescla.erro ? { erro: mescla.erro } : {}) })
  const novo = mescla.novo
  // Pi ainda não instalado (ou não confirmado): não cria a pasta dele; quando ele aparecer, escreve.
  if (original === null && opcoes.criarPasta === false) {
    try {
      await fs.access(pasta)
    } catch {
      return estado({})
    }
  }
  try {
    await fs.mkdir(pasta, { recursive: true })
    if (original !== null) {
      const copia = `${arquivo}.argus-orca.bak`
      // Uma cópia só, da primeira vez (pode ter chaves suas: só você lê).
      await fs.writeFile(copia, original, { flag: 'wx', mode: 0o600 }).catch(() => undefined)
    }
    await escreverAtomico(arquivo, novo)
  } catch (erro) {
    return estado({ existe: original !== null, erro: textoDoErro(erro) })
  }
  return estado({ existe: true, mudou: true })
}

async function escreverAtomico(arquivo: string, texto: string): Promise<void> {
  const temp = `${arquivo}.${process.pid}.${Date.now().toString(36)}.tmp`
  let modo = 0o600
  try {
    modo = (await fs.stat(arquivo)).mode & 0o777
  } catch {
    // arquivo novo
  }
  await fs.writeFile(temp, texto, { mode: modo })
  // No Windows a troca falha enquanto outro processo lê o arquivo: tenta de novo e, no fim, escreve direto.
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    try {
      await fs.rename(temp, arquivo)
      return
    } catch {
      await new Promise((r) => setTimeout(r, 120 * (tentativa + 1)))
    }
  }
  await fs.writeFile(arquivo, texto)
  await fs.rm(temp, { force: true }).catch(() => undefined)
}
