// Todos os hosts num lugar só: este computador, os servidores SSH cadastrados no Orca, os do
// ~/.ssh/config e os que você adicionar à mão. Daqui saem as conexões do plugin, o "senha uma vez
// só" (instala a chave no servidor usando a senha uma única vez) e a ligação direta entre dois
// servidores (um passa a entrar no outro por chave, para scp/rsync/ssh sem passar pelo PC).
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { ConexaoSsh, aspasRemotas, testarAcessoPorChave, type DestinoSsh, type EstadoConexao } from './conexoes'
import { lerAlvosOrca } from './alvosOrca'
import { ajustarSshConfig, hostsDoSshConfig, type HostDoConfig } from './sshConfig'
import { garantirChaveUsuario } from './chaves'
import type { Lado } from './arquivos'
import { listarHostsOrca } from '../orcaCli'
import { comoNumero, comoTexto, ehObjeto, novoId, slug, textoDoErro } from '../util'
import { t } from '../../i18n'
import type { Client } from './ssh2'

export type Armazenamento = { get(chave: string): Promise<unknown>; set(chave: string, valor: unknown): Promise<void> }

export type OrigemHost = 'local' | 'orca' | 'ssh-config' | 'manual'

export type HostInfo = {
  id: string
  nome: string
  origem: OrigemHost
  host?: string
  porta?: number
  usuario?: string
  /** Nome no ~/.ssh/config (o `configHost` do Orca). */
  alias?: string
  orcaId?: string
  /** Como o Orca vê o host agora (null quando o Orca não respondeu). */
  orcaConectado?: boolean | null
  /** O Orca marcou que este host pede senha (fica esperando login ao abrir). */
  orcaPedeSenha?: boolean
  /** "Reconectar ao iniciar" do Orca: desligado, o host fica desconectado até um clique. */
  orcaReconectaAoIniciar?: boolean
  estado: EstadoConexao | 'local'
  erro?: string
  manter: boolean
  conectadoDesde?: number
  /** Quando o "senha uma vez só" foi concluído neste host. */
  semSenhaEm?: number
  /** O plugin entrou com a senha digitada (guardada só na memória, até desconectar). */
  comSenha?: boolean
  plataforma?: string
  impressaoHost?: string
}

export type HostManual = { id: string; nome: string; host: string; porta: number; usuario: string; identityFile?: string }

type Registro = Omit<HostInfo, 'estado' | 'erro' | 'manter' | 'conectadoDesde' | 'semSenhaEm' | 'comSenha' | 'plataforma' | 'impressaoHost'> & {
  destino?: DestinoSsh
}

export type PassoConfiguracao = { passo: string; ok: boolean; detalhe?: string }

export type ResultadoSemSenha = {
  ok: boolean
  passos: PassoConfiguracao[]
  chave?: string
  /** O Orca ainda está com a sessão antiga: um clique em Reconectar e ele passa a usar a chave. */
  reconectarNoOrca: boolean
  erro?: string
}

export type ResultadoLigacao = { ok: boolean; passos: PassoConfiguracao[]; alias?: string; erro?: string }

const CHAVE_MANUAIS = 'hosts.manuais'
const CHAVE_MANTER = 'hosts.manter'
const CHAVE_SEM_SENHA = 'hosts.semSenha'

function chaveDeEndereco(usuario: string, host: string, porta: number): string {
  return `${usuario}@${host}:${porta}`.toLowerCase()
}

