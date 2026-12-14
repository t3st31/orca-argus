// Arquivos e comandos em qualquer host: este computador ou um servidor SSH. A cópia funciona entre
// quaisquer dois hosts: remoto→remoto passa um tar em fluxo pelo worker (os servidores não precisam
// se enxergar nem ter a chave um do outro), local↔remoto usa SFTP (nomes com acento e espaços sem
// problema) e dentro do mesmo host usa tar local do próprio servidor.
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SFTPWrapper, Stats } from './ssh2'
import { aspasRemotas, type ConexaoSsh, type ResultadoExec } from './conexoes'
import { emParalelo, erroCancelado, textoDoErro } from '../util'
import { t } from '../../i18n'

export type Lado = { tipo: 'local' } | { tipo: 'ssh'; conexao: ConexaoSsh }
export type TipoEntrada = 'pasta' | 'arquivo' | 'link' | 'outro'
export type EntradaPasta = { nome: string; caminho: string; tipo: TipoEntrada; tamanho: number; modificado: number }

const MAX_ENTRADAS = 2000
const S_IFMT = 0o170000

function tipoPorModo(modo: number): TipoEntrada {
  switch (modo & S_IFMT) {
    case 0o040000:
      return 'pasta'
    case 0o100000:
      return 'arquivo'
    case 0o120000:
      return 'link'
    default:
      return 'outro'
  }
}

export function caminhoLocal(caminho: string): string {
  const c = caminho.trim()
  if (!c || c === '~') return os.homedir()
  if (c.startsWith('~/') || c.startsWith('~\\')) return path.join(os.homedir(), c.slice(2))
  return path.resolve(c)
}

