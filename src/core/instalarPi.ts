// Instala o agente Pi pelo instalador oficial (pi.dev), pelo botão do painel.
// O Orca só põe modelos de provedores de fora na lista dele pelo Pi; quem não tem o Pi clica em
// "Instalar o Pi" e este módulo roda o instalador oficial sem terminal: cada pergunta recebe a
// resposta padrão dele (o Enter), ou seja, instala o Node.js se faltar, o Git Bash se faltar e põe o
// Pi no PATH. O texto do instalador vem sempre do pi.dev, nunca de uma cópia guardada no plugin.
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const INSTALADOR_PI = { windows: 'https://pi.dev/install.ps1', unix: 'https://pi.dev/install.sh' }

export type EtapaPi = 'baixar' | 'instalar' | 'conferir'
export type ProgressoPi = { etapa: EtapaPi; linha?: string }
export type FalhaPi = 'baixar' | 'formato' | 'cancelado' | 'tempo' | 'saida' | 'fora-do-path'
export type ResultadoInstalarPi = { ok: boolean; versao?: string; comando?: string; falha?: FalhaPi; erro?: string; ultimas: string[] }

export type RodarPi = (
  comando: string,
  args: string[],
  opcoes: { env: NodeJS.ProcessEnv; aoLinha: (linha: string) => void; sinal?: AbortSignal; limiteMs: number }
) => Promise<{ codigo: number | null }>

export type OpcoesInstalarPi = {
  plataforma?: NodeJS.Platform
  /** Baixa o texto do instalador oficial. */
  baixar?: (url: string) => Promise<string>
  rodar?: RodarPi
  /** Acha o `pi` instalado e a versão dele (padrão: o PATH novo do usuário). */
  localizar?: () => Promise<{ comando?: string; versao?: string }>
  aoProgresso?: (p: ProgressoPi) => void
  sinal?: AbortSignal
  /** Só nos testes: não lê nem altera o PATH da conta (com `env` e PI_CODING_AGENT_DIR temporários). */
  isolado?: boolean
  env?: NodeJS.ProcessEnv
  pastaTemp?: string
}

const ULTIMAS = 40
const LIMITE_MS = 20 * 60_000

/** Tira cores, cursor e o "\r" das barras de progresso de uma linha da saída. */
export function linhaLimpa(linha: string): string {
  // eslint-disable-next-line no-control-regex
  const semAnsi = linha.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
  // "\r\n" do Windows no fim não é barra de progresso: só o último trecho de um "\r" no meio vale.
  const partes = semAnsi.replace(/\r+$/, '').split('\r')
  return (partes[partes.length - 1] ?? '').replace(/\s+$/, '')
}

/**
 * O instalador oficial com as perguntas respondidas pelo padrão de cada uma. Sem a última linha
 * (a chamada do instalador), as funções de pergunta são trocadas depois de definidas e a chamada
 * volta no fim. Um instalador que mudou de forma é recusado, em vez de rodar pela metade.
 */
export function prepararInstalador(
  texto: string,
  plataforma: NodeJS.Platform,
  opcoes: { isolado?: boolean } = {}
): { script: string } | { erro: string } {
  const isolado = opcoes.isolado === true
  const linhas = texto.replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n')
  const ultima = linhas[linhas.length - 1]?.trim() ?? ''
  if (plataforma === 'win32') {
    if (ultima !== 'Invoke-PiInstaller' || !/^function Invoke-PiInstaller\b/m.test(texto) || !texto.includes('pi-coding-agent')) {
      return { erro: 'The Pi installer at pi.dev changed its format; this ARGUS version cannot run it unattended.' }
    }
    const caminho = !isolado
      ? [
          // Um Node.js instalado depois de o Orca abrir só aparece no PATH do registro.
          "$env:Path = @([Environment]::GetEnvironmentVariable('Path', 'User'), [Environment]::GetEnvironmentVariable('Path', 'Machine'), $env:Path) -join ';'",
          'function Write-PiNotOnPathMessage {',
          '  $piBinDir = Get-PiBinDir',
          '  if ($piBinDir) {',
          '    Add-UserPathEntry $piBinDir -Prepend',
          '    Write-Host "Added $piBinDir to your user PATH."',
          '  }',
          '}'
        ]
      : ['function Write-PiNotOnPathMessage { Write-Host "Pi is not first on PATH (left as is)." }', 'function Add-UserPathEntry { param([string]$Directory, [switch]$Prepend) }']
    const fim = [
      '',
      '# ---- ARGUS for Orca: the person clicked "Install Pi" in the panel, so each question gets its default answer. ----',
      'function Read-NodeNpmInstallChoice { return $true }',
      'function Read-GitBashInstallChoice { return "portable" }',
      ...caminho,
      'Invoke-PiInstaller',
      ''
    ]
    const inicio = ['try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }']
    return { script: [...inicio, ...linhas.slice(0, -1), ...fim].join('\r\n') }
  }
  if (!/^pi_installer_main\b/.test(ultima) || !/^pi_installer_main\(\)/m.test(texto) || !texto.includes('pi-coding-agent')) {
    return { erro: 'The Pi installer at pi.dev changed its format; this ARGUS version cannot run it unattended.' }
  }
  const caminho = !isolado
    ? [
        'prompt_add_path_to_profile() {',
        '  bin_dir="$1"',
        '  config_file=$(shell_config_file)',
        '  command=$(path_update_command "$bin_dir")',
        '  if config_file_mentions_path "$config_file" "$command"; then',
        '    return 0',
        '  fi',
        '  mkdir -p "${config_file%/*}"',
        '  touch "$config_file"',
        "  printf '\\n# Pi\\n%s\\n' \"$command\" >> \"$config_file\"",
        "  printf 'Added %s to %s.\\n' \"$bin_dir\" \"$config_file\"",
        '}'
      ]
    : ['prompt_add_path_to_profile() { return 1; }']
  const fim = [
    '',
    '# ---- ARGUS for Orca: the person clicked "Install Pi" in the panel, so each question gets its default answer. ----',
    // Sem sudo: o Node.js próprio do instalador, na pasta da pessoa.
    'install_node_npm_interactive() {',
    '  install_node_npm standalone "standalone Node.js"',
    '}',
    ...caminho,
    'prompt_start_pi() {',
    '  return 0',
    '}',
    'pi_installer_main',
    ''
  ]
  return { script: [...linhas.slice(0, -1), ...fim].join('\n') }
}