/** Instala a chave pública (vinda na variável CHAVE) no authorized_keys. Roda com `sh -s`. */
export function scriptInstalarChave(publica: string): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
  return [
    `CHAVE=${q(publica.trim())}`,
    'umask 077',
    `BLOB=$(printf '%s\\n' "$CHAVE" | awk '{print $2}')`,
    'D="$HOME/.ssh"; F="$D/authorized_keys"',
    'mkdir -p "$D" || { echo ARGUS_ERRO_PASTA; exit 4; }',
    'chmod 700 "$D" 2>/dev/null',
    '[ -f "$F" ] || : > "$F" || { echo ARGUS_ERRO_ARQUIVO; exit 5; }',
    'chmod 600 "$F" 2>/dev/null',
    'if grep -qF -- "$BLOB" "$F"; then echo ARGUS_CHAVE_JA_EXISTIA',
    'else',
    `  if [ -s "$F" ] && [ -n "$(tail -c 1 "$F")" ]; then printf '\\n' >> "$F"; fi`,
    `  printf '%s\\n' "$CHAVE" >> "$F" || { echo ARGUS_ERRO_ARQUIVO; exit 5; }`,
    '  echo ARGUS_CHAVE_INSTALADA',
    'fi',
    // O sshd recusa chaves quando a pasta do usuário aceita escrita de outros (StrictModes).
    'P=$(ls -ld "$HOME" 2>/dev/null | cut -c6,9)',
    'case "$P" in *w*) chmod go-w "$HOME" 2>/dev/null && echo ARGUS_HOME_AJUSTADA;; esac',
    'command -v restorecon >/dev/null 2>&1 && restorecon -R "$D" >/dev/null 2>&1',
    'exit 0',
    ''
  ].join('\n')
}

/** O mesmo para servidores Windows (OpenSSH do Windows), em PowerShell codificado. */
export function comandoInstalarChaveWindows(publica: string): string {
  const k = publica.trim().replace(/'/g, "''")
  const ps = [
    "$ErrorActionPreference='Stop'",
    `$k='${k}'`,
    '$blob=($k -split "\\s+")[1]',
    '$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    "if($adm){$f=Join-Path $env:ProgramData 'ssh\\administrators_authorized_keys'}else{$d=Join-Path $env:USERPROFILE '.ssh';New-Item -ItemType Directory -Force $d|Out-Null;$f=Join-Path $d 'authorized_keys'}",
    "$a=if(Test-Path $f){[IO.File]::ReadAllText($f)}else{''}",
    "if($a.Contains($blob)){'ARGUS_CHAVE_JA_EXISTIA'}else{if($a.Length -gt 0 -and -not $a.EndsWith(\"`n\")){$a+=\"`r`n\"};[IO.File]::WriteAllText($f,$a+$k+\"`r`n\",[Text.Encoding]::ASCII);'ARGUS_CHAVE_INSTALADA'}",
    "if($adm){icacls $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'|Out-Null}"
  ].join(';')
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`
}

/** Liga o keepalive do lado do servidor (precisa de sudo). Uma linha só: funciona em sh, bash, fish e csh. */
export function comandoKeepaliveServidor(segundos: number, comoRoot: boolean): string {
  const s = Math.max(10, Math.min(120, Math.round(segundos)))
  const corpo = [
    'F=/etc/ssh/sshd_config.d/00-argus-keepalive.conf',
    'C=/etc/ssh/sshd_config',
    // Sem "!" de propósito: o csh trataria como histórico.
    '{ [ -d /etc/ssh/sshd_config.d ] && grep -Eqi "^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config.d/" $C; } || { echo ARGUS_SEM_INCLUDE; exit 6; }',
    `printf "# ARGUS (Orca plugin): keep SSH sessions alive\\nClientAliveInterval ${s}\\nClientAliveCountMax 10\\nTCPKeepAlive yes\\n" > $F || exit 5`,
    'chmod 644 $F',
    'S=$(command -v sshd || echo /usr/sbin/sshd)',
    '$S -t 2>/tmp/argus-sshd-t.txt || { rm -f $F; echo ARGUS_CONFIG_INVALIDA; cat /tmp/argus-sshd-t.txt; exit 7; }',
    '(systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || service ssh reload 2>/dev/null || service sshd reload 2>/dev/null) && echo ARGUS_RECARREGADO || echo ARGUS_SEM_RELOAD',
    'echo ARGUS_KEEPALIVE_OK'
  ].join('; ')
  return comoRoot ? `sh -c '${corpo}'` : `sudo -S -p '' sh -c '${corpo}'`
}

/** Cria (se preciso) a chave de ligação no host de origem e devolve a pública. */
export function scriptChaveDeLigacao(): string {
  return [
    'umask 077',
    'mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"',
    'K="$HOME/.ssh/argus_link_ed25519"',
    'if [ ! -f "$K" ]; then',
    '  command -v ssh-keygen >/dev/null 2>&1 || { echo ARGUS_SEM_SSH_KEYGEN; exit 8; }',
    `  ssh-keygen -q -t ed25519 -N '' -C "argus-link@$(hostname 2>/dev/null || echo host)" -f "$K" </dev/null >/dev/null || exit 9`,
    'fi',
    '[ -f "$K.pub" ] || ssh-keygen -y -f "$K" > "$K.pub"',
    'echo ARGUS_PUB_INICIO',
    'cat "$K.pub"',
    'echo ARGUS_PUB_FIM',
    ''
  ].join('\n')
}

/** Escreve/atualiza o bloco Host do alias no ~/.ssh/config do host de origem (entre marcadores). */
export function scriptBlocoDeLigacao(alias: string, host: string, porta: number, usuario: string): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
  const bloco = [
    `# >>> argus ${alias}`,
    `Host ${alias}`,
    `  HostName ${host}`,
    `  User ${usuario}`,
    `  Port ${porta}`,
    '  IdentityFile ~/.ssh/argus_link_ed25519',
    '  IdentitiesOnly yes',
    '  StrictHostKeyChecking accept-new',
    '  ServerAliveInterval 15',
    '  ServerAliveCountMax 8',
    `# <<< argus ${alias}`
  ].join('\n')
  return [
    'umask 077',
    'C="$HOME/.ssh/config"',
    'touch "$C" && chmod 600 "$C"',
    `INI=${q(`# >>> argus ${alias}`)}`,
    `FIM=${q(`# <<< argus ${alias}`)}`,
    'T="$C.argus.tmp"',
    'awk -v ini="$INI" -v fim="$FIM" \'$0==ini{pular=1;next} $0==fim{pular=0;next} !pular{print}\' "$C" > "$T" || exit 10',
    `printf '%s\\n' ${q(bloco)} >> "$T"`,
    'mv "$T" "$C"',
    `ssh -o BatchMode=yes -o ConnectTimeout=12 ${alias} echo ARGUS_LIGADO 2>&1 | tail -n 3`,
    ''
  ].join('\n')
}

