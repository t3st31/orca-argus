// Chave SSH do usuário para "senha uma vez só": gera uma ed25519 no formato OpenSSH (o mesmo que o
// Orca e o OpenSSH leem), sem passphrase, ou reaproveita uma chave padrão já existente e sem senha.
// O Orca tenta sozinho ~/.ssh/id_ed25519 (e o que o ~/.ssh/config indicar) em toda conexão e
// reconexão, então depois que a parte pública está no authorized_keys do servidor ele não pede mais
// a senha nem deixa o host esperando login ao abrir.
import { execFile } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ssh2 } from './ssh2'
import { t } from '../../i18n'

export const PASTA_SSH = path.join(os.homedir(), '.ssh')
export const CHAVE_PADRAO = path.join(PASTA_SSH, 'id_ed25519')
export const CHAVE_DEDICADA = path.join(PASTA_SSH, 'argus_orca_ed25519')
const PADROES = ['id_ed25519', 'id_ecdsa', 'id_rsa']

export type ChaveUsuario = {
  /** Caminho do arquivo privado. */
  caminho: string
  /** Linha pública no formato authorized_keys. */
  publica: string
  /** Conteúdo privado (para o ssh2 do próprio plugin). */
  privada: Buffer
  /** Está num caminho que o OpenSSH/Orca tentam sem configuração. */
  padrao: boolean
  /** Foi criada agora. */
  criada: boolean
}

function stringSsh(dados: Buffer | string): Buffer {
  const corpo = typeof dados === 'string' ? Buffer.from(dados, 'utf8') : dados
  const tamanho = Buffer.alloc(4)
  tamanho.writeUInt32BE(corpo.length, 0)
  return Buffer.concat([tamanho, corpo])
}

function uint32(valor: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(valor >>> 0, 0)
  return b
}

/** Gera um par ed25519 e devolve o privado em PEM OpenSSH e a linha pública. */
export function gerarChaveEd25519(comentario: string): { privada: string; publica: string } {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = privateKey.export({ format: 'jwk' }) as { d?: string; x?: string }
  if (!jwk.d || !jwk.x) throw new Error(t('chaves.exportar'))
  const semente = Buffer.from(jwk.d, 'base64url')
  const publica = Buffer.from(jwk.x, 'base64url')
  const tipo = 'ssh-ed25519'
  const blobPublico = Buffer.concat([stringSsh(tipo), stringSsh(publica)])
  const verificacao = randomBytes(4).readUInt32BE(0)
  let privadaInterna = Buffer.concat([
    uint32(verificacao),
    uint32(verificacao),
    stringSsh(tipo),
    stringSsh(publica),
    stringSsh(Buffer.concat([semente, publica])),
    stringSsh(comentario)
  ])
  const preenchimento: number[] = []
  for (let i = 1; (privadaInterna.length + preenchimento.length) % 8 !== 0; i++) preenchimento.push(i)
  privadaInterna = Buffer.concat([privadaInterna, Buffer.from(preenchimento)])
  const corpo = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'latin1'),
    stringSsh('none'),
    stringSsh('none'),
    stringSsh(''),
    uint32(1),
    stringSsh(blobPublico),
    stringSsh(privadaInterna)
  ])
  const base64 = corpo.toString('base64').replace(/.{1,70}/g, '$&\n')
  return {
    privada: `-----BEGIN OPENSSH PRIVATE KEY-----\n${base64}-----END OPENSSH PRIVATE KEY-----\n`,
    publica: `${tipo} ${blobPublico.toString('base64')} ${comentario}`
  }
}

type Analise = { utilizavel: true; publica: string } | { utilizavel: false; motivo: string }

/** Lê uma chave privada e diz se dá para usar sem senha; devolve a linha pública. */
export function analisarChavePrivada(conteudo: Buffer, comentario = ''): Analise {
  const r = ssh2().utils.parseKey(conteudo)
  if (r instanceof Error) {
    return { utilizavel: false, motivo: /passphrase|encrypted|bad decrypt/i.test(r.message) ? 'protegida por senha' : r.message }
  }
  const chave = Array.isArray(r) ? r[0] : r
  if (!chave || typeof chave.isPrivateKey !== 'function' || !chave.isPrivateKey()) {
    return { utilizavel: false, motivo: t('chaves.naoPrivada') }
  }
  const blob = chave.getPublicSSH()
  return { utilizavel: true, publica: `${chave.type} ${Buffer.from(blob).toString('base64')}${comentario ? ` ${comentario}` : ''}` }
}

