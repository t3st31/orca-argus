// Conexões SSH do próprio plugin (para transferir arquivos, rodar comandos e as ferramentas MCP).
// Entram por chave (as padrão, a dedicada do ARGUS e o agente SSH), com keepalive, e reconectam
// sozinhas quando "manter conectado" está ligado. Uma conexão por host, reaproveitada.
import { EventEmitter } from 'node:events'
import type { Client, ClientChannel, ConnectConfig, SFTPWrapper } from './ssh2'
import { ssh2 } from './ssh2'
import { chavesDisponiveis } from './chaves'
import { VerificadorDeHost, algoritmosParaTipos } from './knownHosts'
import { readFile } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import { dormir, textoDoErro } from '../util'
import { t } from '../../i18n'

export type DestinoSsh = {
  id: string
  nome: string
  host: string
  porta: number
  usuario: string
  /** Chave indicada pelo alvo do Orca ou pelo ~/.ssh/config. */
  identityFile?: string
}

export type EstadoConexao = 'desconectado' | 'conectando' | 'conectado' | 'reconectando' | 'sem-acesso' | 'erro'

export type ResultadoExec = { codigo: number | null; sinal?: string; stdout: string; stderr: string; truncado: boolean }

const ESPERAS_RECONEXAO = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000]
const OCIOSO_MS = 10 * 60_000

export function ehErroDeAutenticacao(erro: unknown): boolean {
  const msg = textoDoErro(erro)
  return (
    (erro as { level?: string })?.level === 'client-authentication' ||
    /All configured authentication methods failed|authentication|Permission denied/i.test(msg)
  )
}

/** Aspas simples para o shell POSIX do servidor, mantendo ~ e ~/ como a pasta do usuário. */
export function aspasRemotas(caminho: string): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
  if (caminho === '~') return '"$HOME"'
  if (caminho.startsWith('~/')) return `"$HOME"/${q(caminho.slice(2))}`
  return q(caminho)
}

export type AutenticacaoExtra = { senha?: string }

export class ConexaoSsh extends EventEmitter {
  estado: EstadoConexao = 'desconectado'
  erro?: string
  conectadoDesde?: number
  plataforma?: string
  impressaoHost?: string
  /** Mantém a sessão aberta e reconecta sozinho quando cai. */
  manter = false
  keepaliveMs = 15_000

  private cliente: Client | null = null
  private abrindo: Promise<Client> | null = null
  private sftpAberto: Promise<SFTPWrapper> | null = null
  private tentativa = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private ultimoUso = Date.now()
  private fechadoPeloUsuario = false
  /**
   * Senha digitada no "Só conectar": fica só na memória desta conexão, para entrar e reconectar
   * quando a conexão cai. Nunca é gravada nem vai para o log; some quando o servidor a recusa (para
   * não insistir com senha errada e cair num bloqueio tipo fail2ban) e ao desconectar.
   */
  private senhaSessao: string | null = null

  constructor(public destino: DestinoSsh) {
    super()
  }

  private mudar(estado: EstadoConexao, erro?: string): void {
    this.estado = estado
    this.erro = erro
    this.emit('estado', estado)
  }

  /** Entrou (ou vai reconectar) com a senha digitada, guardada só na memória. */
  get comSenha(): boolean {
    return !!this.senhaSessao
  }

  /**
   * "Só conectar": entra também com a senha (além das chaves) e a mantém na memória para as
   * reconexões desta sessão do Orca. Se já está conectado por chave, nem usa a senha.
   */
  async conectarComSenha(senha: string): Promise<Client> {
    if (this.abrindo) await this.abrindo.catch(() => undefined)
    if (this.cliente && this.estado === 'conectado') return this.cliente
    this.senhaSessao = senha
    return this.obterCliente()
  }

  esquecerSenha(): void {
    this.senhaSessao = null
  }

  /** Conecta (ou reaproveita). `extra.senha` abre uma sessão provisória (a do "configurar sem senha"). */
  async obterCliente(extra: AutenticacaoExtra = {}): Promise<Client> {
    this.ultimoUso = Date.now()
    if (this.cliente && this.estado === 'conectado' && !extra.senha) return this.cliente
    if (this.abrindo && !extra.senha) return this.abrindo
    const promessa = this.abrir(extra)
    if (!extra.senha) this.abrindo = promessa
    try {
      return await promessa
    } finally {
      if (this.abrindo === promessa) this.abrindo = null
    }
  }