export class RegistroHosts extends EventEmitter {
  private registros = new Map<string, Registro>()
  private conexoes = new Map<string, ConexaoSsh>()
  private manter = new Set<string>()
  private semSenha: Record<string, number> = {}
  private manuais: HostManual[] = []
  private statusOrca = new Map<string, boolean>()
  private orcaRespondeu = false
  fonteOrca: { ok: boolean; motivo?: string } = { ok: false }
  private iniciado = false

  constructor(
    private readonly opcoes: {
      armazenamento: Armazenamento
      log: (mensagem: string) => void
      cliOrca: () => string
      keepaliveSegundos: () => number
    }
  ) {
    super()
  }

  async iniciar(): Promise<void> {
    if (this.iniciado) return
    this.iniciado = true
    const manuais = await this.opcoes.armazenamento.get(CHAVE_MANUAIS)
    this.manuais = Array.isArray(manuais) ? (manuais.filter(ehObjeto) as HostManual[]) : []
    const manter = await this.opcoes.armazenamento.get(CHAVE_MANTER)
    this.manter = new Set(Array.isArray(manter) ? manter.filter((x): x is string => typeof x === 'string') : [])
    const sem = await this.opcoes.armazenamento.get(CHAVE_SEM_SENHA)
    this.semSenha = ehObjeto(sem) ? (sem as Record<string, number>) : {}
    await this.atualizar()
    for (const id of this.manter) {
      if (this.registros.has(id) && id !== 'local') this.conexao(id).definirManter(true)
    }
  }

