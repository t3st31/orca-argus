// O Pi num servidor SSH. Um workspace SSH do Orca roda os agentes no próprio servidor (o Orca põe
// lá um servidor dele, o orcad), então o Pi e a lista de modelos dele (models.json) precisam estar
// lá. Aqui ficam o que roda no servidor pela conexão SSH do plugin: ver o que tem, instalar o Pi
// pelo instalador oficial, deixar o `pi` onde o Orca de lá procura e escrever o models.json de lá.
// Tudo em sh POSIX mandado pela entrada (`sh -s`) ou como `sh -c '…'` numa linha: funciona com
// qualquer shell de login (bash, zsh, fish, csh).
import { INSTALADOR_PI, baixarTexto, linhaLimpa, prepararInstalador, type FalhaPi, type ProgressoPi } from './instalarPi'
import { contarPi, mesclarModelsJson, type EstadoPi, type MinhaEntrada, type ProvedorPi } from './pi'
import { textoDoErro } from './util'

/** O que este módulo usa da conexão SSH (a ConexaoSsh; nos testes, uma falsa). */
export type CanalRemoto = {
  exec(comando: string, opcoes?: { entrada?: string; timeoutMs?: number; maxBytes?: number }): Promise<{ codigo: number | null; stdout: string; stderr: string }>
  fluxo(comando: string, aoLinha: (linha: string) => void, opcoes: { sinal?: AbortSignal; limiteMs: number; entrada?: string }): Promise<{ codigo: number | null; motivo?: 'tempo' | 'cancelado' }>
}