function sftpCall<T>(fazer: (cb: (erro: Error | null | undefined, valor?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fazer((erro, valor) => (erro ? reject(erro) : resolve(valor as T))))
}

async function pastaInicialRemota(sftp: SFTPWrapper): Promise<string> {
  return sftpCall<string>((cb) => sftp.realpath('.', cb))
}

export async function caminhoRemoto(sftp: SFTPWrapper, caminho: string): Promise<string> {
  const c = caminho.trim()
  if (!c || c === '~' || c === '.') return pastaInicialRemota(sftp)
  if (c.startsWith('~/')) return path.posix.join(await pastaInicialRemota(sftp), c.slice(2))
  if (!c.startsWith('/')) return path.posix.join(await pastaInicialRemota(sftp), c)
  return path.posix.normalize(c)
}

function ordenar(lista: EntradaPasta[]): EntradaPasta[] {
  return lista.sort((a, b) =>
    a.tipo === 'pasta' && b.tipo !== 'pasta' ? -1 : b.tipo === 'pasta' && a.tipo !== 'pasta' ? 1 : a.nome.localeCompare(b.nome)
  )
}

export async function listar(lado: Lado, caminho: string): Promise<{ caminho: string; entradas: EntradaPasta[]; truncado: boolean }> {
  if (lado.tipo === 'local') {
    const dir = caminhoLocal(caminho)
    const itens = await readdir(dir, { withFileTypes: true })
    const entradas: EntradaPasta[] = []
    for (const item of itens.slice(0, MAX_ENTRADAS)) {
      const completo = path.join(dir, item.name)
      let tamanho = 0
      let modificado = 0
      try {
        const s = await lstat(completo)
        tamanho = s.size
        modificado = s.mtimeMs
      } catch {
        // sem permissão: mostra mesmo assim
      }
      entradas.push({
        nome: item.name,
        caminho: completo,
        tipo: item.isDirectory() ? 'pasta' : item.isFile() ? 'arquivo' : item.isSymbolicLink() ? 'link' : 'outro',
        tamanho,
        modificado
      })
    }
    return { caminho: dir, entradas: ordenar(entradas), truncado: itens.length > MAX_ENTRADAS }
  }
  const sftp = await lado.conexao.sftp()
  const dir = await caminhoRemoto(sftp, caminho)
  const itens = await sftpCall<{ filename: string; attrs: Stats }[]>((cb) => sftp.readdir(dir, cb as never))
  const entradas = itens.slice(0, MAX_ENTRADAS).map((i) => ({
    nome: i.filename,
    caminho: path.posix.join(dir, i.filename),
    tipo: tipoPorModo(i.attrs.mode),
    tamanho: i.attrs.size,
    modificado: i.attrs.mtime * 1000
  }))
  return { caminho: dir, entradas: ordenar(entradas), truncado: itens.length > MAX_ENTRADAS }
}

function pareceBinario(buf: Buffer): boolean {
  const amostra = buf.subarray(0, 8192)
  return amostra.includes(0)
}

export type ConteudoLido = { caminho: string; tamanho: number; truncado: boolean; binario: boolean; texto?: string; base64?: string }

export async function lerArquivo(lado: Lado, caminho: string, maxBytes = 1024 * 1024): Promise<ConteudoLido> {
  let dados: Buffer
  let tamanho: number
  let final: string
  if (lado.tipo === 'local') {
    final = caminhoLocal(caminho)
    const s = await stat(final)
    if (!s.isFile()) throw new Error(t('arq.naoEhArquivo', { caminho: final }))
    tamanho = s.size
    const fd = await import('node:fs/promises').then((m) => m.open(final, 'r'))
    try {
      const buf = Buffer.alloc(Math.min(maxBytes, s.size))
      const { bytesRead } = await fd.read(buf, 0, buf.length, 0)
      dados = buf.subarray(0, bytesRead)
    } finally {
      await fd.close()
    }
  } else {
    const sftp = await lado.conexao.sftp()
    final = await caminhoRemoto(sftp, caminho)
    const s = await sftpCall<Stats>((cb) => sftp.stat(final, cb as never))
    if (tipoPorModo(s.mode) !== 'arquivo') throw new Error(t('arq.naoEhArquivo', { caminho: final }))
    tamanho = s.size
    const partes: Buffer[] = []
    let lidos = 0
    await new Promise<void>((resolve, reject) => {
      const leitor = sftp.createReadStream(final, { start: 0, end: Math.max(0, Math.min(maxBytes, s.size) - 1) })
      leitor.on('data', (d: Buffer) => {
        partes.push(d)
        lidos += d.length
      })
      leitor.on('error', reject)
      leitor.on('end', () => resolve())
      leitor.on('close', () => resolve())
    })
    dados = Buffer.concat(partes, lidos).subarray(0, maxBytes)
    if (s.size === 0) dados = Buffer.alloc(0)
  }
  const binario = pareceBinario(dados)
  return {
    caminho: final,
    tamanho,
    truncado: tamanho > dados.length,
    binario,
    ...(binario ? { base64: dados.toString('base64') } : { texto: dados.toString('utf8') })
  }
}

async function mkdirpRemoto(sftp: SFTPWrapper, dir: string): Promise<void> {
  try {
    const s = await sftpCall<Stats>((cb) => sftp.stat(dir, cb as never))
    if (tipoPorModo(s.mode) !== 'pasta') throw new Error(t('arq.naoEhPasta', { caminho: dir }))
    return
  } catch (erro) {
    if (/não é uma pasta/.test(textoDoErro(erro))) throw erro
  }
  const pai = path.posix.dirname(dir)
  if (pai && pai !== dir) await mkdirpRemoto(sftp, pai)
  await sftpCall<void>((cb) => sftp.mkdir(dir, cb as never)).catch(async (erro) => {
    // Corrida com outro mkdir: aceita se agora existe.
    const s = await sftpCall<Stats>((cb) => sftp.stat(dir, cb as never)).catch(() => null)
    if (!s || tipoPorModo(s.mode) !== 'pasta') throw erro
  })
}

export async function escreverArquivo(
  lado: Lado,
  caminho: string,
  conteudo: string,
  opcoes: { base64?: boolean; acrescentar?: boolean } = {}
): Promise<{ caminho: string; bytes: number }> {
  const dados = opcoes.base64 ? Buffer.from(conteudo, 'base64') : Buffer.from(conteudo, 'utf8')
  if (lado.tipo === 'local') {
    const final = caminhoLocal(caminho)
    await mkdir(path.dirname(final), { recursive: true })
    await writeFile(final, dados, { flag: opcoes.acrescentar ? 'a' : 'w' })
    return { caminho: final, bytes: dados.length }
  }
  const sftp = await lado.conexao.sftp()
  const final = await caminhoRemoto(sftp, caminho)
  await mkdirpRemoto(sftp, path.posix.dirname(final))
  await new Promise<void>((resolve, reject) => {
    const escritor = sftp.createWriteStream(final, { flags: opcoes.acrescentar ? 'a' : 'w' })
    escritor.on('error', reject)
    escritor.on('close', () => resolve())
    escritor.end(dados)
  })
  return { caminho: final, bytes: dados.length }
}

export async function executar(lado: Lado, comando: string, opcoes: { timeoutMs?: number; signal?: AbortSignal; pasta?: string } = {}): Promise<ResultadoExec> {
  if (lado.tipo === 'ssh') {
    const cmd = opcoes.pasta ? `cd ${aspasRemotas(opcoes.pasta)} && ${comando}` : comando
    return lado.conexao.exec(cmd, { timeoutMs: opcoes.timeoutMs, signal: opcoes.signal })
  }
  const windows = process.platform === 'win32'
  const programa = windows ? 'powershell.exe' : '/bin/sh'
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', comando] : ['-c', comando]
  return new Promise((resolve, reject) => {
    const filho = spawn(programa, args, {
      cwd: opcoes.pasta ? caminhoLocal(opcoes.pasta) : os.homedir(),
      windowsHide: true,
      signal: opcoes.signal
    })
    const max = 512 * 1024
    let stdout = ''
    let stderr = ''
    let truncado = false
    const timer = setTimeout(() => {
      truncado = true
      filho.kill()
    }, opcoes.timeoutMs ?? 120_000)
    filho.stdout.on('data', (d: Buffer) => (stdout.length < max ? (stdout += d.toString('utf8')) : (truncado = true)))
    filho.stderr.on('data', (d: Buffer) => (stderr.length < max ? (stderr += d.toString('utf8')) : (truncado = true)))
    filho.on('error', (erro) => {
      clearTimeout(timer)
      reject(erro)
    })
    filho.on('close', (codigo, sinal) => {
      clearTimeout(timer)
      resolve({ codigo, sinal: sinal ?? undefined, stdout, stderr, truncado })
    })
  })
}

// ---------- Cópia entre hosts ----------

export type Ponta = { lado: Lado; caminho: string }
export type Progresso = { bytes: number; arquivos: number; atual?: string }
export type OpcoesCopia = { ignorar?: string[]; aoProgresso?: (p: Progresso) => void; signal?: AbortSignal }
export type ResultadoCopia = { destinoFinal: string; bytes: number; arquivos: number; duracaoMs: number; aviso?: string }

const IGNORAR_PADRAO: string[] = []

function deveIgnorar(nome: string, ignorar: string[]): boolean {
  return ignorar.some((p) => (p.includes('*') ? new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(nome) : p === nome))
}

class Contador extends Transform {
  bytes = 0
  constructor(private readonly aoContar: (n: number) => void) {
    super()
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (erro?: Error | null, dados?: Buffer) => void): void {
    this.bytes += chunk.length
    this.aoContar(chunk.length)
    cb(null, chunk)
  }
}

function avisador(opcoes: OpcoesCopia): { somar: (bytes: number, arquivos?: number, atual?: string) => void; estado: Progresso } {
  const estado: Progresso = { bytes: 0, arquivos: 0 }
  let ultimo = 0
  return {
    estado,
    somar(bytes, arquivos = 0, atual) {
      estado.bytes += bytes
      estado.arquivos += arquivos
      if (atual) estado.atual = atual
      const agora = Date.now()
      if (agora - ultimo > 250) {
        ultimo = agora
        opcoes.aoProgresso?.({ ...estado })
      }
    }
  }
}

function nomeBase(lado: Lado, caminho: string): string {
  const limpo = caminho.replace(/[\\/]+$/, '')
  return lado.tipo === 'local' ? path.basename(caminhoLocal(limpo)) : path.posix.basename(limpo)
}

function exclusoesTar(ignorar: string[]): string {
  return ignorar.map((p) => ` --exclude=${aspasRemotas(p)}`).join('')
}

function esperarCanal(canal: import('./ssh2').ClientChannel, nome: string): Promise<{ codigo: number | null; stderr: string }> {
  return new Promise((resolve) => {
    let stderr = ''
    canal.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 16_000) stderr += d.toString('utf8')
    })
    canal.on('close', (codigo: number | null) => resolve({ codigo: codigo ?? null, stderr: stderr ? `${nome}: ${stderr.trim()}` : '' }))
  })
}

