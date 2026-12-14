// Gera os ícones dos provedores (assets/provedores/) com o Edge ou o Chrome em modo headless:
//  - marcas/<chave>.webp: o logotipo oficial (scripts/marcas/, lobe-icons MIT e o conjunto do ARGUS)
//    num ladrilho claro ou escuro, conforme o tom medido do logotipo (scripts/marcas/tons.json);
//  - gerados/<letra>-<cor>.webp: para provedores sem logotipo, a inicial em branco sobre um campo
//    cônico de duas cores (o mesmo desenho do ARGUS Desktop), em CORES variações por letra, para
//    cada provedor ter um ícone diferente.
// Uso: node scripts/build-icons.mjs [caminho-do-navegador]
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LADO = 96
const ESPACO = 8
const COLUNAS = 20
/** Pares de matiz (h1, h2) bem separados entre si: uma letra nunca repete a cor de outra variação. */
const CORES = [
  [212, 286], // azul → violeta
  [152, 204], // verde-água → azul
  [16, 336], // laranja → rosa
  [268, 322], // violeta → magenta
  [42, 8], // âmbar → vermelho
  [188, 132], // ciano → verde
  [346, 28], // rosa → coral
  [96, 166] // lima → esmeralda
]
const LETRAS = [...'abcdefghijklmnopqrstuvwxyz0123456789']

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

const pastaMarcas = path.join(raiz, 'scripts', 'marcas')
const tons = JSON.parse(readFileSync(path.join(pastaMarcas, 'tons.json'), 'utf8'))
const marcas = readdirSync(pastaMarcas)
  .filter((f) => /\.(svg|png)$/.test(f))
  .map((f) => ({ chave: f.replace(/\.(svg|png)$/, ''), arquivo: f }))
  .sort((a, b) => a.chave.localeCompare(b.chave))
for (const m of marcas) if (!tons[m.chave]) throw new Error(`sem tom para ${m.chave} em tons.json`)

/** Cada ladrilho: o que desenhar e onde gravar. */
const ladrilhos = [
  ...marcas.map((m) => ({ tipo: 'marca', chave: m.chave, arquivo: m.arquivo, saida: path.join('marcas', `${m.chave}.webp`) })),
  ...LETRAS.flatMap((letra) => CORES.map((cor, i) => ({ tipo: 'gerado', letra, cor, saida: path.join('gerados', `${letra}-${i}.webp`) })))
]