/** Aspas simples do sh (texto de uma linha só). */
export function aspas(texto: string): string {
  return `'${texto.replace(/'/g, `'\\''`)}'`
}

export type SondagemPi = {
  ok: boolean
  so?: string
  home?: string
  shell?: string
  /** O PATH de um terminal novo lá (shell interativo de login, o mesmo que o Orca usa para achar os agentes). */
  caminhoLogin?: string
  /** A pasta do Pi lá (PI_CODING_AGENT_DIR ou ~/.pi/agent). */
  pastaPi?: string
  /** O `pi` que um terminal novo acha. */
  pi?: string
  /** O lançador da instalação gerenciada (pasta do Pi/bin/pi), quando existe. */
  gerenciado?: string
  versao?: string
  temModels: boolean
  /** CODEX_HOME e XDG_CONFIG_HOME de um terminal novo (onde o Codex, o OpenCode e o Amp guardam a configuração). */
  codexHome?: string
  xdgConfig?: string
  /** Os agentes instalados lá (id → caminho do comando), para registrar as ferramentas do ARGUS. */
  comandos: Record<string, string>
  /**
   * Agentes com configuração lá, mesmo sem o comando no PATH (o Orca roda cópias próprias do Codex e
   * de outros fora do PATH da pessoa): também recebem as ferramentas.
   */
  configs: Record<string, true>
  erro?: string
}

/** Os agentes cujos servidores MCP o ARGUS sabe registrar num servidor, e o comando de cada um. */
export const COMANDOS_COM_MCP: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  antigravity: 'agy',
  opencode: 'opencode',
  cursor: 'cursor-agent',
  droid: 'droid',
  amp: 'amp'
}

/**
 * Olha o servidor: o PATH de um terminal novo (como o Orca, com `-ilc`; se o shell não aceitar, `-lc`),
 * a pasta do Pi, o `pi` e a versão dele.
 */
export function scriptSondagem(): string {
  return [
    'S=${SHELL:-/bin/sh}',
    '[ -x "$S" ] || S=/bin/sh',
    'L=',
    'command -v timeout >/dev/null 2>&1 && L="timeout 25"',
    `case "\${S##*/}" in`,
    `  fish) PROVA='printf "\\nARGUS_PATH=%s\\nARGUS_PIDIR=%s\\nARGUS_CODEXHOME=%s\\nARGUS_XDGCONFIG=%s\\n" (string join : $PATH) "$PI_CODING_AGENT_DIR" "$CODEX_HOME" "$XDG_CONFIG_HOME"' ;;`,
    `  *) PROVA='printf "\\nARGUS_PATH=%s\\nARGUS_PIDIR=%s\\nARGUS_CODEXHOME=%s\\nARGUS_XDGCONFIG=%s\\n" "$PATH" "\${PI_CODING_AGENT_DIR:-}" "\${CODEX_HOME:-}" "\${XDG_CONFIG_HOME:-}"' ;;`,
    'esac',
    'O=$($L "$S" -ilc "$PROVA" </dev/null 2>/dev/null)',
    'case "$O" in *ARGUS_PATH=*) ;; *) O=$($L "$S" -lc "$PROVA" </dev/null 2>/dev/null) ;; esac',
    `P=$(printf '%s\\n' "$O" | sed -n 's/^ARGUS_PATH=//p' | tail -n 1)`,
    `DD=$(printf '%s\\n' "$O" | sed -n 's/^ARGUS_PIDIR=//p' | tail -n 1)`,
    `CH=$(printf '%s\\n' "$O" | sed -n 's/^ARGUS_CODEXHOME=//p' | tail -n 1)`,
    `XC=$(printf '%s\\n' "$O" | sed -n 's/^ARGUS_XDGCONFIG=//p' | tail -n 1)`,
    '[ -n "$P" ] || P=$PATH',
    'D=${DD:-$HOME/.pi/agent}',
    // printf, não echo: o echo do dash interpreta barras invertidas.
    "printf 'ARGUS_OK=1\\n'",
    `printf 'ARGUS_OS=%s\\n' "$(uname -s 2>/dev/null)"`,
    `printf 'ARGUS_HOME=%s\\n' "$HOME"`,
    `printf 'ARGUS_SHELL=%s\\n' "$S"`,
    `printf 'ARGUS_LOGIN_PATH=%s\\n' "$P"`,
    `printf 'ARGUS_PI_DIR=%s\\n' "$D"`,
    'C=$(PATH=$P; command -v pi 2>/dev/null)',
    'case "$C" in /*) ;; *) C= ;; esac',
    `printf 'ARGUS_PI_PATH=%s\\n' "$C"`,
    'G=',
    `if [ -x "$D/bin/pi" ]; then G=$D/bin/pi; printf 'ARGUS_PI_GERENCIADO=%s\\n' "$G"; fi`,
    'X=${C:-$G}',
    'if [ -n "$X" ]; then',
    '  V=$(PATH=$P; export PATH; $L "$X" --version </dev/null 2>/dev/null | tail -n 1)',
    `  printf 'ARGUS_PI_VERSION=%s\\n' "$V"`,
    'fi',
    `if [ -f "$D/models.json" ]; then printf 'ARGUS_MODELS=1\\n'; fi`,
    `printf 'ARGUS_CODEXHOME=%s\\n' "$CH"`,
    `printf 'ARGUS_XDGCONFIG=%s\\n' "$XC"`,
    // Os agentes com configuração na pasta da pessoa (mesmo sem o comando no PATH).
    'XG=${XC:-$HOME/.config}',
    `if [ -d "\${CH:-$HOME/.codex}" ]; then printf 'ARGUS_CFG_codex=1\\n'; fi`,
    `if [ -f "$HOME/.gemini/settings.json" ]; then printf 'ARGUS_CFG_gemini=1\\n'; fi`,
    `if [ -d "$HOME/.gemini/config" ] || [ -d "$HOME/.gemini/antigravity" ]; then printf 'ARGUS_CFG_antigravity=1\\n'; fi`,
    `if [ -d "$XG/opencode" ]; then printf 'ARGUS_CFG_opencode=1\\n'; fi`,
    `if [ -f "$HOME/.cursor/mcp.json" ]; then printf 'ARGUS_CFG_cursor=1\\n'; fi`,
    `if [ -d "$HOME/.factory" ]; then printf 'ARGUS_CFG_droid=1\\n'; fi`,
    `if [ -d "$XG/amp" ]; then printf 'ARGUS_CFG_amp=1\\n'; fi`,
    // Os agentes instalados (o comando de cada um no PATH de um terminal novo).
    ...Object.entries(COMANDOS_COM_MCP).map(
      ([id, comando]) => `A=$(PATH=$P; command -v ${comando} 2>/dev/null); case "$A" in /*) printf 'ARGUS_CMD_${id}=%s\\n' "$A" ;; esac`
    ),
    'exit 0',
    ''
  ].join('\n')
}

function valorDe(saida: string, chave: string): string | undefined {
  let achado: string | undefined
  const prefixo = `ARGUS_${chave}=`
  for (const bruta of saida.split('\n')) {
    const linha = bruta.replace(/\r$/, '')
    if (linha.startsWith(prefixo)) achado = linha.slice(prefixo.length)
  }
  return achado?.trim() || undefined
}

export function lerSondagem(saida: string, erro = ''): SondagemPi {
  if (valorDe(saida, 'OK') !== '1') return { ok: false, temModels: false, comandos: {}, configs: {}, erro: (erro || saida).trim().slice(-400) || 'no answer' }
  const versao = valorDe(saida, 'PI_VERSION')
  return {
    ok: true,
    so: valorDe(saida, 'OS'),
    home: valorDe(saida, 'HOME'),
    shell: valorDe(saida, 'SHELL'),
    caminhoLogin: valorDe(saida, 'LOGIN_PATH'),
    pastaPi: valorDe(saida, 'PI_DIR'),
    pi: valorDe(saida, 'PI_PATH'),
    gerenciado: valorDe(saida, 'PI_GERENCIADO'),
    ...(versao ? { versao: versao.slice(0, 60) } : {}),
    temModels: valorDe(saida, 'MODELS') === '1',
    codexHome: valorDe(saida, 'CODEXHOME'),
    xdgConfig: valorDe(saida, 'XDGCONFIG'),
    comandos: Object.fromEntries(
      Object.keys(COMANDOS_COM_MCP)
        .map((id) => [id, valorDe(saida, `CMD_${id}`)] as const)
        .filter((par): par is readonly [string, string] => !!par[1])
    ),
    configs: Object.fromEntries(Object.keys(COMANDOS_COM_MCP).filter((id) => valorDe(saida, `CFG_${id}`) === '1').map((id) => [id, true] as const))
  }
}

export async function sondarPi(canal: CanalRemoto): Promise<SondagemPi> {
  try {
    const r = await canal.exec('sh -s', { entrada: scriptSondagem(), timeoutMs: 90_000 })
    return lerSondagem(r.stdout, r.stderr)
  } catch (erro) {
    return { ok: false, temModels: false, comandos: {}, configs: {}, erro: textoDoErro(erro) }
  }
}

export const temPi = (s: SondagemPi | undefined): boolean => !!s?.ok && !!(s.pi || s.gerenciado)

// ---------- instalar ----------

/** Roda o instalador já enviado, com o PATH de um terminal novo, numa sessão própria (para parar tudo). */
export function scriptRodarInstalador(pasta: string, caminhoLogin: string | undefined): string {
  return [
    `T=${aspas(pasta)}`,
    `P=${aspas(caminhoLogin ?? '')}`,
    '[ -n "$P" ] || P=$PATH',
    'cd "$T" || exit 90',
    'if command -v setsid >/dev/null 2>&1; then',
    '  env PATH="$P" TERM=dumb NO_COLOR=1 setsid sh "$T/install.sh" </dev/null 2>&1 &',
    'else',
    '  env PATH="$P" TERM=dumb NO_COLOR=1 sh "$T/install.sh" </dev/null 2>&1 &',
    'fi',
    'echo $! > "$T/pid"',
    'wait $!',
    'c=$?',
    'echo "ARGUS_FIM=$c"',
    'cd / && rm -rf "$T"',
    'exit $c',
    ''
  ].join('\n')
}