async function lerSeExiste(caminho: string): Promise<Buffer | null> {
  try {
    return await readFile(caminho)
  } catch {
    return null
  }
}

/** No Windows o OpenSSH recusa chave privada que outros usuários possam ler. */
function protegerNoWindows(caminho: string): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()
  const usuario = process.env.USERNAME || os.userInfo().username
  return new Promise((resolve) => {
    execFile(
      'icacls',
      [caminho, '/inheritance:r', '/grant:r', `${usuario}:F`, '/grant:r', '*S-1-5-18:F', '/grant:r', '*S-1-5-32-544:F'],
      { windowsHide: true, timeout: 15_000 },
      () => resolve()
    )
  })
}

async function gravarPar(caminho: string, comentario: string): Promise<ChaveUsuario> {
  await mkdir(PASTA_SSH, { recursive: true })
  const { privada, publica } = gerarChaveEd25519(comentario)
  await writeFile(caminho, privada, { mode: 0o600, flag: 'wx' })
  await writeFile(`${caminho}.pub`, `${publica}\n`, { mode: 0o644 })
  await chmod(caminho, 0o600).catch(() => undefined)
  await protegerNoWindows(caminho)
  return { caminho, publica, privada: Buffer.from(privada), padrao: caminho === CHAVE_PADRAO, criada: true }
}

/**
 * A chave que o plugin instala nos servidores. Ordem: uma chave padrão sem senha que já exista;
 * senão cria ~/.ssh/id_ed25519 (se o arquivo não existir); senão a dedicada do ARGUS (que o
 * ~/.ssh/config passa a indicar para cada host configurado).
 */
export async function garantirChaveUsuario(): Promise<ChaveUsuario> {
  const comentario = `argus-orca@${os.hostname()}`
  for (const nome of PADROES) {
    const caminho = path.join(PASTA_SSH, nome)
    const conteudo = await lerSeExiste(caminho)
    if (!conteudo) continue
    const analise = analisarChavePrivada(conteudo)
    if (analise.utilizavel) {
      const pub = (await lerSeExiste(`${caminho}.pub`))?.toString('utf8').trim()
      const publica = pub && pub.split(/\s+/)[1] === analise.publica.split(/\s+/)[1] ? pub : `${analise.publica} ${comentario}`
      return { caminho, publica, privada: conteudo, padrao: true, criada: false }
    }
  }
  const dedicada = await lerSeExiste(CHAVE_DEDICADA)
  if (dedicada) {
    const analise = analisarChavePrivada(dedicada, comentario)
    if (analise.utilizavel) {
      const pub = (await lerSeExiste(`${CHAVE_DEDICADA}.pub`))?.toString('utf8').trim()
      return { caminho: CHAVE_DEDICADA, publica: pub || analise.publica, privada: dedicada, padrao: false, criada: false }
    }
  }
  if (!existsSync(CHAVE_PADRAO)) return gravarPar(CHAVE_PADRAO, comentario)
  if (!dedicada) return gravarPar(CHAVE_DEDICADA, comentario)
  throw new Error(t('chaves.comSenha', { a: CHAVE_PADRAO, b: CHAVE_DEDICADA }))
}

/** Todas as chaves privadas sem senha que o plugin pode tentar ao conectar (padrões + dedicada). */
export async function chavesDisponiveis(): Promise<{ caminho: string; privada: Buffer }[]> {
  const lista: { caminho: string; privada: Buffer }[] = []
  for (const caminho of [...PADROES.map((n) => path.join(PASTA_SSH, n)), CHAVE_DEDICADA]) {
    const conteudo = await lerSeExiste(caminho)
    if (conteudo && analisarChavePrivada(conteudo).utilizavel) lista.push({ caminho, privada: conteudo })
  }
  return lista
}
