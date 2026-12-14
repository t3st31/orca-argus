// Gera assets/cover.png (1600×1000) a partir de scripts/cover.html com o Edge ou o Chrome em modo
// headless. Uso: node scripts/build-cover.mjs [caminho-do-navegador]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const candidatos = [
  process.argv[2],
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean)
const navegador = candidatos.find((c) => existsSync(c))
if (!navegador) throw new Error('Edge/Chrome não encontrado: passe o caminho como argumento')

const perfil = mkdtempSync(path.join(os.tmpdir(), 'argus-capa-'))
const saida = path.join(raiz, 'assets', 'cover.png')
try {
  execFileSync(navegador, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--user-data-dir=${perfil}`,
    '--window-size=1600,1000',
    `--screenshot=${saida}`,
    pathToFileURL(path.join(raiz, 'scripts', 'cover.html')).href
  ], { stdio: 'inherit' })
} finally {
  rmSync(perfil, { recursive: true, force: true })
}
console.log(`${saida}: ${statSync(saida).size} bytes`)
