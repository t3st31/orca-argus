// Ajusta o ~/.ssh/config do usuário sem estragar o resto: acrescenta keepalive (o servidor e a rede
// não derrubam a sessão parada) e, quando a chave não é uma das padrão, o IdentityFile, dentro do
// bloco `Host` que o Orca resolve com `ssh -G`. Mantém CRLF/LF e guarda uma cópia antes de gravar.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const SSH_CONFIG = path.join(os.homedir(), '.ssh', 'config')

export type BlocoHost = {
  padroes: string[]
  /** Linha (0-based) do `Host`. */
  inicio: number
  /** Linha seguinte à última do bloco. */
  fim: number
  opcoes: Record<string, string>
}

export function lerBlocos(texto: string): BlocoHost[] {
  const linhas = texto.split(/\r?\n/)
  const blocos: BlocoHost[] = []
  let atual: BlocoHost | null = null
  linhas.forEach((linhaBruta, i) => {
    const linha = linhaBruta.trim()
    if (!linha || linha.startsWith('#')) return
    const m = /^(\S+)\s*(?:=\s*|\s+)(.*)$/.exec(linha)
    if (!m) return
    const chave = m[1].toLowerCase()
    const valor = m[2].trim()
    if (chave === 'host' || chave === 'match') {
      if (atual) {
        atual.fim = i
        blocos.push(atual)
      }
      atual = chave === 'host' ? { padroes: valor.split(/\s+/).filter(Boolean), inicio: i, fim: linhas.length, opcoes: {} } : null
      return
    }
    if (atual && !(chave in atual.opcoes)) atual.opcoes[chave] = valor.replace(/^"(.*)"$/, '$1')
  })
  if (atual) blocos.push(atual)
  return blocos
}

export type HostDoConfig = { alias: string; hostName: string; user?: string; port?: number; identityFile?: string }

/** Hosts concretos (sem curingas) do ~/.ssh/config, para oferecer no painel. */
export async function hostsDoSshConfig(): Promise<HostDoConfig[]> {
  let texto = ''
  try {
    texto = await readFile(SSH_CONFIG, 'utf8')
  } catch {
    return []
  }
  const lista: HostDoConfig[] = []
  for (const bloco of lerBlocos(texto)) {
    for (const alias of bloco.padroes) {
      if (/[*?!]/.test(alias)) continue
      lista.push({
        alias,
        hostName: bloco.opcoes.hostname || alias,
        user: bloco.opcoes.user,
        port: bloco.opcoes.port ? Number(bloco.opcoes.port) || undefined : undefined,
        identityFile: bloco.opcoes.identityfile
      })
    }
  }
  return lista
}

export type AjusteConfig = {
  alias: string
  hostName: string
  user?: string
  port?: number
  /** Só quando a chave não é uma padrão (~/.ssh/id_*). */
  identityFile?: string
  keepaliveSegundos?: number
}

function caminhoParaConfig(caminho: string): string {
  const home = os.homedir()
  const relativo = caminho.startsWith(home) ? `~${caminho.slice(home.length)}` : caminho
  const normal = relativo.replace(/\\/g, '/')
  return /\s/.test(normal) ? `"${normal}"` : normal
}

/** Devolve o novo texto do config (ou o mesmo, quando nada muda). Puro, para testar. */
export function ajustarTexto(texto: string, ajuste: AjusteConfig): string {
  const eol = texto.includes('\r\n') ? '\r\n' : '\n'
  const intervalo = Math.max(5, Math.min(120, Math.round(ajuste.keepaliveSegundos ?? 15)))
  const desejado: [string, string][] = [
    ['ServerAliveInterval', String(intervalo)],
    ['ServerAliveCountMax', '8'],
    ['TCPKeepAlive', 'yes']
  ]
  if (ajuste.identityFile) desejado.push(['IdentityFile', caminhoParaConfig(ajuste.identityFile)])

  const linhas = texto.length ? texto.split(/\r?\n/) : []
  const bloco = lerBlocos(texto).find((b) => b.padroes.length === 1 && b.padroes[0] === ajuste.alias)
  if (bloco) {
    const faltando = desejado.filter(([k, v]) => {
      const atual = bloco.opcoes[k.toLowerCase()]
      if (k === 'IdentityFile') return !atual || atual.replace(/\\/g, '/').replace(/^"|"$/g, '') !== v.replace(/^"|"$/g, '')
      return atual === undefined
    })
    if (!faltando.length) return texto
    // Indentação das linhas do bloco (ou dois espaços).
    const exemplo = linhas.slice(bloco.inicio + 1, bloco.fim).find((l) => l.trim() && !l.trim().startsWith('#'))
    const recuo = exemplo ? (/^\s*/.exec(exemplo)?.[0] ?? '  ') : '  '
    let fimUtil = bloco.fim
    while (fimUtil > bloco.inicio + 1 && !linhas[fimUtil - 1].trim()) fimUtil--
    const novas = [`${recuo}# ARGUS: keep the connection alive and sign in with a key`, ...faltando.map(([k, v]) => `${recuo}${k} ${v}`)]
    linhas.splice(fimUtil, 0, ...novas)
    return linhas.join(eol)
  }
  const corpo = [
    `Host ${ajuste.alias}`,
    `  HostName ${ajuste.hostName}`,
    ...(ajuste.user ? [`  User ${ajuste.user}`] : []),
    ...(ajuste.port && ajuste.port !== 22 ? [`  Port ${ajuste.port}`] : []),
    '  # ARGUS: keep the connection alive and sign in with a key',
    ...desejado.map(([k, v]) => `  ${k} ${v}`)
  ]
  // No ssh_config vale o primeiro valor encontrado: o bloco novo entra antes do primeiro "Host *"
  // (ou outro curinga), senão os padrões gerais dele ganhariam do keepalive e da chave.
  const curinga = lerBlocos(texto).find((b) => b.padroes.some((p) => /[*?]/.test(p)))
  if (curinga) {
    let antes = curinga.inicio
    while (antes > 0 && linhas[antes - 1].trim().startsWith('#')) antes--
    linhas.splice(antes, 0, ...corpo, '')
    return linhas.join(eol)
  }
  const base = texto.length && !/\r?\n$/.test(texto) ? `${texto}${eol}` : texto
  const separador = base.trim().length ? eol : ''
  return `${base}${separador}${corpo.join(eol)}${eol}`
}

/** Aplica o ajuste no ~/.ssh/config; devolve true quando o arquivo mudou. */
export async function ajustarSshConfig(ajuste: AjusteConfig): Promise<boolean> {
  let texto = ''
  let existia = true
  try {
    texto = await readFile(SSH_CONFIG, 'utf8')
  } catch {
    existia = false
  }
  const novo = ajustarTexto(texto, ajuste)
  if (novo === texto) return false
  await mkdir(path.dirname(SSH_CONFIG), { recursive: true })
  if (existia) await copyFile(SSH_CONFIG, `${SSH_CONFIG}.argus.bak`).catch(() => undefined)
  await writeFile(SSH_CONFIG, novo, 'utf8')
  return true
}
