// Utilitários sem dependência do Orca: ids, espera cancelável, cortes de texto e leitura tolerante
// de JSON vindo de modelos (que às vezes cercam o JSON com ``` ou texto).
import { randomBytes } from 'node:crypto'
import { t } from '../i18n'

export function novoId(prefixo: string): string {
  return `${prefixo}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
}

export function dormir(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(erroCancelado())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aoAbortar)
      resolve()
    }, ms)
    const aoAbortar = (): void => {
      clearTimeout(timer)
      reject(erroCancelado())
    }
    signal?.addEventListener('abort', aoAbortar, { once: true })
  })
}

export function erroCancelado(): Error {
  const erro = new Error(t('geral.cancelado'))
  ;(erro as Error & { code?: string }).code = 'cancelled'
  return erro
}

export function foiCancelado(erro: unknown): boolean {
  return (
    !!erro &&
    typeof erro === 'object' &&
    ((erro as { code?: string }).code === 'cancelled' || (erro as Error).name === 'AbortError')
  )
}

export function textoDoErro(erro: unknown): string {
  if (erro instanceof Error) return erro.message || erro.name
  if (typeof erro === 'string') return erro
  try {
    return JSON.stringify(erro)
  } catch {
    return String(erro)
  }
}

/** Corta texto longo preservando início e fim, para caber em limites de mensagens. */
export function cortar(texto: string, max: number): string {
  if (texto.length <= max) return texto
  const metade = Math.max(0, Math.floor((max - 40) / 2))
  return `${texto.slice(0, metade)}\n…[${texto.length - metade * 2} caracteres omitidos]…\n${texto.slice(-metade)}`
}

/** Corta só o final (mantém o começo). */
export function cortarFim(texto: string, max: number): string {
  return texto.length <= max ? texto : `${texto.slice(0, Math.max(0, max - 1))}…`
}

/**
 * Extrai o primeiro valor JSON de uma resposta de modelo: aceita blocos ```json, texto antes e
 * depois e vírgulas finais. Devolve undefined quando não há JSON legível.
 */
export function extrairJson(texto: string): unknown {
  const candidatos: string[] = []
  const cerca = /```(?:json|JSON)?\s*([\s\S]*?)```/g
  for (let m = cerca.exec(texto); m; m = cerca.exec(texto)) candidatos.push(m[1])
  candidatos.push(texto)
  for (const bruto of candidatos) {
    const trecho = primeiroBlocoBalanceado(bruto)
    if (!trecho) continue
    for (const tentativa of [trecho, trecho.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        return JSON.parse(tentativa)
      } catch {
        // tenta a próxima forma
      }
    }
  }
  return undefined
}

function primeiroBlocoBalanceado(texto: string): string | null {
  const inicio = texto.search(/[{[]/)
  if (inicio < 0) return null
  const abre = texto[inicio]
  const fecha = abre === '{' ? '}' : ']'
  let profundidade = 0
  let emTexto = false
  let escape = false
  for (let i = inicio; i < texto.length; i++) {
    const c = texto[i]
    if (emTexto) {
      if (escape) escape = false
      else if (c === '\\') escape = true
      else if (c === '"') emTexto = false
      continue
    }
    if (c === '"') emTexto = true
    else if (c === abre) profundidade++
    else if (c === fecha) {
      profundidade--
      if (profundidade === 0) return texto.slice(inicio, i + 1)
    }
  }
  return null
}

/** Executa tarefas com no máximo `limite` ao mesmo tempo, na ordem dada. */
export async function emParalelo<T, R>(
  itens: readonly T[],
  limite: number,
  fazer: (item: T, indice: number) => Promise<R>
): Promise<R[]> {
  const resultados: R[] = new Array(itens.length)
  let proximo = 0
  const trabalhadores = Array.from({ length: Math.max(1, Math.min(limite, itens.length)) }, async () => {
    while (proximo < itens.length) {
      const i = proximo++
      resultados[i] = await fazer(itens[i], i)
    }
  })
  await Promise.all(trabalhadores)
  return resultados
}

export function slug(texto: string, max = 40): string {
  const base = texto
    .normalize('NFD')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (base || 'tarefa').slice(0, max).replace(/-+$/g, '')
}

export function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return !!valor && typeof valor === 'object' && !Array.isArray(valor)
}

export function comoTexto(valor: unknown, padrao = ''): string {
  return typeof valor === 'string' ? valor : padrao
}

export function comoNumero(valor: unknown, padrao: number): number {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : padrao
}

export function formatarBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const unidades = ['KB', 'MB', 'GB', 'TB']
  let valor = bytes / 1024
  let i = 0
  while (valor >= 1024 && i < unidades.length - 1) {
    valor /= 1024
    i++
  }
  return `${valor.toFixed(valor >= 10 ? 0 : 1)} ${unidades[i]}`
}
