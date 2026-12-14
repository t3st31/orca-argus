// O botão "Instalar o Pi" sem rede: o instalador oficial com as perguntas respondidas, as etapas,
// as falhas (rede, formato novo, erro do instalador, cancelar, fora do PATH) e o processo de verdade.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { instalarPi, linhaLimpa, prepararInstalador, rodarProcesso, type RodarPi } from './instalarPi'

const PS1 = [
  '#!/usr/bin/env pwsh',
  '$ErrorActionPreference = "Stop"',
  '$PiPackage = "@earendil-works/pi-coding-agent"',
  'function Read-NodeNpmInstallChoice {',
  '  $answer = Read-Host "Install standalone Node.js now? [Y/n]"',
  '}',
  'function Invoke-PiInstaller {',
  '  Write-Host "Pi was installed successfully."',
  '}',
  '',
  'Invoke-PiInstaller',
  ''
].join('\r\n')

const SH = ['#!/bin/sh', 'PI_PACKAGE="@earendil-works/pi-coding-agent"', 'pi_installer_main() {', '  set -eu', '}', '', 'pi_installer_main "$@"', ''].join('\n')

test('o instalador oficial com as perguntas respondidas pelo padrão', () => {
  const win = prepararInstalador(PS1, 'win32')
  assert.ok('script' in win)
  const linhas = win.script.split('\r\n')
  assert.match(linhas[0], /OutputEncoding/)
  assert.equal(linhas.filter((l) => l === 'Invoke-PiInstaller').length, 1, 'a chamada do instalador uma vez só')
  assert.equal(linhas.filter((l) => l.trim()).at(-1), 'Invoke-PiInstaller')
  // As trocas vêm depois das funções originais (a última definição vale) e antes da chamada.
  const original = win.script.indexOf('function Read-NodeNpmInstallChoice {\r\n')
  const troca = win.script.indexOf('function Read-NodeNpmInstallChoice { return $true }')
  assert.ok(original >= 0 && troca > original && troca < win.script.lastIndexOf('Invoke-PiInstaller'))
  assert.ok(win.script.includes('function Read-GitBashInstallChoice { return "portable" }'))
  assert.ok(win.script.includes('Add-UserPathEntry $piBinDir -Prepend'))
  assert.ok(win.script.includes("GetEnvironmentVariable('Path', 'User')"), 'o PATH do registro: um Node.js instalado depois do Orca')

  // Nos testes: nem lê nem grava o PATH da conta.
  const isolado = prepararInstalador(PS1, 'win32', { isolado: true })
  assert.ok('script' in isolado)
  assert.ok(!isolado.script.includes('GetEnvironmentVariable'))
  assert.ok(isolado.script.includes('function Add-UserPathEntry { param([string]$Directory, [switch]$Prepend) }'))

  const unix = prepararInstalador(SH, 'linux')
  assert.ok('script' in unix)
  assert.ok(!unix.script.includes('pi_installer_main "$@"'))
  assert.equal(unix.script.trim().split('\n').at(-1), 'pi_installer_main')
  assert.ok(unix.script.includes('install_node_npm standalone "standalone Node.js"'), 'Node.js sem sudo')
  assert.ok(unix.script.includes('prompt_start_pi() {'))
  assert.ok(unix.script.includes('>> "$config_file"'))
  const unixIsolado = prepararInstalador(SH, 'darwin', { isolado: true })
  assert.ok('script' in unixIsolado && unixIsolado.script.includes('prompt_add_path_to_profile() { return 1; }'))

  // Um instalador que mudou de forma é recusado em vez de rodar pela metade.
  assert.ok('erro' in prepararInstalador(PS1.replace('\r\nInvoke-PiInstaller\r\n', '\r\nInvoke-PiInstaller -Force\r\n'), 'win32'))
  assert.ok('erro' in prepararInstalador('<html>página de erro</html>', 'win32'))
  assert.ok('erro' in prepararInstalador(SH.replace('pi_installer_main "$@"', 'main "$@"'), 'linux'))
})

test('linhaLimpa: sem cores, sem o "\\r\\n" do Windows, só o fim de uma barra de progresso', () => {
  assert.equal(linhaLimpa('\u001b[1m  Pi Installer\u001b[0m'), '  Pi Installer')
  assert.equal(linhaLimpa('PI_VERSION=1.10.0\r'), 'PI_VERSION=1.10.0')
  assert.equal(linhaLimpa('⠋ Installing 10%\r⠙ Installing 55%\r⠹ Installing 100%'), '⠹ Installing 100%')
  assert.equal(linhaLimpa('\u001b]0;title\u0007texto'), 'texto')
})