  private async abrir(extra: AutenticacaoExtra): Promise<Client> {
    this.fechadoPeloUsuario = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const provisoria = !!extra.senha
    const senha = extra.senha || this.senhaSessao || ''
    if (!provisoria) this.mudar(this.estado === 'reconectando' ? 'reconectando' : 'conectando')
    const { Client: ClienteSsh } = ssh2()
    const cliente = new ClienteSsh()
    const verificador = new VerificadorDeHost(this.destino.host, this.destino.porta)
    await verificador.carregar()
    const metodos: unknown[] = []
    const vistos = new Set<string>()
    if (this.destino.identityFile) {
      try {
        const conteudo = await readFile(this.destino.identityFile.replace(/^~(?=[\\/])/, process.env.USERPROFILE ?? process.env.HOME ?? '~'))
        metodos.push({ type: 'publickey', username: this.destino.usuario, key: conteudo })
        vistos.add(this.destino.identityFile)
      } catch {
        // chave indicada não existe: segue com as outras
      }
    }
    for (const chave of await chavesDisponiveis()) {
      if (vistos.has(chave.caminho)) continue
      vistos.add(chave.caminho)
      metodos.push({ type: 'publickey', username: this.destino.usuario, key: chave.privada })
    }
    const agente = process.env.SSH_AUTH_SOCK
    if (agente) metodos.push({ type: 'agent', username: this.destino.usuario, agent: agente })
    if (senha) {
      metodos.push({ type: 'password', username: this.destino.usuario, password: senha })
      metodos.push({
        type: 'keyboard-interactive',
        username: this.destino.usuario,
        prompt: (_n: string, _i: string, _l: string, perguntas: unknown[], terminar: (r: string[]) => void) =>
          terminar(perguntas.map(() => senha))
      })
    }
    if (!metodos.length) metodos.push({ type: 'none', username: this.destino.usuario })

    const tipos = verificador.tiposConhecidos()
    const config: ConnectConfig = {
      host: this.destino.host,
      port: this.destino.porta,
      username: this.destino.usuario,
      readyTimeout: 25_000,
      keepaliveInterval: this.keepaliveMs,
      keepaliveCountMax: 4,
      hostVerifier: verificador.verificar as unknown as ConnectConfig['hostVerifier'],
      authHandler: metodos as unknown as ConnectConfig['authHandler'],
      ...(tipos.length ? { algorithms: { serverHostKey: algoritmosParaTipos(tipos) as never } } : {})
    }

    return new Promise<Client>((resolve, reject) => {
      let pronto = false
      cliente.once('ready', () => {
        pronto = true
        this.impressaoHost = verificador.ultimo?.impressao
        if (provisoria) {
          // Sessão provisória só para instalar a chave: não substitui a principal.
          resolve(cliente)
          return
        }
        this.cliente?.end()
        this.cliente = cliente
        this.sftpAberto = null
        this.tentativa = 0
        this.conectadoDesde = Date.now()
        this.mudar('conectado')
        // Quem pendura algo na sessão (o túnel do Pi) refaz a cada conexão nova.
        this.emit('pronto', cliente)
        resolve(cliente)
      })
      cliente.on('error', (erro: Error) => {
        if (!pronto) {
          const recusa = verificador.ultimo && !verificador.ultimo.aceito ? verificador.ultimo.motivo : undefined
          const final = recusa ? new Error(recusa) : erro
          if (!provisoria) {
            const negado = ehErroDeAutenticacao(erro)
            // Senha recusada: esquece, para as reconexões não insistirem com ela.
            if (negado && senha && this.senhaSessao === senha) this.senhaSessao = null
            this.mudar(negado ? 'sem-acesso' : 'erro', textoDoErro(final))
            this.agendarReconexao(final)
          }
          reject(final)
        }
      })
      cliente.on('close', () => {
        if (!pronto || provisoria || this.cliente !== cliente) return
        this.cliente = null
        this.sftpAberto = null
        this.conectadoDesde = undefined
        if (this.fechadoPeloUsuario) {
          this.mudar('desconectado')
          return
        }
        this.mudar(this.manter ? 'reconectando' : 'desconectado', this.manter ? t('conexao.caiu') : undefined)
        this.agendarReconexao(new Error(t('conexao.encerrada')))
      })
      try {
        cliente.connect(config)
      } catch (erro) {
        reject(erro)
      }
    })
  }

