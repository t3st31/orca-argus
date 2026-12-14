// Túnel reverso pela conexão SSH do plugin: uma porta no 127.0.0.1 do servidor que leva a uma
// porta deste computador. É por ele que o Pi de um servidor fala com a ponte local do ARGUS: as
// chaves dos provedores não saem daqui. Refeito a cada reconexão; quando a porta preferida ainda
// está presa pela sessão que caiu, espera um pouco e, se não soltar, usa a próxima.
import { EventEmitter } from 'node:events'
import net from 'node:net'
import type { Client, ClientChannel } from './ssh2'
import type { ConexaoSsh, EstadoConexao } from './conexoes'
import { dormir, textoDoErro } from '../util'

export type EstadoTunel = { ativo: boolean; porta?: number; erro?: string; conexoes: number }

type Detalhes = { destIP: string; destPort: number; srcIP: string; srcPort: number }

const ENDERECO = '127.0.0.1'

/** Pede ao servidor que ouça em 127.0.0.1:<porta> e mande as conexões para esta sessão. */
function pedirPorta(cliente: Client, porta: number): Promise<{ ok: true; porta: number } | { ok: false; erro: string }> {
  return new Promise((resolve) => {
    try {
      cliente.forwardIn(ENDERECO, porta, (erro?: Error, real?: number) => (erro ? resolve({ ok: false, erro: textoDoErro(erro) }) : resolve({ ok: true, porta: real || porta })))
    } catch (erro) {
      resolve({ ok: false, erro: textoDoErro(erro) })
    }
  })
}

export class TunelReverso extends EventEmitter {
  estado: EstadoTunel = { ativo: false, conexoes: 0 }
  private ligado = false
  private cliente: Client | null = null
  private abrindo: Promise<void> | null = null
  private readonly abertas = new Set<{ destroy: () => void }>()

  constructor(
    private readonly conexao: ConexaoSsh,
    private readonly opcoes: {
      /** As portas do servidor, na ordem de preferência (a de antes primeiro). */
      portas: () => number[]
      /** A porta deste computador para onde vai cada conexão. */
      destino: () => number
      log: (mensagem: string) => void
      /** Tentativas na porta preferida antes de trocar (a sessão que caiu pode ainda segurá-la). */
      esperas?: number[]
    }
  ) {
    super()
  }

  private readonly aoPronto = (cliente: Client): void => {
    if (this.ligado) void this.abrirEm(cliente)
  }

  private readonly aoEstado = (estado: EstadoConexao): void => {
    if (estado === 'conectado' || !this.estado.ativo) return
    this.cliente = null
    this.mudar({ ativo: false, porta: this.estado.porta, conexoes: 0 })
  }

  private readonly aoConectarNoServidor = (detalhes: Detalhes, aceitar: () => ClientChannel, recusar: () => void): void => {
    if (!this.estado.ativo || detalhes.destPort !== this.estado.porta) return
    let canal: ClientChannel
    try {
      canal = aceitar()
    } catch {
      return
    }
    const socket = net.connect(this.opcoes.destino(), ENDERECO)
    const par = {
      destroy: () => {
        socket.destroy()
        try {
          canal.close()
        } catch {
          // já fechado
        }
      }
    }
    this.abertas.add(par)
    this.mudar({ ...this.estado, conexoes: this.estado.conexoes + 1 })
    this.conexao.usar()
    let fechado = false
    const fim = (): void => {
      if (fechado) return
      fechado = true
      this.abertas.delete(par)
      par.destroy()
      this.mudar({ ...this.estado, conexoes: Math.max(0, this.estado.conexoes - 1) })
    }
    socket.on('error', fim)
    socket.on('close', fim)
    canal.on('error', fim)
    canal.on('close', fim)
    canal.pipe(socket).pipe(canal)
    void recusar
  }

  private mudar(estado: EstadoTunel): void {
    this.estado = estado
    this.emit('mudou', estado)
  }

  /** Liga o túnel: abre já, se a sessão estiver aberta, e a cada reconexão. */
  async ligar(): Promise<EstadoTunel> {
    if (!this.ligado) {
      this.ligado = true
      this.conexao.on('pronto', this.aoPronto)
      this.conexao.on('estado', this.aoEstado)
    }
    const aberto = this.conexao.clienteAberto
    const cliente = aberto ?? (await this.conexao.obterCliente())
    if (this.cliente !== cliente || !this.estado.ativo) await this.abrirEm(cliente)
    return this.estado
  }

  private abrirEm(cliente: Client): Promise<void> {
    if (this.abrindo) return this.abrindo.then(() => (this.cliente === cliente && this.estado.ativo ? undefined : this.abrirEm(cliente)))
    const promessa = this.abrirAgora(cliente).finally(() => {
      if (this.abrindo === promessa) this.abrindo = null
    })
    this.abrindo = promessa
    return promessa
  }

  private async abrirAgora(cliente: Client): Promise<void> {
    if (!this.ligado) return
    const portas = [...new Set(this.opcoes.portas())].filter((p) => p > 0 && p < 65536)
    const esperas = this.opcoes.esperas ?? [3000, 6000]
    let ultimoErro = ''
    for (const [i, porta] of portas.entries()) {
      // A porta preferida pode estar presa pela sessão que acabou de cair: espera ela soltar.
      const tentativas = i === 0 ? esperas.length + 1 : 1
      for (let n = 0; n < tentativas; n++) {
        if (!this.ligado || this.conexao.clienteAberto !== cliente) return
        const r = await pedirPorta(cliente, porta)
        if (r.ok) {
          this.cliente = cliente
          cliente.removeListener('tcp connection', this.aoConectarNoServidor as never)
          cliente.on('tcp connection', this.aoConectarNoServidor as never)
          this.opcoes.log(`túnel: ${ENDERECO}:${r.porta} no servidor → ${ENDERECO}:${this.opcoes.destino()} aqui`)
          this.mudar({ ativo: true, porta: r.porta, conexoes: 0 })
          return
        }
        ultimoErro = r.erro
        if (n < tentativas - 1) await dormir(esperas[n])
      }
    }
    this.cliente = null
    this.opcoes.log(`túnel: ${ultimoErro || 'no port'}`)
    this.mudar({ ativo: false, conexoes: 0, erro: ultimoErro || 'no port' })
  }

  /** Fecha o túnel (as conexões abertas por ele também) e para de refazê-lo. */
  async desligar(): Promise<void> {
    this.ligado = false
    this.conexao.removeListener('pronto', this.aoPronto)
    this.conexao.removeListener('estado', this.aoEstado)
    for (const par of this.abertas) par.destroy()
    this.abertas.clear()
    const cliente = this.cliente
    const porta = this.estado.porta
    this.cliente = null
    if (cliente) {
      cliente.removeListener('tcp connection', this.aoConectarNoServidor as never)
      if (porta && this.estado.ativo) {
        await new Promise<void>((resolve) => {
          try {
            cliente.unforwardIn(ENDERECO, porta, () => resolve())
          } catch {
            resolve()
          }
          setTimeout(resolve, 3000)
        })
      }
    }
    this.mudar({ ativo: false, conexoes: 0 })
  }
}