/** Para o instalador (a sessão inteira dele) e apaga a pasta temporária. */
export function scriptPararInstalador(pasta: string): string {
  return [
    `T=${aspas(pasta)}`,
    'if [ -f "$T/pid" ]; then',
    '  p=$(cat "$T/pid")',
    '  kill -TERM -"$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null',
    '  sleep 2',
    '  kill -KILL -"$p" 2>/dev/null || kill -KILL "$p" 2>/dev/null',
    'fi',
    'cd / && rm -rf "$T"',
    'exit 0',
    ''
  ].join('\n')
}

const ENVIAR_INSTALADOR = 'umask 077; T=$(mktemp -d "${TMPDIR:-/tmp}/argus-orca-pi.XXXXXX") || exit 3; cat > "$T/install.sh" || exit 4; echo "ARGUS_TMP=$T"'

export type ResultadoPiRemoto = { ok: boolean; falha?: FalhaPi; erro?: string; ultimas: string[]; sondagem?: SondagemPi }

export type OpcoesPiRemoto = {
  baixar?: (url: string) => Promise<string>
  aoProgresso?: (p: ProgressoPi) => void
  sinal?: AbortSignal
  limiteMs?: number
}

const ULTIMAS = 40
const LIMITE_MS = 20 * 60_000

/**
 * Instala o Pi no servidor pelo instalador oficial (baixado aqui, do pi.dev), com as perguntas
 * respondidas pelo padrão: Node.js próprio do Pi se faltar, o `pi` numa pasta do PATH e no perfil
 * do shell. Depois confere o que ficou.
 */