  /** Relê o Orca, o ~/.ssh/config e os manuais. */
  async atualizar(): Promise<void> {
    const novos = new Map<string, Registro>()
    const porEndereco = new Map<string, string>()
    novos.set('local', { id: 'local', nome: os.hostname() || 'local', origem: 'local' })

    const config = await hostsDoSshConfig().catch(() => [] as HostDoConfig[])
    const configPorAlias = new Map(config.map((c) => [c.alias.toLowerCase(), c]))

    const leitura = await lerAlvosOrca().catch((erro) => ({ alvos: [], fonte: 'indisponivel' as const, motivo: textoDoErro(erro) }))
    this.fonteOrca = { ok: leitura.fonte === 'orca', motivo: leitura.motivo }
    for (const alvo of leitura.alvos) {
      const cfg = configPorAlias.get((alvo.configHost ?? alvo.host).toLowerCase())
      const host = alvo.host || cfg?.hostName || alvo.configHost || ''
      if (!host) continue
      const usuario = alvo.username || cfg?.user || os.userInfo().username
      const porta = alvo.port || cfg?.port || 22
      const id = `orca:${alvo.id}`
      novos.set(id, {
        id,
        nome: alvo.label || host,
        origem: 'orca',
        host,
        porta,
        usuario,
        alias: alvo.configHost,
        orcaId: alvo.id,
        orcaPedeSenha: alvo.lastRequiredPassphrase === true,
        orcaReconectaAoIniciar: alvo.reconnectOnLaunch,
        destino: { id, nome: alvo.label || host, host, porta, usuario, identityFile: alvo.identityFile || cfg?.identityFile }
      })
      porEndereco.set(chaveDeEndereco(usuario, host, porta), id)
    }

    // Os hosts adicionados à mão vêm antes do ~/.ssh/config: o "senha uma vez só" grava um bloco lá
    // para o mesmo endereço, e o host não pode trocar de id (nem perder o "manter conectado") por isso.
    for (const m of this.manuais) {
      const endereco = chaveDeEndereco(m.usuario, m.host, m.porta)
      if (porEndereco.has(endereco)) continue
      novos.set(m.id, {
        id: m.id,
        nome: m.nome,
        origem: 'manual',
        host: m.host,
        porta: m.porta,
        usuario: m.usuario,
        destino: { id: m.id, nome: m.nome, host: m.host, porta: m.porta, usuario: m.usuario, identityFile: m.identityFile }
      })
      porEndereco.set(endereco, m.id)
    }

    for (const c of config) {
      const host = c.hostName
      const usuario = c.user || os.userInfo().username
      const porta = c.port || 22
      const endereco = chaveDeEndereco(usuario, host, porta)
      if (porEndereco.has(endereco)) continue
      const id = `cfg:${c.alias}`
      novos.set(id, {
        id,
        nome: c.alias,
        origem: 'ssh-config',
        host,
        porta,
        usuario,
        alias: c.alias,
        destino: { id, nome: c.alias, host, porta, usuario, identityFile: c.identityFile }
      })
      porEndereco.set(endereco, id)
    }

    // Conexões de hosts que sumiram são fechadas; as que continuam recebem o destino atualizado.
    for (const [id, conexao] of this.conexoes) {
      const reg = novos.get(id)
      if (!reg?.destino) {
        conexao.fechar()
        this.conexoes.delete(id)
      } else {
        conexao.destino = reg.destino
      }
    }
    this.registros = novos
    await this.atualizarStatusOrca()
    this.emit('mudou')
  }

  private async atualizarStatusOrca(): Promise<void> {
    try {
      const hosts = await listarHostsOrca(this.opcoes.cliOrca())
      this.statusOrca.clear()
      for (const h of hosts) {
        if (h.kind !== 'ssh') continue
        const alvoId = [h.id, h.selector].filter(Boolean).map((s) => String(s).replace(/^ssh:/, ''))[0]
        if (alvoId) this.statusOrca.set(alvoId, h.connected === true)
      }
      this.orcaRespondeu = true
    } catch (erro) {
      this.orcaRespondeu = false
      this.opcoes.log(`orca host list: ${textoDoErro(erro)}`)
    }
  }

  listar(): HostInfo[] {
    return [...this.registros.values()].map((r) => this.info(r))
  }