export async function baixarTexto(url: string): Promise<string> {
  const resposta = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { accept: 'text/plain, */*' } })
  if (!resposta.ok) throw new Error(`${url}: HTTP ${resposta.status}`)
  const texto = await resposta.text()
  if (texto.length > 2_000_000) throw new Error(`${url}: unexpected size`)
  return texto
}

function matarArvore(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    else process.kill(-pid, 'SIGTERM')
  } catch {
    // já tinha saído
  }
}

/** Roda um processo sem terminal, linha a linha, com limite de tempo e cancelamento. */
export const rodarProcesso: RodarPi = (comando, args, { env, aoLinha, sinal, limiteMs }) =>
  new Promise((resolve, reject) => {
    if (sinal?.aborted) {
      reject(new Error('cancelled'))
      return
    }
    const filho = spawn(comando, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' })
    let resto = ''
    const ler = (pedaco: Buffer): void => {
      resto += pedaco.toString('utf8')
      const partes = resto.split('\n')
      resto = partes.pop() ?? ''
      for (const p of partes) aoLinha(p)
    }
    filho.stdout?.on('data', ler)
    filho.stderr?.on('data', ler)
    let motivo: Error | null = null
    const parar = (erro: Error): void => {
      motivo = erro
      matarArvore(filho.pid)
    }
    const relogio = setTimeout(() => parar(new Error('timeout')), limiteMs)
    const aoCancelar = (): void => parar(new Error('cancelled'))
    sinal?.addEventListener('abort', aoCancelar, { once: true })
    filho.on('error', (erro) => {
      clearTimeout(relogio)
      sinal?.removeEventListener('abort', aoCancelar)
      reject(erro)
    })
    filho.on('close', (codigo) => {
      clearTimeout(relogio)
      sinal?.removeEventListener('abort', aoCancelar)
      if (resto) aoLinha(resto)
      if (motivo) reject(motivo)
      else resolve({ codigo })
    })
  })

function powershell(): string {
  const raiz = process.env.SystemRoot ?? 'C:\\Windows'
  return path.join(raiz, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** O `pi` que um terminal novo acha (PATH do registro no Windows, shell de login no resto) e a versão. */
export async function localizarPi(
  plataforma: NodeJS.Platform = process.platform,
  opcoes: { env?: NodeJS.ProcessEnv; isolado?: boolean } = {}
): Promise<{ comando?: string; versao?: string }> {
  const linhas: string[] = []
  const aoLinha = (l: string): void => void linhas.push(linhaLimpa(l))
  const env = opcoes.env ?? process.env
  if (plataforma === 'win32') {
    const script = [
      ...(opcoes.isolado ? [] : ["$env:Path = @([Environment]::GetEnvironmentVariable('Path', 'User'), [Environment]::GetEnvironmentVariable('Path', 'Machine'), $env:Path) -join ';'"]),
      '$c = Get-Command pi.cmd, pi.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1',
      'if (-not $c) { exit 3 }',
      'Write-Output "PI_PATH=$($c.Source)"',
      '$v = & $c.Source --version 2>&1 | Select-Object -Last 1',
      'Write-Output "PI_VERSION=$v"'
    ].join('; ')
    await rodarProcesso(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { env, aoLinha, limiteMs: 60_000 }).catch(() => undefined)
  } else {
    const shell = env.SHELL || '/bin/sh'
    const script = 'p=$(command -v pi) || exit 3; echo "PI_PATH=$p"; echo "PI_VERSION=$("$p" --version 2>&1 | tail -n 1)"'
    await rodarProcesso(opcoes.isolado ? '/bin/sh' : shell, [opcoes.isolado ? '-c' : '-lc', script], { env, aoLinha, limiteMs: 60_000 }).catch(() => undefined)
  }
  const valor = (chave: string): string | undefined =>
    linhas
      .find((l) => l.startsWith(`${chave}=`))
      ?.slice(chave.length + 1)
      .trim() || undefined
  return { comando: valor('PI_PATH'), versao: valor('PI_VERSION') }
}

/** Baixa o instalador oficial do Pi, roda sem perguntas e confere que o `pi` responde. */
export async function instalarPi(opcoes: OpcoesInstalarPi = {}): Promise<ResultadoInstalarPi> {
  const plataforma = opcoes.plataforma ?? process.platform
  const baixar = opcoes.baixar ?? baixarTexto
  const rodar = opcoes.rodar ?? rodarProcesso
  const localizar = opcoes.localizar ?? (() => localizarPi(plataforma, { env: opcoes.env, isolado: opcoes.isolado }))
  const aviso = opcoes.aoProgresso ?? (() => undefined)
  const ultimas: string[] = []
  const guardar = (linha: string): void => {
    const limpa = linhaLimpa(linha)
    if (!limpa.trim()) return
    ultimas.push(limpa)
    if (ultimas.length > ULTIMAS) ultimas.shift()
    aviso({ etapa: 'instalar', linha: limpa })
  }

  aviso({ etapa: 'baixar' })
  const url = plataforma === 'win32' ? INSTALADOR_PI.windows : INSTALADOR_PI.unix
  let texto: string
  try {
    texto = await baixar(url)
  } catch (erro) {
    return { ok: false, falha: 'baixar', erro: `${url}: ${erro instanceof Error ? erro.message : String(erro)}`, ultimas }
  }
  const preparado = prepararInstalador(texto, plataforma, { isolado: opcoes.isolado })
  if ('erro' in preparado) return { ok: false, falha: 'formato', erro: preparado.erro, ultimas }

  const pasta = await mkdtemp(path.join(opcoes.pastaTemp ?? os.tmpdir(), 'argus-orca-pi-'))
  try {
    const arquivo = path.join(pasta, plataforma === 'win32' ? 'install.ps1' : 'install.sh')
    // O PowerShell 5.1 lê um .ps1 sem BOM na página de código do sistema: o BOM garante UTF-8.
    await writeFile(arquivo, plataforma === 'win32' ? `\ufeff${preparado.script}` : preparado.script, { encoding: 'utf8', mode: 0o600 })
    aviso({ etapa: 'instalar' })
    const env: NodeJS.ProcessEnv = { ...(opcoes.env ?? process.env), TERM: 'dumb', NO_COLOR: '1' }
    const [comando, args] =
      plataforma === 'win32'
        ? [powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', arquivo]]
        : // O shell de login dá o PATH de um terminal (Homebrew, nvm): o Node.js da pessoa é achado.
          [env.SHELL || '/bin/sh', ['-lc', 'exec sh "$0"', arquivo]]
    let codigo: number | null
    try {
      codigo = (await rodar(comando, args, { env, aoLinha: guardar, sinal: opcoes.sinal, limiteMs: LIMITE_MS })).codigo
    } catch (erro) {
      const texto = erro instanceof Error ? erro.message : String(erro)
      if (texto === 'cancelled') return { ok: false, falha: 'cancelado', ultimas }
      if (texto === 'timeout') return { ok: false, falha: 'tempo', ultimas }
      return { ok: false, falha: 'saida', erro: texto, ultimas }
    }
    if (codigo !== 0) {
      const motivo = [...ultimas].reverse().find((l) => /error|fail|requires|refus|not |cannot|could not|unsupported|invalid/i.test(l)) ?? ultimas[ultimas.length - 1]
      return { ok: false, falha: 'saida', erro: motivo ?? `exit ${codigo}`, ultimas }
    }
    aviso({ etapa: 'conferir' })
    const achado = await localizar()
    if (!achado.comando) return { ok: false, falha: 'fora-do-path', ultimas }
    return { ok: true, comando: achado.comando, versao: achado.versao, ultimas }
  } finally {
    await rm(pasta, { recursive: true, force: true }).catch(() => undefined)
  }
}