async function copiarLocalParaLocal(origem: string, destino: string, opcoes: OpcoesCopia): Promise<ResultadoCopia> {
  const inicio = Date.now()
  const src = caminhoLocal(origem)
  const final = path.join(caminhoLocal(destino), path.basename(src))
  const ignorar = opcoes.ignorar ?? IGNORAR_PADRAO
  const av = avisador(opcoes)
  await mkdir(path.dirname(final), { recursive: true })
  await cp(src, final, {
    recursive: true,
    force: true,
    filter: async (arquivo) => {
      if (opcoes.signal?.aborted) throw erroCancelado()
      if (deveIgnorar(path.basename(arquivo), ignorar)) return false
      const s = await lstat(arquivo).catch(() => null)
      if (s?.isFile()) av.somar(s.size, 1, arquivo)
      return true
    }
  })
  return { destinoFinal: final, bytes: av.estado.bytes, arquivos: av.estado.arquivos, duracaoMs: Date.now() - inicio }
}

async function copiarNoMesmoHost(conexao: ConexaoSsh, origem: string, destino: string, opcoes: OpcoesCopia): Promise<ResultadoCopia> {
  const inicio = Date.now()
  const sftp = await conexao.sftp()
  const src = await caminhoRemoto(sftp, origem)
  const dst = await caminhoRemoto(sftp, destino)
  const pai = path.posix.dirname(src)
  const nome = path.posix.basename(src)
  const ign = exclusoesTar(opcoes.ignorar ?? IGNORAR_PADRAO)
  const cmd = `mkdir -p ${aspasRemotas(dst)} && tar -C ${aspasRemotas(pai)}${ign} -cf - ${aspasRemotas(nome)} | tar -C ${aspasRemotas(dst)} -xf -`
  const r = await conexao.exec(cmd, { timeoutMs: 6 * 60 * 60_000, signal: opcoes.signal })
  if (r.codigo !== 0) throw new Error(t('arq.copiaFalhouCodigo', { codigo: r.codigo, detalhe: r.stderr.trim() || r.stdout.trim() }))
  return { destinoFinal: path.posix.join(dst, nome), bytes: 0, arquivos: 0, duracaoMs: Date.now() - inicio }
}