  obter(id: string): HostInfo | undefined {
    const r = this.registros.get(id)
    return r ? this.info(r) : undefined
  }

  private info(r: Registro): HostInfo {
    const { destino: _destino, ...base } = r
    if (r.origem === 'local') return { ...base, estado: 'local', manter: false, plataforma: process.platform }
    const c = this.conexoes.get(r.id)
    return {
      ...base,
      orcaConectado: r.orcaId ? (this.orcaRespondeu ? (this.statusOrca.get(r.orcaId) ?? false) : null) : undefined,
      estado: c?.estado ?? 'desconectado',
      erro: c?.erro,
      manter: this.manter.has(r.id),
      conectadoDesde: c?.conectadoDesde,
      semSenhaEm: this.semSenha[r.id],
      ...(c?.comSenha ? { comSenha: true } : {}),
      plataforma: c?.plataforma,
      impressaoHost: c?.impressaoHost
    }
  }

  /** Acha um host pelo id, nome, alias ou endereço (para as ferramentas MCP). */
  resolver(referencia: string): HostInfo {
    const ref = referencia.trim().toLowerCase()
    if (!ref || ['local', 'pc', 'localhost', 'this', 'este'].includes(ref)) return this.info(this.registros.get('local')!)
    const lista = [...this.registros.values()]
    const achado =
      lista.find((r) => r.id.toLowerCase() === ref) ??
      lista.find((r) => r.nome.toLowerCase() === ref) ??
      lista.find((r) => r.alias?.toLowerCase() === ref) ??
      lista.find((r) => r.host?.toLowerCase() === ref) ??
      lista.find((r) => r.usuario && r.host && `${r.usuario}@${r.host}`.toLowerCase() === ref) ??
      lista.find((r) => r.nome.toLowerCase().includes(ref))
    if (!achado) throw new Error(t('hosts.naoEncontrado', { ref: referencia }))
    return this.info(achado)
  }

  conexao(id: string): ConexaoSsh {
    const r = this.registros.get(id)
    if (!r) throw new Error(t('hosts.naoEncontrado', { ref: id }))
    if (!r.destino) throw new Error(t('hosts.ehLocal'))
    let c = this.conexoes.get(id)
    if (!c) {
      c = new ConexaoSsh(r.destino)
      c.keepaliveMs = Math.max(5, this.opcoes.keepaliveSegundos()) * 1000
      c.on('estado', (estado: EstadoConexao) => {
        this.opcoes.log(`host ${r.nome}: ${estado}${c?.erro ? ` (${c.erro})` : ''}`)
        this.emit('mudou')
      })
      this.conexoes.set(id, c)
    }
    return c
  }

  lado(id: string): Lado {
    if (id === 'local') return { tipo: 'local' }
    return { tipo: 'ssh', conexao: this.conexao(id) }
  }

  /**
   * Conecta o plugin a este host. Com `senha`, entra também por senha (o "Só conectar") e a guarda
   * só na memória, para reconectar se cair, até desconectar ou fechar o Orca.
   */
  async conectar(id: string, extra: { senha?: string } = {}): Promise<HostInfo> {
    const c = this.conexao(id)
    if (extra.senha) await c.conectarComSenha(extra.senha)
    else await c.obterCliente()
    await c.detectarPlataforma().catch(() => undefined)
    this.emit('mudou')
    return this.obter(id)!
  }

  desconectar(id: string): void {
    this.conexoes.get(id)?.fechar(true)
    this.emit('mudou')
  }

  async definirManter(id: string, manter: boolean): Promise<void> {
    if (id === 'local') return
    if (manter) this.manter.add(id)
    else this.manter.delete(id)
    await this.opcoes.armazenamento.set(CHAVE_MANTER, [...this.manter])
    this.conexao(id).definirManter(manter)
    this.emit('mudou')
  }