  private agendarReconexao(motivo: unknown): void {
    if (!this.manter || this.fechadoPeloUsuario || this.timer) return
    // Sem acesso por chave não adianta insistir: precisa do "configurar sem senha".
    if (ehErroDeAutenticacao(motivo)) return
    const espera = ESPERAS_RECONEXAO[Math.min(this.tentativa, ESPERAS_RECONEXAO.length - 1)]
    this.tentativa++
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.manter || this.fechadoPeloUsuario) return
      this.estado = 'reconectando'
      this.obterCliente().catch(() => undefined)
    }, espera)
  }

  /** Liga/desliga o "manter conectado"; ao ligar, conecta já. */
  definirManter(manter: boolean): void {
    this.manter = manter
    if (manter && this.estado !== 'conectado') this.obterCliente().catch(() => undefined)
    if (!manter && this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Fecha a sessão quando ninguém usa há um tempo e ela não precisa ficar aberta. */
  fecharSeOcioso(): void {
    if (!this.manter && this.cliente && Date.now() - this.ultimoUso > OCIOSO_MS) this.fechar()
  }

  /** Fecha a sessão. `esquecerSenha`: o usuário desconectou, então a senha digitada some também. */
  fechar(esquecerSenha = false): void {
    if (esquecerSenha) this.senhaSessao = null
    this.fechadoPeloUsuario = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const c = this.cliente
    this.cliente = null
    this.sftpAberto = null
    this.conectadoDesde = undefined
    c?.end()
    this.mudar('desconectado')
  }

  async sftp(): Promise<SFTPWrapper> {
    const cliente = await this.obterCliente()
    if (!this.sftpAberto) {
      this.sftpAberto = new Promise<SFTPWrapper>((resolve, reject) => {
        cliente.sftp((erro, sftp) => {
          if (erro) {
            this.sftpAberto = null
            reject(erro)
            return
          }
          sftp.on('close', () => {
            this.sftpAberto = null
          })
          resolve(sftp)
        })
      })
    }
    return this.sftpAberto
  }

  /** A sessão aberta agora (sem conectar). */
  get clienteAberto(): Client | null {
    return this.estado === 'conectado' ? this.cliente : null
  }

  /** Marca a sessão como em uso (o túnel do Pi conta como uso). */
  usar(): void {
    this.ultimoUso = Date.now()
  }

  /**
   * Roda um comando e entrega a saída (stdout e stderr juntos) linha a linha, até ele terminar.
   * O tempo-limite e o cancelamento fecham o canal; quem roda algo longo deve também parar o
   * processo do outro lado (o sshd não repassa sinais em todo servidor).
   */
  async fluxo(
    comando: string,
    aoLinha: (linha: string) => void,
    opcoes: { sinal?: AbortSignal; limiteMs: number; entrada?: string }
  ): Promise<{ codigo: number | null; motivo?: 'tempo' | 'cancelado' }> {
    if (opcoes.sinal?.aborted) return { codigo: null, motivo: 'cancelado' }
    const canal = await this.canal(comando)
    return new Promise((resolve) => {
      let resto = ''
      let motivo: 'tempo' | 'cancelado' | undefined
      const saida = new StringDecoder('utf8')
      const erros = new StringDecoder('utf8')
      const ler = (decodificador: StringDecoder) => (pedaco: Buffer): void => {
        this.ultimoUso = Date.now()
        resto += decodificador.write(pedaco)
        const partes = resto.split('\n')
        resto = partes.pop() ?? ''
        for (const p of partes) aoLinha(p)
      }
      const fechar = (porque: 'tempo' | 'cancelado'): void => {
        motivo ??= porque
        try {
          canal.signal('TERM')
        } catch {
          // nem todo servidor aceita sinal
        }
        canal.close()
      }
      const relogio = setTimeout(() => fechar('tempo'), opcoes.limiteMs)
      const aoCancelar = (): void => fechar('cancelado')
      opcoes.sinal?.addEventListener('abort', aoCancelar, { once: true })
      canal.on('data', ler(saida))
      canal.stderr.on('data', ler(erros))
      canal.on('close', (codigo: number | null) => {
        clearTimeout(relogio)
        opcoes.sinal?.removeEventListener('abort', aoCancelar)
        resto += saida.end() + erros.end()
        if (resto) aoLinha(resto)
        resolve({ codigo: typeof codigo === 'number' ? codigo : null, ...(motivo ? { motivo } : {}) })
      })
      if (opcoes.entrada !== undefined) canal.end(opcoes.entrada)
      else canal.end()
    })
  }

  /** Abre um canal de comando (para fluxos, como tar). */
  async canal(comando: string): Promise<ClientChannel> {
    const cliente = await this.obterCliente()
    this.ultimoUso = Date.now()
    return new Promise((resolve, reject) => {
      cliente.exec(comando, (erro, canal) => (erro ? reject(erro) : resolve(canal)))
    })
  }

  async exec(
    comando: string,
    opcoes: { entrada?: string | Buffer; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal; cliente?: Client } = {}
  ): Promise<ResultadoExec> {
    const cliente = opcoes.cliente ?? (await this.obterCliente())
    this.ultimoUso = Date.now()
    const max = opcoes.maxBytes ?? 512 * 1024
    return new Promise((resolve, reject) => {
      cliente.exec(comando, (erro, canal) => {
        if (erro) {
          reject(erro)
          return
        }
        // Bytes, decodificados no fim: um caractere de vários bytes pode chegar partido em dois pedaços.
        const saida: Buffer[] = []
        const erros: Buffer[] = []
        let tamSaida = 0
        let tamErros = 0
        let truncado = false
        let acabou = false
        const timer = setTimeout(() => {
          truncado = true
          try {
            canal.signal('KILL')
          } catch {
            // nem todo servidor aceita sinal
          }
          canal.close()
        }, opcoes.timeoutMs ?? 120_000)
        const aoAbortar = (): void => {
          try {
            canal.signal('KILL')
          } catch {
            // idem
          }
          canal.close()
        }
        opcoes.signal?.addEventListener('abort', aoAbortar, { once: true })
        canal.on('data', (d: Buffer) => {
          if (tamSaida < max) {
            saida.push(d)
            tamSaida += d.length
          } else truncado = true
        })
        canal.stderr.on('data', (d: Buffer) => {
          if (tamErros < max) {
            erros.push(d)
            tamErros += d.length
          } else truncado = true
        })
        canal.on('close', (codigo: number | null, sinal?: string) => {
          if (acabou) return
          acabou = true
          clearTimeout(timer)
          opcoes.signal?.removeEventListener('abort', aoAbortar)
          if (tamSaida > max || tamErros > max) truncado = true
          const stdout = Buffer.concat(saida).subarray(0, max).toString('utf8')
          const stderr = Buffer.concat(erros).subarray(0, max).toString('utf8')
          resolve({ codigo: codigo ?? null, sinal: sinal || undefined, stdout, stderr, truncado })
        })
        if (opcoes.entrada !== undefined) canal.end(opcoes.entrada)
        else canal.end()
      })
    })
  }

  /** linux, darwin, freebsd… ou windows (quando `uname` não existe). */
  async detectarPlataforma(): Promise<string> {
    if (this.plataforma) return this.plataforma
    const r = await this.exec('uname -s', { timeoutMs: 15_000 }).catch(() => null)
    const saida = r?.stdout.trim().toLowerCase() ?? ''
    this.plataforma = r && r.codigo === 0 && saida ? saida : 'windows'
    return this.plataforma
  }
}

/** Testa a entrada por chave numa conexão nova e separada (não mexe na principal). */
export async function testarAcessoPorChave(destino: DestinoSsh): Promise<{ ok: boolean; erro?: string }> {
  const teste = new ConexaoSsh(destino)
  try {
    const r = await teste.exec('echo ARGUS_OK', { timeoutMs: 20_000 })
    return r.stdout.includes('ARGUS_OK') ? { ok: true } : { ok: false, erro: r.stderr || t('conexao.respostaInesperada') }
  } catch (erro) {
    return { ok: false, erro: textoDoErro(erro) }
  } finally {
    teste.fechar()
    await dormir(10)
  }
}