export async function instalarPiRemoto(canal: CanalRemoto, caminhoLogin: string | undefined, opcoes: OpcoesPiRemoto = {}): Promise<ResultadoPiRemoto> {
  const aviso = opcoes.aoProgresso ?? (() => undefined)
  const ultimas: string[] = []
  let codigoFinal: number | null = null
  const guardar = (linha: string): void => {
    const limpa = linhaLimpa(linha)
    const fim = /^ARGUS_FIM=(\d+)$/.exec(limpa.trim())
    if (fim) {
      codigoFinal = Number(fim[1])
      return
    }
    if (!limpa.trim()) return
    ultimas.push(limpa)
    if (ultimas.length > ULTIMAS) ultimas.shift()
    aviso({ etapa: 'instalar', linha: limpa })
  }

  aviso({ etapa: 'baixar' })
  let texto: string
  try {
    texto = await (opcoes.baixar ?? baixarTexto)(INSTALADOR_PI.unix)
  } catch (erro) {
    return { ok: false, falha: 'baixar', erro: `${INSTALADOR_PI.unix}: ${textoDoErro(erro)}`, ultimas }
  }
  const preparado = prepararInstalador(texto, 'linux')
  if ('erro' in preparado) return { ok: false, falha: 'formato', erro: preparado.erro, ultimas }
  if (opcoes.sinal?.aborted) return { ok: false, falha: 'cancelado', ultimas }

  let pasta: string | undefined
  try {
    const envio = await canal.exec(`sh -c ${aspas(ENVIAR_INSTALADOR)}`, { entrada: preparado.script, timeoutMs: 60_000 })
    pasta = valorDe(envio.stdout, 'TMP')
    if (!pasta) return { ok: false, falha: 'saida', erro: (envio.stderr || envio.stdout).trim().slice(-400) || `exit ${envio.codigo}`, ultimas }
  } catch (erro) {
    return { ok: false, falha: 'saida', erro: textoDoErro(erro), ultimas }
  }

  aviso({ etapa: 'instalar' })
  const parar = (): void => {
    void canal.exec('sh -s', { entrada: scriptPararInstalador(pasta!), timeoutMs: 30_000 }).catch(() => undefined)
  }
  opcoes.sinal?.addEventListener('abort', parar, { once: true })
  let r: { codigo: number | null; motivo?: 'tempo' | 'cancelado' }
  try {
    r = await canal.fluxo('sh -s', guardar, { entrada: scriptRodarInstalador(pasta, caminhoLogin), sinal: opcoes.sinal, limiteMs: opcoes.limiteMs ?? LIMITE_MS })
  } catch (erro) {
    parar()
    return { ok: false, falha: 'saida', erro: textoDoErro(erro), ultimas }
  } finally {
    opcoes.sinal?.removeEventListener('abort', parar)
  }
  if (r.motivo === 'cancelado') return { ok: false, falha: 'cancelado', ultimas }
  if (r.motivo === 'tempo') {
    parar()
    return { ok: false, falha: 'tempo', ultimas }
  }
  const codigo = codigoFinal ?? r.codigo
  if (codigo !== 0) {
    const motivo = [...ultimas].reverse().find((l) => /error|fail|requires|refus|not |cannot|could not|unsupported|invalid/i.test(l)) ?? ultimas[ultimas.length - 1]
    return { ok: false, falha: 'saida', erro: motivo ?? (codigo === null ? 'connection closed' : `exit ${codigo}`), ultimas }
  }
  aviso({ etapa: 'conferir' })
  const sondagem = await sondarPi(canal)
  if (!temPi(sondagem)) return { ok: false, falha: 'fora-do-path', ultimas, sondagem }
  return { ok: true, ultimas, sondagem }
}

// ---------- o Orca de lá precisa achar o `pi` ----------

/** O comando de cada agente do Orca (para achar uma pasta do PATH que o Orca de lá já olha). */
export const COMANDO_DO_AGENTE: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  gemini: 'gemini',
  cursor: 'cursor-agent',
  copilot: 'copilot',
  grok: 'grok',
  kimi: 'kimi',
  omp: 'omp',
  antigravity: 'agy',
  kiro: 'kiro-cli',
  devin: 'devin',
  qwen: 'qwen',
  amp: 'amp',
  droid: 'droid',
  goose: 'goose',
  aider: 'aider',
  crush: 'crush',
  auggie: 'auggie'
}

/**
 * O Orca de lá guarda o PATH de quando abriu e não vê uma pasta nova até alguém mandar atualizar
 * os agentes. Uma pasta onde ele já acha outro agente (dentro da pasta da pessoa) ganha um link
 * `pi` para o lançador do Pi. Nada que já exista é trocado.
 */