  async adicionarManual(dados: { nome?: string; host: string; porta?: number; usuario: string; identityFile?: string }): Promise<HostInfo> {
    const host = comoTexto(dados.host).trim()
    const usuario = comoTexto(dados.usuario).trim()
    if (!host || !usuario) throw new Error(t('hosts.faltaHostUsuario'))
    if (/\s/.test(host) || /\s/.test(usuario)) throw new Error(t('hosts.enderecoInvalido'))
    const porta = Math.round(comoNumero(dados.porta, 22))
    if (porta < 1 || porta > 65535) throw new Error(t('hosts.portaInvalida'))
    const m: HostManual = {
      id: novoId('man'),
      nome: comoTexto(dados.nome).trim() || `${usuario}@${host}`,
      host,
      porta,
      usuario,
      ...(dados.identityFile ? { identityFile: dados.identityFile } : {})
    }
    this.manuais.push(m)
    await this.opcoes.armazenamento.set(CHAVE_MANUAIS, this.manuais)
    await this.atualizar()
    return this.obter(m.id) ?? this.resolver(`${usuario}@${host}`)
  }

  async removerManual(id: string): Promise<void> {
    const antes = this.manuais.length
    this.manuais = this.manuais.filter((m) => m.id !== id)
    if (this.manuais.length === antes) throw new Error(t('hosts.soManuais'))
    await this.opcoes.armazenamento.set(CHAVE_MANUAIS, this.manuais)
    this.manter.delete(id)
    await this.opcoes.armazenamento.set(CHAVE_MANTER, [...this.manter])
    await this.atualizar()
  }