async function copiarRemotoParaRemoto(a: ConexaoSsh, origem: string, b: ConexaoSsh, destino: string, opcoes: OpcoesCopia): Promise<ResultadoCopia> {
  const inicio = Date.now()
  const sftpA = await a.sftp()
  const sftpB = await b.sftp()
  const src = await caminhoRemoto(sftpA, origem)
  const dst = await caminhoRemoto(sftpB, destino)
  await sftpCall<Stats>((cb) => sftpA.stat(src, cb as never))
  const pai = path.posix.dirname(src)
  const nome = path.posix.basename(src)
  const ign = exclusoesTar(opcoes.ignorar ?? IGNORAR_PADRAO)
  const av = avisador(opcoes)
  const saida = await a.canal(`tar -C ${aspasRemotas(pai)}${ign} -cf - ${aspasRemotas(nome)}`)
  const entrada = await b.canal(`mkdir -p ${aspasRemotas(dst)} && tar -C ${aspasRemotas(dst)} -xf -`)
  // O ssh2 só fecha um canal depois que a saída dele foi lida: a do tar que extrai é descartada
  // (sem isso a cópia nunca terminava). O tar que empacota não lê nada: o stdin dele fecha já.
  entrada.on('data', () => undefined)
  saida.end()
  const fimA = esperarCanal(saida, a.destino.nome)
  const fimB = esperarCanal(entrada, b.destino.nome)
  const aoAbortar = (): void => {
    saida.close()
    entrada.close()
  }
  opcoes.signal?.addEventListener('abort', aoAbortar, { once: true })
  try {
    await pipeline(saida, new Contador((n) => av.somar(n)), entrada)
  } catch (erro) {
    if (opcoes.signal?.aborted) throw erroCancelado()
    throw erro
  } finally {
    opcoes.signal?.removeEventListener('abort', aoAbortar)
  }
  const [ra, rb] = await Promise.all([fimA, fimB])
  if (ra.codigo !== 0 || rb.codigo !== 0) {
    throw new Error(t('arq.copiaFalhouAmbos', { a: ra.codigo, b: rb.codigo, detalhe: [ra.stderr, rb.stderr].filter(Boolean).join(' | ') }))
  }
  return { destinoFinal: path.posix.join(dst, nome), bytes: av.estado.bytes, arquivos: 0, duracaoMs: Date.now() - inicio }
}