const posicao = (i) => ({ x: ESPACO + (i % COLUNAS) * (LADO + ESPACO), y: ESPACO + Math.floor(i / COLUNAS) * (LADO + ESPACO) })
const largura = ESPACO + COLUNAS * (LADO + ESPACO)
const altura = ESPACO + Math.ceil(ladrilhos.length / COLUNAS) * (LADO + ESPACO)

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: transparent; }
  body { position: relative; width: ${largura}px; height: ${altura}px; }
  .t { position: absolute; width: ${LADO}px; height: ${LADO}px; border-radius: ${LADO * 0.3}px; overflow: hidden; display: grid; place-items: center; }
  .claro { background: #ffffff; box-shadow: inset 0 0 0 1.5px rgba(0, 0, 0, 0.12); }
  .escuro { background: #26272b; box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.16); }
  .claro img, .escuro img { width: 72%; height: 72%; object-fit: contain; }
  .g { box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.3); }
  .g span { position: relative; color: #fff; font: 700 ${Math.round(LADO * 0.5)}px/1 "Segoe UI Variable Display", "Segoe UI", "SF Pro Display", "Inter", system-ui, sans-serif;
    letter-spacing: -0.02em; text-shadow: 0 2px 5px rgba(0, 0, 0, 0.35); text-transform: uppercase; transform: translateY(-1px); }
</style></head><body>
${ladrilhos
  .map((l, i) => {
    const { x, y } = posicao(i)
    if (l.tipo === 'marca') {
      const tom = tons[l.chave] === 'light' ? 'escuro' : 'claro'
      const src = pathToFileURL(path.join(pastaMarcas, l.arquivo)).href
      return `<div class="t ${tom}" style="left:${x}px;top:${y}px"><img src="${src}" alt=""></div>`
    }
    const [h1, h2] = l.cor
    const fundo = `radial-gradient(circle at 30% 22%, rgba(255,255,255,.42), transparent 58%),
      conic-gradient(from ${(h1 * 7) % 360}deg, hsl(${h1} 86% 56%), hsl(${h2} 84% 50%), hsl(${(h1 + 40) % 360} 90% 60%), hsl(${h1} 86% 56%))`
    return `<div class="t g" style="left:${x}px;top:${y}px;background:${fundo.replace(/\s+/g, ' ')}"><span>${l.letra}</span></div>`
  })
  .join('\n')}
</body></html>`

const temp = mkdtempSync(path.join(os.tmpdir(), 'argus-icones-'))
const pagina = path.join(temp, 'icones.html')
writeFileSync(pagina, html)

const filho = spawn(navegador, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--force-device-scale-factor=1',
  '--allow-file-access-from-files',
  '--remote-debugging-port=0',
  `--user-data-dir=${path.join(temp, 'perfil')}`,
  'about:blank'
], { stdio: 'ignore' })

const esperar = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  let porta = 0
  for (let i = 0; i < 100 && !porta; i++) {
    const arq = path.join(temp, 'perfil', 'DevToolsActivePort')
    if (existsSync(arq)) porta = Number(readFileSync(arq, 'utf8').split('\n')[0])
    if (!porta) await esperar(100)
  }
  if (!porta) throw new Error('o navegador não abriu a porta de depuração')
  const alvos = await (await fetch(`http://127.0.0.1:${porta}/json/list`)).json()
  const alvo = alvos.find((a) => a.type === 'page')
  if (!alvo) throw new Error('nenhuma página no navegador')
  const ws = new WebSocket(alvo.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let proximo = 1
  const pendentes = new Map()
  const eventos = []
  ws.onmessage = (m) => {
    const j = JSON.parse(String(m.data))
    if (j.id && pendentes.has(j.id)) {
      const { resolve, reject } = pendentes.get(j.id)
      pendentes.delete(j.id)
      if (j.error) reject(new Error(j.error.message))
      else resolve(j.result)
    } else if (j.method) eventos.push(j.method)
  }
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = proximo++
      pendentes.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: largura, height: altura, deviceScaleFactor: 1, mobile: false })
  await cdp('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  await cdp('Page.navigate', { url: pathToFileURL(pagina).href })
  const pronto = await cdp('Runtime.evaluate', {
    expression: `(async () => {
      await new Promise((r) => (document.readyState === 'complete' ? r() : addEventListener('load', r, { once: true })));
      await document.fonts.ready;
      const imgs = [...document.images];
      await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r }))));
      return imgs.filter((i) => !i.naturalWidth).map((i) => i.src);
    })()`,
    awaitPromise: true,
    returnByValue: true
  })
  const quebradas = pronto.result?.value ?? []
  if (quebradas.length) throw new Error(`imagens que não carregaram: ${quebradas.join(', ')}`)

  const destino = path.join(raiz, 'assets', 'provedores')
  rmSync(destino, { recursive: true, force: true })
  mkdirSync(path.join(destino, 'marcas'), { recursive: true })
  mkdirSync(path.join(destino, 'gerados'), { recursive: true })
  let bytes = 0
  for (const [i, l] of ladrilhos.entries()) {
    const { x, y } = posicao(i)
    const r = await cdp('Page.captureScreenshot', { format: 'webp', quality: 90, clip: { x, y, width: LADO, height: LADO, scale: 1 }, captureBeyondViewport: true })
    const dados = Buffer.from(r.data, 'base64')
    bytes += dados.length
    writeFileSync(path.join(destino, l.saida), dados)
  }
  ws.close()
  console.log(`${ladrilhos.length} ícones (${marcas.length} marcas, ${LETRAS.length * CORES.length} gerados) em ${destino}: ${(bytes / 1024).toFixed(0)} KB`)
} finally {
  filho.kill()
  await esperar(300)
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