export function scriptLigarPi(s: SondagemPi, comandos: string[]): string {
  const alvo = s.gerenciado ?? s.pi ?? ''
  const lista = [...new Set(comandos.filter((c) => /^[A-Za-z0-9._-]+$/.test(c)))].map(aspas).join(' ')
  return [
    `P=${aspas(s.caminhoLogin ?? '')}`,
    '[ -n "$P" ] || P=$PATH',
    `ALVO=${aspas(alvo)}`,
    '[ -n "$ALVO" ] || { echo ARGUS_SEM_PI; exit 0; }',
    `for c in ${lista}; do`,
    '  f=$(PATH=$P; command -v "$c" 2>/dev/null) || continue',
    '  case "$f" in "$HOME"/*) ;; *) continue ;; esac',
    '  d=${f%/*}',
    '  [ -d "$d" ] && [ -w "$d" ] || continue',
    '  if [ -e "$d/pi" ] || [ -L "$d/pi" ]; then',
    `    if [ -L "$d/pi" ] && [ "$(readlink "$d/pi")" = "$ALVO" ]; then printf 'ARGUS_LINK=%s/pi\\n' "$d"; exit 0; fi`,
    '    continue',
    '  fi',
    `  if ln -s "$ALVO" "$d/pi"; then printf 'ARGUS_LINK=%s/pi\\n' "$d"; exit 0; fi`,
    'done',
    'echo ARGUS_SEM_LINK',
    'exit 0',
    ''
  ].join('\n')
}

export async function ligarPiParaOrca(canal: CanalRemoto, s: SondagemPi, agentesDoOrca: string[]): Promise<string | undefined> {
  const comandos = agentesDoOrca.filter((id) => id !== 'pi').map((id) => COMANDO_DO_AGENTE[id] ?? id)
  if (!comandos.length) return undefined
  const r = await canal.exec('sh -s', { entrada: scriptLigarPi(s, comandos), timeoutMs: 30_000 }).catch(() => null)
  return r ? valorDe(r.stdout, 'LINK') : undefined
}

// ---------- o models.json de lá ----------

const LER_MODELS = 'F=$1/models.json; if [ -f "$F" ]; then echo ARGUS_EXISTE; cat "$F"; else echo ARGUS_NAO_EXISTE; fi'
const GRAVAR_MODELS =
  'umask 077; D=$1; F=$D/models.json; mkdir -p "$D" || exit 3; if [ -f "$F" ] && [ ! -e "$F.argus-orca.bak" ]; then cp -p "$F" "$F.argus-orca.bak"; fi; T=$F.argus.$$; cat > "$T" || { rm -f "$T"; exit 4; }; mv -f "$T" "$F" || exit 5; echo ARGUS_GRAVADO'

/**
 * Escreve os provedores do ARGUS no models.json do Pi do servidor, do mesmo jeito que no PC: só as
 * entradas "argus-orca-*" deste plugin mudam, e a primeira escrita guarda uma cópia do original.
 */
export async function sincronizarPiRemoto(canal: CanalRemoto, pastaPi: string, desejados: Record<string, ProvedorPi>, minha: MinhaEntrada): Promise<EstadoPi> {
  const arquivo = `${pastaPi}/models.json`
  const estado = (extra: Partial<EstadoPi>): EstadoPi => ({ arquivo, existe: false, ...contarPi(desejados), mudou: false, em: Date.now(), ...extra })
  let original: string | null
  try {
    const r = await canal.exec(`sh -c ${aspas(LER_MODELS)} argus ${aspas(pastaPi)}`, { timeoutMs: 30_000, maxBytes: 16 << 20 })
    if (r.stdout.startsWith('ARGUS_NAO_EXISTE')) original = null
    else if (r.stdout.startsWith('ARGUS_EXISTE\n')) original = r.stdout.slice('ARGUS_EXISTE\n'.length)
    else return estado({ erro: (r.stderr || r.stdout).trim().slice(-400) || `exit ${r.codigo}` })
  } catch (erro) {
    return estado({ erro: textoDoErro(erro) })
  }
  const mescla = mesclarModelsJson(original, desejados, minha, arquivo)
  if (mescla.erro || mescla.novo === undefined) return estado({ existe: mescla.existe, ...(mescla.erro ? { erro: mescla.erro } : {}) })
  try {
    const r = await canal.exec(`sh -c ${aspas(GRAVAR_MODELS)} argus ${aspas(pastaPi)}`, { entrada: mescla.novo, timeoutMs: 30_000 })
    if (!r.stdout.includes('ARGUS_GRAVADO')) return estado({ existe: mescla.existe, erro: (r.stderr || r.stdout).trim().slice(-400) || `exit ${r.codigo}` })
  } catch (erro) {
    return estado({ existe: mescla.existe, erro: textoDoErro(erro) })
  }
  return estado({ existe: true, mudou: true })
}