type ItemArvore = { relativo: string; tipo: TipoEntrada; tamanho: number; modo: number; mtime: number }

async function arvoreLocal(raiz: string, ignorar: string[]): Promise<ItemArvore[]> {
  const s = await stat(raiz)
  if (s.isFile()) return [{ relativo: '', tipo: 'arquivo', tamanho: s.size, modo: s.mode, mtime: s.mtimeMs }]
  const lista: ItemArvore[] = [{ relativo: '', tipo: 'pasta', tamanho: 0, modo: s.mode, mtime: s.mtimeMs }]
  const visitar = async (relativo: string): Promise<void> => {
    const itens = await readdir(path.join(raiz, relativo), { withFileTypes: true })
    for (const item of itens) {
      if (deveIgnorar(item.name, ignorar)) continue
      const rel = relativo ? `${relativo}/${item.name}` : item.name
      if (item.isDirectory()) {
        const st = await stat(path.join(raiz, rel))
        lista.push({ relativo: rel, tipo: 'pasta', tamanho: 0, modo: st.mode, mtime: st.mtimeMs })
        await visitar(rel)
      } else if (item.isFile()) {
        const st = await stat(path.join(raiz, rel))
        lista.push({ relativo: rel, tipo: 'arquivo', tamanho: st.size, modo: st.mode, mtime: st.mtimeMs })
      }
      // links e especiais ficam de fora (o SFTP não recria links do Windows)
    }
  }
  await visitar('')
  return lista
}

async function arvoreRemota(sftp: SFTPWrapper, raiz: string, ignorar: string[]): Promise<ItemArvore[]> {
  const s = await sftpCall<Stats>((cb) => sftp.stat(raiz, cb as never))
  if (tipoPorModo(s.mode) === 'arquivo') return [{ relativo: '', tipo: 'arquivo', tamanho: s.size, modo: s.mode, mtime: s.mtime * 1000 }]
  const lista: ItemArvore[] = [{ relativo: '', tipo: 'pasta', tamanho: 0, modo: s.mode, mtime: s.mtime * 1000 }]
  const visitar = async (relativo: string): Promise<void> => {
    const itens = await sftpCall<{ filename: string; attrs: Stats }[]>((cb) => sftp.readdir(relativo ? `${raiz}/${relativo}` : raiz, cb as never))
    for (const item of itens) {
      if (deveIgnorar(item.filename, ignorar)) continue
      const rel = relativo ? `${relativo}/${item.filename}` : item.filename
      const tipo = tipoPorModo(item.attrs.mode)
      if (tipo === 'pasta') {
        lista.push({ relativo: rel, tipo, tamanho: 0, modo: item.attrs.mode, mtime: item.attrs.mtime * 1000 })
        await visitar(rel)
      } else if (tipo === 'arquivo') {
        lista.push({ relativo: rel, tipo, tamanho: item.attrs.size, modo: item.attrs.mode, mtime: item.attrs.mtime * 1000 })
      }
    }
  }
  await visitar('')
  return lista
}