  /**
   * "Senha uma vez só": usa a senha numa sessão provisória para pôr a chave do PC no
   * authorized_keys do servidor, ajusta o ~/.ssh/config (keepalive e, se preciso, IdentityFile) e
   * confirma que a entrada por chave funciona. A senha não é guardada em lugar nenhum.
   */
  async configurarSemSenha(
    id: string,
    senha: string,
    opcoes: { keepaliveServidor?: boolean; senhaSudo?: string; aoPasso?: (p: PassoConfiguracao) => void } = {}
  ): Promise<ResultadoSemSenha> {
    const reg = this.registros.get(id)
    if (!reg?.destino) throw new Error(t('hosts.naoEncontrado', { ref: id }))
    const destino = reg.destino
    const passos: PassoConfiguracao[] = []
    const passo = (p: PassoConfiguracao): void => {
      passos.push(p)
      opcoes.aoPasso?.(p)
      this.opcoes.log(`sem-senha ${reg.nome}: ${p.passo} ${p.ok ? 'ok' : 'falhou'}${p.detalhe ? ` — ${p.detalhe}` : ''}`)
    }
    const falhar = (erro: string): ResultadoSemSenha => ({ ok: false, passos, reconectarNoOrca: false, erro })

    // 1. Chave do PC.
    let chave: Awaited<ReturnType<typeof garantirChaveUsuario>>
    try {
      chave = await garantirChaveUsuario()
      passo({ passo: chave.criada ? 'chaveCriada' : 'chaveReusada', ok: true, detalhe: chave.caminho })
    } catch (erro) {
      passo({ passo: 'chave', ok: false, detalhe: textoDoErro(erro) })
      return falhar(textoDoErro(erro))
    }

    // 2. Já entra por chave? Então não precisa da senha.
    const antes = await testarAcessoPorChave(destino)
    let provisorio: Client | null = null
    const conexao = this.conexao(id)
    try {
      if (!antes.ok) {
        if (!senha) {
          passo({ passo: 'senha', ok: false, detalhe: t('semSenha.precisaSenha') })
          return falhar(t('semSenha.precisaSenha'))
        }
        try {
          provisorio = await conexao.obterCliente({ senha })
          passo({ passo: 'login', ok: true })
        } catch (erro) {
          passo({ passo: 'login', ok: false, detalhe: textoDoErro(erro) })
          return falhar(t('semSenha.loginFalhou', { erro: textoDoErro(erro) }))
        }
        // 3. Instala a chave.
        const uname = await conexao.exec('uname -s', { cliente: provisorio, timeoutMs: 15_000 }).catch(() => null)
        const posix = !!uname && uname.codigo === 0 && !!uname.stdout.trim()
        const r = posix
          ? await conexao.exec('sh -s', { cliente: provisorio, entrada: scriptInstalarChave(chave.publica), timeoutMs: 30_000 })
          : await conexao.exec(comandoInstalarChaveWindows(chave.publica), { cliente: provisorio, timeoutMs: 45_000 })
        const saida = `${r.stdout}\n${r.stderr}`
        if (!/ARGUS_CHAVE_(INSTALADA|JA_EXISTIA)/.test(saida)) {
          passo({ passo: 'instalarChave', ok: false, detalhe: saida.trim().slice(0, 400) })
          return falhar(t('semSenha.instalarFalhou'))
        }
        passo({
          passo: 'instalarChave',
          ok: true,
          detalhe: [
            /ARGUS_CHAVE_JA_EXISTIA/.test(saida) ? t('semSenha.jaExistia') : t('semSenha.instalada'),
            /ARGUS_HOME_AJUSTADA/.test(saida) ? t('semSenha.homeAjustada') : ''
          ]
            .filter(Boolean)
            .join(' ')
        })
      } else {
        passo({ passo: 'jaEntraPorChave', ok: true })
      }

      // 4. Keepalive do lado do servidor (opcional, precisa de sudo).
      if (opcoes.keepaliveServidor) {
        try {
          const cliente = provisorio ?? (await conexao.obterCliente())
          const quem = await conexao.exec('id -u', { cliente, timeoutMs: 15_000 })
          const root = quem.stdout.trim() === '0'
          const r = await conexao.exec(comandoKeepaliveServidor(this.opcoes.keepaliveSegundos() * 2, root), {
            cliente,
            entrada: root ? undefined : `${opcoes.senhaSudo || senha}\n`,
            timeoutMs: 60_000
          })
          const saida = `${r.stdout}\n${r.stderr}`
          if (/ARGUS_KEEPALIVE_OK/.test(saida)) {
            passo({ passo: 'keepaliveServidor', ok: true, detalhe: /ARGUS_SEM_RELOAD/.test(saida) ? t('semSenha.semReload') : undefined })
          } else {
            const motivo = /ARGUS_SEM_INCLUDE/.test(saida)
              ? t('semSenha.semInclude')
              : /ARGUS_CONFIG_INVALIDA/.test(saida)
                ? t('semSenha.configInvalida')
                : /sudo|password|senha|not in the sudoers/i.test(saida)
                  ? t('semSenha.sudoFalhou')
                  : saida.trim().slice(0, 300)
            passo({ passo: 'keepaliveServidor', ok: false, detalhe: motivo })
          }
        } catch (erro) {
          passo({ passo: 'keepaliveServidor', ok: false, detalhe: textoDoErro(erro) })
        }
      }
    } finally {
      provisorio?.end()
    }

    // 5. ~/.ssh/config: keepalive do cliente e a chave, quando não é uma padrão.
    try {
      const mudou = await ajustarSshConfig({
        alias: reg.alias || destino.host,
        hostName: destino.host,
        user: destino.usuario,
        port: destino.porta,
        identityFile: chave.padrao ? undefined : chave.caminho,
        keepaliveSegundos: this.opcoes.keepaliveSegundos()
      })
      passo({ passo: 'sshConfig', ok: true, detalhe: mudou ? t('semSenha.configAtualizado') : t('semSenha.configJaOk') })
    } catch (erro) {
      passo({ passo: 'sshConfig', ok: false, detalhe: textoDoErro(erro) })
    }

    // 6. Confirma numa conexão nova, só por chave.
    const depois = await testarAcessoPorChave({ ...destino, identityFile: chave.caminho })
    if (!depois.ok) {
      passo({ passo: 'teste', ok: false, detalhe: depois.erro })
      return falhar(t('semSenha.testeFalhou', { erro: depois.erro ?? '' }))
    }
    passo({ passo: 'teste', ok: true })
    if (!destino.identityFile && !chave.padrao) destino.identityFile = chave.caminho
    this.semSenha[id] = Date.now()
    await this.opcoes.armazenamento.set(CHAVE_SEM_SENHA, this.semSenha)
    // A conexão do plugin passa a entrar por chave (a senha digitada, se havia, não serve mais), já.
    conexao.fechar(true)
    if (this.manter.has(id)) conexao.definirManter(true)
    else await conexao.obterCliente().catch(() => undefined)
    await conexao.detectarPlataforma().catch(() => undefined)
    await this.atualizar()
    const info = this.obter(id)
    return { ok: true, passos, chave: chave.caminho, reconectarNoOrca: !!info?.orcaId && (info.orcaPedeSenha === true || info.orcaConectado !== true) }
  }

