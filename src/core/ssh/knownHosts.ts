// Verificação da chave do servidor pelo ~/.ssh/known_hosts, como o OpenSSH faz: aceita a chave
// conhecida, recusa uma chave diferente do mesmo tipo (possível ataque) e, num host novo, confia na
// primeira vez e grava a linha (o Orca e o ssh do sistema passam a reconhecer o host também).
import { createHash, createHmac } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { t } from '../../i18n'

export const KNOWN_HOSTS = path.join(os.homedir(), '.ssh', 'known_hosts')

type Entrada = { padroes: string[]; tipo: string; chave: string; revogada: boolean }

function nomeDoHost(host: string, porta: number): string {
  return porta === 22 ? host : `[${host}]:${porta}`
}

function casaPadrao(padrao: string, nome: string): boolean {
  if (padrao.startsWith('|1|')) {
    const [, , sal, hash] = padrao.split('|')
    if (!sal || !hash) return false
    try {
      const calculado = createHmac('sha1', Buffer.from(sal, 'base64')).update(nome).digest('base64')
      return calculado === hash
    } catch {
      return false
    }
  }
  if (padrao.includes('*') || padrao.includes('?')) {
    const re = new RegExp(`^${padrao.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i')
    return re.test(nome)
  }
  return padrao.toLowerCase() === nome.toLowerCase()
}

function analisar(texto: string): Entrada[] {
  const entradas: Entrada[] = []
  for (const linhaBruta of texto.split(/\r?\n/)) {
    const linha = linhaBruta.trim()
    if (!linha || linha.startsWith('#')) continue
    const partes = linha.split(/\s+/)
    let revogada = false
    if (partes[0].startsWith('@')) {
      if (partes[0] === '@revoked') revogada = true
      else continue // @cert-authority: fora do escopo
      partes.shift()
    }
    if (partes.length < 3) continue
    entradas.push({ padroes: partes[0].split(','), tipo: partes[1], chave: partes[2], revogada })
  }
  return entradas
}

function entradasDoHost(entradas: Entrada[], nome: string): Entrada[] {
  return entradas.filter((e) => {
    let casou = false
    for (const p of e.padroes) {
      if (p.startsWith('!')) {
        if (casaPadrao(p.slice(1), nome)) return false
      } else if (casaPadrao(p, nome)) casou = true
    }
    return casou
  })
}

export function tipoDoBlob(blob: Buffer): string {
  if (blob.length < 4) return ''
  const n = blob.readUInt32BE(0)
  return blob.subarray(4, 4 + n).toString('latin1')
}

export function impressaoDigital(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/** Algoritmos de chave do servidor que o ssh2 deve pedir, a partir dos tipos já conhecidos. */
export function algoritmosParaTipos(tipos: string[]): string[] {
  const lista: string[] = []
  for (const tipo of tipos) {
    if (tipo === 'ssh-rsa') lista.push('rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa')
    else if (tipo === 'ssh-ed25519' || tipo.startsWith('ecdsa-sha2-')) lista.push(tipo)
  }
  return [...new Set(lista)]
}

export type ResultadoVerificacao = { aceito: boolean; novo: boolean; impressao: string; motivo?: string }

export class VerificadorDeHost {
  private entradas: Entrada[] = []
  ultimo: ResultadoVerificacao | null = null

  constructor(
    private readonly host: string,
    private readonly porta: number,
    private readonly arquivo = KNOWN_HOSTS
  ) {}

  async carregar(): Promise<void> {
    try {
      this.entradas = analisar(await readFile(this.arquivo, 'utf8'))
    } catch {
      this.entradas = []
    }
  }

  /** Tipos de chave já registrados para este host (para o ssh2 negociar um deles). */
  tiposConhecidos(): string[] {
    const nome = nomeDoHost(this.host, this.porta)
    return [...new Set(entradasDoHost(this.entradas, nome).filter((e) => !e.revogada).map((e) => e.tipo))]
  }

  /** Função para `hostVerifier` do ssh2 (recebe o blob da chave, sem `hostHash`). */
  verificar = (blob: Buffer): boolean => {
    const nome = nomeDoHost(this.host, this.porta)
    const tipo = tipoDoBlob(blob)
    const base64 = blob.toString('base64')
    const impressao = impressaoDigital(blob)
    const doHost = entradasDoHost(this.entradas, nome)
    if (doHost.some((e) => e.revogada && e.chave === base64)) {
      this.ultimo = { aceito: false, novo: false, impressao, motivo: t('knownHosts.revogada') }
      return false
    }
    if (doHost.some((e) => !e.revogada && e.tipo === tipo && e.chave === base64)) {
      this.ultimo = { aceito: true, novo: false, impressao }
      return true
    }
    if (doHost.some((e) => !e.revogada && e.tipo === tipo)) {
      this.ultimo = {
        aceito: false,
        novo: false,
        impressao,
        motivo: t('knownHosts.mudou', { nome, impressao, arquivo: this.arquivo })
      }
      return false
    }
    this.ultimo = { aceito: true, novo: true, impressao }
    this.entradas.push({ padroes: [nome], tipo, chave: base64, revogada: false })
    void this.gravar(`${nome} ${tipo} ${base64}`)
    return true
  }

  private async gravar(linha: string): Promise<void> {
    try {
      await mkdir(path.dirname(this.arquivo), { recursive: true })
      let atual = ''
      try {
        atual = await readFile(this.arquivo, 'utf8')
      } catch {
        // arquivo novo
      }
      const prefixo = atual && !atual.endsWith('\n') ? '\n' : ''
      await appendFile(this.arquivo, `${prefixo}${linha}\n`)
    } catch {
      // known_hosts somente leitura: a conexão continua valendo nesta sessão
    }
  }
}