async function copiarLocalParaRemoto(origem: string, b: ConexaoSsh, destino: string, opcoes: OpcoesCopia): Promise<ResultadoCopia> {
  const inicio = Date.now()
  const src = caminhoLocal(origem)
  const sftp = await b.sftp()
  const dst = await caminhoRemoto(sftp, destino)
  const raizRemota = path.posix.join(dst, path.basename(src))
  const itens = await arvoreLocal(src, opcoes.ignorar ?? IGNORAR_PADRAO)
  const av = avisador(opcoes)
  await mkdirpRemoto(sftp, dst)
  for (const item of itens.filter((i) => i.tipo === 'pasta')) {
    await mkdirpRemoto(sftp, item.relativo ? `${raizRemota}/${item.relativo}` : raizRemota)
  }
  await emParalelo(
    itens.filter((i) => i.tipo === 'arquivo'),
    4,
    async (item) => {
      if (opcoes.signal?.aborted) throw erroCancelado()
      const local = item.relativo ? path.join(src, ...item.relativo.split('/')) : src
      const remoto = item.relativo ? `${raizRemota}/${item.relativo}` : raizRemota
      await pipeline(
        createReadStream(local),
        new Contador((n) => av.somar(n)),
        sftp.createWriteStream(remoto, { mode: process.platform === 'win32' ? 0o644 : item.modo & 0o777 })
      )
      av.somar(0, 1, remoto)
    }
  )
  return { destinoFinal: raizRemota, bytes: av.estado.bytes, arquivos: av.estado.arquivos, duracaoMs: Date.now() - inicio }
}

async function copiarRemotoParaLocal(a: ConexaoSsh, origem: string, destino: string, opcoes: OpcoesCopia): Promise<ResultadoCopia> {
  const inicio = Date.now()
  const sftp = await a.sftp()
  const src = await caminhoRemoto(sftp, origem)
  const raizLocal = path.join(caminhoLocal(destino), path.posix.basename(src))
  const itens = await arvoreRemota(sftp, src, opcoes.ignorar ?? IGNORAR_PADRAO)
  const av = avisador(opcoes)
  for (const item of itens.filter((i) => i.tipo === 'pasta')) {
    await mkdir(item.relativo ? path.join(raizLocal, ...item.relativo.split('/')) : raizLocal, { recursive: true })
  }
  await mkdir(path.dirname(raizLocal), { recursive: true })
  await emParalelo(
    itens.filter((i) => i.tipo === 'arquivo'),
    4,
    async (item) => {
      if (opcoes.signal?.aborted) throw erroCancelado()
      const remoto = item.relativo ? `${src}/${item.relativo}` : src
      const local = item.relativo ? path.join(raizLocal, ...item.relativo.split('/')) : raizLocal
      await pipeline(sftp.createReadStream(remoto), new Contador((n) => av.somar(n)), createWriteStream(local))
      await utimes(local, new Date(), new Date(item.mtime)).catch(() => undefined)
      av.somar(0, 1, local)
    }
  )
  return { destinoFinal: raizLocal, bytes: av.estado.bytes, arquivos: av.estado.arquivos, duracaoMs: Date.now() - inicio }
}

/** Copia `origem` (arquivo ou pasta) PARA DENTRO da pasta `destino`, entre quaisquer hosts. */
export async function copiar(origem: Ponta, destino: Ponta, opcoes: OpcoesCopia = {}): Promise<ResultadoCopia> {
  if (!origem.caminho.trim()) throw new Error(t('arq.informeOrigem'))
  if (!destino.caminho.trim()) throw new Error(t('arq.informeDestino'))
  if (!nomeBase(origem.lado, origem.caminho)) throw new Error(t('arq.raiz'))
  const a = origem.lado
  const b = destino.lado
  if (a.tipo === 'local' && b.tipo === 'local') return copiarLocalParaLocal(origem.caminho, destino.caminho, opcoes)
  if (a.tipo === 'ssh' && b.tipo === 'ssh') {
    if (a.conexao === b.conexao) return copiarNoMesmoHost(a.conexao, origem.caminho, destino.caminho, opcoes)
    return copiarRemotoParaRemoto(a.conexao, origem.caminho, b.conexao, destino.caminho, opcoes)
  }
  if (a.tipo === 'local' && b.tipo === 'ssh') return copiarLocalParaRemoto(origem.caminho, b.conexao, destino.caminho, opcoes)
  if (a.tipo === 'ssh' && b.tipo === 'local') return copiarRemotoParaLocal(a.conexao, origem.caminho, destino.caminho, opcoes)
  throw new Error(t('arq.combinacao'))
}

export async function lerTextoLocal(caminho: string): Promise<string> {
  return readFile(caminhoLocal(caminho), 'utf8')
}