test('instalarPi: etapas, o script que roda, e cada falha com o seu motivo', async () => {
  const etapas: string[] = []
  const linhas: string[] = []
  let rodou: { comando: string; args: string[]; texto: string; env: NodeJS.ProcessEnv } | null = null
  const rodarOk: RodarPi = async (comando, args, opcoes) => {
    const arquivo = args[args.indexOf('-File') + 1]
    rodou = { comando, args, texto: readFileSync(arquivo, 'utf8'), env: opcoes.env }
    opcoes.aoLinha('\u001b[2m  Pi Installer\u001b[0m\r')
    opcoes.aoLinha('Pi was installed successfully.\r')
    return { codigo: 0 }
  }
  const r = await instalarPi({
    plataforma: 'win32',
    baixar: async (url) => (url === 'https://pi.dev/install.ps1' ? PS1 : ''),
    rodar: rodarOk,
    localizar: async () => ({ comando: 'C:/Users/x/.pi/agent/bin/pi.cmd', versao: '1.10.0' }),
    aoProgresso: (p) => {
      if (!etapas.includes(p.etapa)) etapas.push(p.etapa)
      if (p.linha) linhas.push(p.linha)
    }
  })
  assert.deepEqual(r, { ok: true, comando: 'C:/Users/x/.pi/agent/bin/pi.cmd', versao: '1.10.0', ultimas: ['  Pi Installer', 'Pi was installed successfully.'] })
  assert.deepEqual(etapas, ['baixar', 'instalar', 'conferir'])
  assert.deepEqual(linhas, ['  Pi Installer', 'Pi was installed successfully.'])
  assert.ok(rodou)
  const { comando, args, texto, env } = rodou as { comando: string; args: string[]; texto: string; env: NodeJS.ProcessEnv }
  assert.match(path.basename(comando).toLowerCase(), /^powershell\.exe$/)
  assert.ok(args.includes('-NonInteractive') && args.includes('-NoProfile'))
  assert.equal(texto.charCodeAt(0), 0xfeff, 'com BOM: o PowerShell 5.1 lê como UTF-8')
  assert.ok(texto.includes('function Read-NodeNpmInstallChoice { return $true }'))
  assert.equal(env.TERM, 'dumb')
  // O script temporário some depois.
  assert.equal(existsSync(args[args.indexOf('-File') + 1]), false)

  // Unix: pelo shell de login (o PATH de um terminal), sem perguntas.
  let unix: string[] = []
  await instalarPi({
    plataforma: 'linux',
    baixar: async () => SH,
    rodar: async (c, a) => ((unix = [c, ...a]), { codigo: 0 }),
    localizar: async () => ({ comando: '/home/x/.local/bin/pi', versao: '1.10.0' }),
    env: { SHELL: '/bin/zsh' }
  })
  assert.deepEqual(unix.slice(0, 3), ['/bin/zsh', '-lc', 'exec sh "$0"'])

  const falha = async (opcoes: Parameters<typeof instalarPi>[0]) => instalarPi({ plataforma: 'win32', baixar: async () => PS1, rodar: rodarOk, localizar: async () => ({ comando: 'pi.cmd', versao: '1' }), ...opcoes })
  const semRede = await falha({ baixar: async () => Promise.reject(new Error('getaddrinfo ENOTFOUND pi.dev')) })
  assert.equal(semRede.falha, 'baixar')
  assert.match(semRede.erro ?? '', /ENOTFOUND/)
  assert.equal((await falha({ baixar: async () => '<html></html>' })).falha, 'formato')
  const erroDoInstalador = await falha({
    rodar: async (_c, _a, o) => {
      o.aoLinha('Installing Pi...')
      o.aoLinha('error: Pi requires Node.js 22.19.0 or newer. Found v18.0.0.')
      o.aoLinha('')
      return { codigo: 1 }
    }
  })
  assert.deepEqual([erroDoInstalador.falha, erroDoInstalador.erro], ['saida', 'error: Pi requires Node.js 22.19.0 or newer. Found v18.0.0.'])
  assert.equal((await falha({ rodar: async () => Promise.reject(new Error('cancelled')) })).falha, 'cancelado')
  assert.equal((await falha({ rodar: async () => Promise.reject(new Error('timeout')) })).falha, 'tempo')
  assert.equal((await falha({ localizar: async () => ({}) })).falha, 'fora-do-path')
})

test('rodarProcesso: linhas do stdout e do stderr, e o cancelar mata o processo', async () => {
  const linhas: string[] = []
  const r = await rodarProcesso(process.execPath, ['-e', 'console.log("um"); console.error("dois"); process.stdout.write("tres")'], {
    env: process.env,
    aoLinha: (l) => linhas.push(linhaLimpa(l)),
    limiteMs: 30_000
  })
  assert.equal(r.codigo, 0)
  assert.deepEqual([...linhas].sort(), ['dois', 'tres', 'um'])

  const controle = new AbortController()
  const inicio = Date.now()
  const rodando = rodarProcesso(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { env: process.env, aoLinha: () => undefined, sinal: controle.signal, limiteMs: 60_000 })
  setTimeout(() => controle.abort(), 200)
  await assert.rejects(rodando, /cancelled/)
  assert.ok(Date.now() - inicio < 15_000, 'parou na hora')

  await assert.rejects(rodarProcesso(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { env: process.env, aoLinha: () => undefined, limiteMs: 300 }), /timeout/)
})