  /**
   * Faz o servidor `origemId` entrar no servidor `destinoId` por chave, com o alias `argus-<nome>`
   * no ~/.ssh/config da origem. Daí os agentes da origem usam scp/rsync/ssh direto, sem o PC.
   */
  async ligarHosts(origemId: string, destinoId: string): Promise<ResultadoLigacao> {
    const origem = this.registros.get(origemId)
    const destino = this.registros.get(destinoId)
    if (!origem?.destino || !destino?.destino) throw new Error(t('ligar.soRemotos'))
    if (origemId === destinoId) throw new Error(t('ligar.mesmoHost'))
    const passos: PassoConfiguracao[] = []
    const alias = `argus-${slug(destino.nome, 30)}`
    const a = this.conexao(origemId)
    const b = this.conexao(destinoId)
    try {
      const r1 = await a.exec('sh -s', { entrada: scriptChaveDeLigacao(), timeoutMs: 60_000 })
      const m = /ARGUS_PUB_INICIO\s*\n([^\n]+)\n\s*ARGUS_PUB_FIM/.exec(r1.stdout)
      if (!m) {
        const detalhe = /ARGUS_SEM_SSH_KEYGEN/.test(r1.stdout) ? t('ligar.semSshKeygen') : `${r1.stdout}\n${r1.stderr}`.trim().slice(0, 300)
        passos.push({ passo: 'chaveOrigem', ok: false, detalhe })
        return { ok: false, passos, erro: detalhe }
      }
      passos.push({ passo: 'chaveOrigem', ok: true })
      const r2 = await b.exec('sh -s', { entrada: scriptInstalarChave(m[1]), timeoutMs: 30_000 })
      if (!/ARGUS_CHAVE_(INSTALADA|JA_EXISTIA)/.test(r2.stdout)) {
        const detalhe = `${r2.stdout}\n${r2.stderr}`.trim().slice(0, 300)
        passos.push({ passo: 'instalarNoDestino', ok: false, detalhe })
        return { ok: false, passos, erro: detalhe }
      }
      passos.push({ passo: 'instalarNoDestino', ok: true })
      const d = destino.destino
      const r3 = await a.exec('sh -s', { entrada: scriptBlocoDeLigacao(alias, d.host, d.porta, d.usuario), timeoutMs: 45_000 })
      if (!/ARGUS_LIGADO/.test(r3.stdout)) {
        const detalhe = `${r3.stdout}\n${r3.stderr}`.trim().slice(0, 400)
        passos.push({ passo: 'teste', ok: false, detalhe: t('ligar.semRota', { detalhe }) })
        return { ok: false, passos, alias, erro: t('ligar.semRota', { detalhe }) }
      }
      passos.push({ passo: 'teste', ok: true, detalhe: `ssh ${alias}` })
      return { ok: true, passos, alias }
    } catch (erro) {
      return { ok: false, passos, alias, erro: textoDoErro(erro) }
    }
  }

  /** Fecha conexões paradas há muito tempo (as marcadas "manter" ficam). */
  limparOciosas(): void {
    for (const c of this.conexoes.values()) c.fecharSeOcioso()
  }

  /** Ajusta o keepalive das conexões quando a configuração muda. */
  aplicarKeepalive(): void {
    for (const c of this.conexoes.values()) c.keepaliveMs = Math.max(5, this.opcoes.keepaliveSegundos()) * 1000
  }

  fecharTudo(): void {
    for (const c of this.conexoes.values()) {
      c.manter = false
      c.fechar()
    }
    this.conexoes.clear()
  }
}

export { aspasRemotas }
