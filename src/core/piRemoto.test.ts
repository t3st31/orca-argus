// O Pi nos servidores SSH, sem servidor de verdade: o que a sondagem lê, a instalação remota
// (etapas, falhas, cancelar e tempo-limite param o instalador lá), o models.json de lá (só as
// entradas do ARGUS mudam) e o atalho `pi` para o Orca de lá. A ponte aceita os pedidos que chegam
// pelo túnel de um servidor só com o token daquele servidor. O caminho completo, com sshd, túnel e
// o instalador oficial de verdade, está no teste E2E do WSL.
import http from 'node:http'
import { assert, test } from 'orca/testing'
import { aspas, instalarPiRemoto, ligarPiParaOrca, lerSondagem, scriptLigarPi, scriptSondagem, sincronizarPiRemoto, temPi, type CanalRemoto } from './piRemoto'
import { PREFIXO_PI, type ProvedorPi } from './pi'
import { PonteAnthropic, tokenDerivado, tokenDoServidor } from './ponteAnthropic'
import { RegistroProvedores } from './provedores'

const INSTALADOR_FALSO = ['#!/bin/sh', '# instala @earendil-works/pi-coding-agent', 'pi_installer_main() {', '  echo instalando', '}', 'pi_installer_main "$@"', ''].join('\n')

const SONDAGEM_COM_PI = [
  'Bem-vindo ao servidor!',
  'ARGUS_OK=1',
  'ARGUS_OS=Linux',
  'ARGUS_HOME=/home/deploy',
  'ARGUS_SHELL=/bin/bash',
  'ARGUS_LOGIN_PATH=/home/deploy/.local/bin:/usr/local/bin:/usr/bin:/bin',
  'ARGUS_PI_DIR=/home/deploy/.pi/agent',
  'ARGUS_PI_PATH=/home/deploy/.local/bin/pi',
  'ARGUS_PI_GERENCIADO=/home/deploy/.pi/agent/bin/pi',
  'ARGUS_PI_VERSION=1.10.0\r',
  'ARGUS_MODELS=1',
  ''
].join('\n')

const SONDAGEM_SEM_PI = [
  'ARGUS_OK=1',
  'ARGUS_OS=Linux',
  'ARGUS_HOME=/home/deploy',
  'ARGUS_LOGIN_PATH=/home/deploy/.local/bin:/usr/bin:/bin',
  'ARGUS_PI_DIR=/home/deploy/.pi/agent',
  'ARGUS_PI_PATH=',
  ''
].join('\n')

test('sondagem: lê o PATH de um terminal novo, a pasta do Pi, o pi e a versão (no meio do que o shell imprime)', () => {
  const s = lerSondagem(SONDAGEM_COM_PI)
  assert.equal(s.ok, true)
  assert.equal(s.caminhoLogin, '/home/deploy/.local/bin:/usr/local/bin:/usr/bin:/bin')
  assert.equal(s.pastaPi, '/home/deploy/.pi/agent')
  assert.equal(s.pi, '/home/deploy/.local/bin/pi')
  assert.equal(s.gerenciado, '/home/deploy/.pi/agent/bin/pi')
  assert.equal(s.versao, '1.10.0')
  assert.equal(s.temModels, true)
  assert.equal(temPi(s), true)

  const sem = lerSondagem(SONDAGEM_SEM_PI)
  assert.equal(sem.ok, true)
  assert.equal(sem.pi, undefined)
  assert.equal(temPi(sem), false)

  // Servidor Windows (sem sh): não responde com os marcadores.
  const windows = lerSondagem('', "'sh' is not recognized as an internal or external command")
  assert.equal(windows.ok, false)
  assert.match(windows.erro ?? '', /not recognized/)

  // O script usa o shell interativo de login como o Orca, printf (não echo) e não depende do shell da pessoa.
  const script = scriptSondagem()
  assert.match(script, /-ilc "\$PROVA"/)
  assert.match(script, /-lc "\$PROVA"/)
  assert.match(script, /string join : \$PATH/, 'fish tem PATH em lista')
  assert.match(script, /printf 'ARGUS_LOGIN_PATH=%s\\n' "\$P"/)
  assert.ok(!/echo "ARGUS_LOGIN_PATH/.test(script), 'echo do dash estragaria barras invertidas')
})

test('aspas: texto com apóstrofo continua um argumento só no shell', () => {
  assert.equal(aspas("/home/o'neil/.pi/agent"), "'/home/o'\\''neil/.pi/agent'")
  assert.equal(aspas('simples'), "'simples'")
})

type Chamada = { comando: string; entrada?: string }

function canalDeInstalacao(opcoes: { linhas?: string[]; fim?: number; motivo?: 'tempo' | 'cancelado'; esperarCancelar?: boolean; sondagemDepois?: string }) {
  const execs: Chamada[] = []
  const fluxos: Chamada[] = []
  const canal: CanalRemoto = {
    async exec(comando, o) {
      execs.push({ comando, entrada: o?.entrada })
      if (comando.startsWith('sh -c ') && comando.includes('mktemp')) return { codigo: 0, stdout: 'ARGUS_TMP=/tmp/argus-orca-pi.Ab12Cd\n', stderr: '' }
      if (comando === 'sh -s' && o?.entrada?.includes("printf 'ARGUS_OK=1")) return { codigo: 0, stdout: opcoes.sondagemDepois ?? SONDAGEM_COM_PI, stderr: '' }
      return { codigo: 0, stdout: '', stderr: '' }
    },
    async fluxo(comando, aoLinha, o) {
      fluxos.push({ comando, entrada: o.entrada })
      if (opcoes.esperarCancelar) {
        await new Promise((r) => o.sinal?.addEventListener('abort', r, { once: true }))
        return { codigo: null, motivo: 'cancelado' }
      }
      for (const l of opcoes.linhas ?? []) aoLinha(l)
      if (opcoes.fim !== undefined) aoLinha(`ARGUS_FIM=${opcoes.fim}`)
      return { codigo: opcoes.fim ?? null, ...(opcoes.motivo ? { motivo: opcoes.motivo } : {}) }
    }
  }
  return { canal, execs, fluxos }
}

test('instalar no servidor: baixa aqui, envia, roda com o PATH de um terminal novo e confere', async () => {
  const etapas: string[] = []
  const linhas: string[] = []
  const urls: string[] = []
  const { canal, execs, fluxos } = canalDeInstalacao({ linhas: ['\u001b[32mInstalling Pi...\u001b[0m', 'Added /home/deploy/.local/bin to PATH'], fim: 0 })
  const r = await instalarPiRemoto(canal, '/home/deploy/.local/bin:/usr/bin:/bin', {
    baixar: async (url) => (urls.push(url), INSTALADOR_FALSO),
    aoProgresso: (p) => {
      if (etapas.at(-1) !== p.etapa) etapas.push(p.etapa)
      if (p.linha) linhas.push(p.linha)
    }
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(urls, ['https://pi.dev/install.sh'])
  assert.deepEqual(etapas, ['baixar', 'instalar', 'conferir'])
  assert.deepEqual(linhas, ['Installing Pi...', 'Added /home/deploy/.local/bin to PATH'], 'sem cores e sem o marcador de fim')
  assert.equal(r.sondagem?.versao, '1.10.0')

  // O instalador vai pela entrada para uma pasta temporária só da pessoa, com as perguntas respondidas.
  const envio = execs.find((e) => e.comando.includes('mktemp'))!
  assert.match(envio.comando, /umask 077/)
  assert.match(envio.entrada ?? '', /install_node_npm_interactive\(\) \{\n {2}install_node_npm standalone/)
  assert.match(envio.entrada ?? '', /prompt_start_pi\(\) \{\n {2}return 0/)
  assert.match(envio.entrada ?? '', /\npi_installer_main\n$/)
  // Roda numa sessão própria (para dar para parar tudo), com o PATH do terminal e sem terminal interativo.
  assert.equal(fluxos.length, 1)
  assert.equal(fluxos[0].comando, 'sh -s')
  assert.match(fluxos[0].entrada ?? '', /T='\/tmp\/argus-orca-pi\.Ab12Cd'/)
  assert.match(fluxos[0].entrada ?? '', /P='\/home\/deploy\/\.local\/bin:\/usr\/bin:\/bin'/)
  assert.match(fluxos[0].entrada ?? '', /setsid sh "\$T\/install\.sh" <\/dev\/null 2>&1 &/)
  assert.match(fluxos[0].entrada ?? '', /TERM=dumb NO_COLOR=1/)
  assert.match(fluxos[0].entrada ?? '', /rm -rf "\$T"/)
})

test('instalar no servidor: as falhas dizem o porquê, e cancelar ou estourar o tempo param o instalador lá', async () => {
  // Não baixou: nada vai para o servidor.
  {
    const { canal, execs } = canalDeInstalacao({ fim: 0 })
    const r = await instalarPiRemoto(canal, undefined, {
      baixar: async () => {
        throw new Error('getaddrinfo ENOTFOUND pi.dev')
      }
    })
    assert.equal(r.falha, 'baixar')
    assert.match(r.erro ?? '', /ENOTFOUND/)
    assert.equal(execs.length, 0)
  }
  // O pi.dev devolveu outra coisa: recusa em vez de rodar pela metade.
  {
    const { canal, execs } = canalDeInstalacao({ fim: 0 })
    const r = await instalarPiRemoto(canal, undefined, { baixar: async () => '<!doctype html><title>pi</title>' })
    assert.equal(r.falha, 'formato')
    assert.equal(execs.length, 0)
  }
  // O instalador parou: a linha com o erro vira o motivo.
  {
    const { canal } = canalDeInstalacao({ linhas: ['Installing Pi...', 'Error: Pi requires Node.js 22.19 or newer', 'bye'], fim: 1 })
    const r = await instalarPiRemoto(canal, undefined, { baixar: async () => INSTALADOR_FALSO })
    assert.equal(r.falha, 'saida')
    assert.match(r.erro ?? '', /requires Node\.js 22\.19/)
    assert.ok(r.ultimas.includes('bye'))
  }
  // Terminou, mas não há pi nenhum lá.
  {
    const { canal } = canalDeInstalacao({ fim: 0, sondagemDepois: SONDAGEM_SEM_PI })
    const r = await instalarPiRemoto(canal, undefined, { baixar: async () => INSTALADOR_FALSO })
    assert.equal(r.falha, 'fora-do-path')
  }
  // Cancelar: o processo do instalador (a sessão inteira dele) é parado lá e a pasta temporária some.
  {
    const { canal, execs } = canalDeInstalacao({ esperarCancelar: true })
    const controle = new AbortController()
    const promessa = instalarPiRemoto(canal, undefined, { baixar: async () => INSTALADOR_FALSO, sinal: controle.signal })
    await new Promise((r) => setTimeout(r, 30))
    controle.abort()
    const r = await promessa
    assert.equal(r.falha, 'cancelado')
    const parar = execs.find((e) => e.entrada?.includes('kill -TERM'))
    assert.ok(parar, 'mandou parar o instalador')
    assert.match(parar!.entrada ?? '', /T='\/tmp\/argus-orca-pi\.Ab12Cd'/)
    assert.match(parar!.entrada ?? '', /kill -TERM -"\$p"/)
    assert.match(parar!.entrada ?? '', /rm -rf "\$T"/)
  }
  // Tempo-limite: também para o instalador lá.
  {
    const { canal, execs } = canalDeInstalacao({ motivo: 'tempo' })
    const r = await instalarPiRemoto(canal, undefined, { baixar: async () => INSTALADOR_FALSO, limiteMs: 10 })
    assert.equal(r.falha, 'tempo')
    assert.ok(execs.some((e) => e.entrada?.includes('kill -TERM')))
  }
})

function canalDeArquivos(inicial: string | null) {
  let atual = inicial
  let copia: string | null = null
  const comandos: string[] = []
  let gravacoes = 0
  const canal: CanalRemoto = {
    async exec(comando, o) {
      comandos.push(comando)
      if (comando.includes('ARGUS_NAO_EXISTE')) return { codigo: 0, stdout: atual === null ? 'ARGUS_NAO_EXISTE\n' : `ARGUS_EXISTE\n${atual}`, stderr: '' }
      if (comando.includes('ARGUS_GRAVADO')) {
        if (atual !== null && copia === null) copia = atual
        atual = o?.entrada ?? ''
        gravacoes++
        return { codigo: 0, stdout: 'ARGUS_GRAVADO\n', stderr: '' }
      }
      throw new Error(`comando inesperado: ${comando}`)
    },
    async fluxo() {
      throw new Error('não usa')
    }
  }
  return { canal, comandos, atual: () => atual, copia: () => copia, gravacoes: () => gravacoes }
}

const entrada = (porta: number, token: string): ProvedorPi => ({
  name: 'ARGUS · Falso',
  baseUrl: `http://127.0.0.1:${porta}/o/falso/v1`,
  api: 'openai-completions',
  apiKey: token,
  models: [{ id: 'falso-1', name: 'Falso · falso-1', reasoning: false, input: ['text'], contextWindow: 128_000, maxTokens: 16_384 }]
})

test('models.json do servidor: escreve as entradas do ARGUS, guarda o resto e a cópia, e não reescreve à toa', async () => {
  const PASTA = '/home/deploy/.pi/agent'
  const minha = (chave: string, e: unknown): boolean => chave.startsWith(PREFIXO_PI) && (e as { apiKey?: string })?.apiKey === 'token-do-servidor'

  // Sem arquivo: cria.
  {
    const f = canalDeArquivos(null)
    const r = await sincronizarPiRemoto(f.canal, PASTA, { 'argus-orca-falso': entrada(47616, 'token-do-servidor') }, minha)
    assert.equal(r.erro, undefined)
    assert.equal(r.mudou, true)
    assert.equal(r.arquivo, `${PASTA}/models.json`)
    assert.deepEqual(Object.keys(JSON.parse(f.atual()!).providers), ['argus-orca-falso'])
    // A pasta vai como argumento entre aspas, não colada no script.
    assert.ok(f.comandos.every((c) => c.endsWith(` argus '${PASTA}'`)), f.comandos.join('\n'))
  }
  // Com as entradas da pessoa e uma do ARGUS que não vale mais: só a do ARGUS sai.
  {
    const original = JSON.stringify({ providers: { minha: { baseUrl: 'https://exemplo.invalid/v1', apiKey: 'sk-da-pessoa', models: [] }, 'argus-orca-velho': entrada(47616, 'token-do-servidor') } })
    const f = canalDeArquivos(original)
    const r = await sincronizarPiRemoto(f.canal, PASTA, { 'argus-orca-falso': entrada(47617, 'token-do-servidor') }, minha)
    assert.equal(r.mudou, true)
    const provedores = JSON.parse(f.atual()!).providers
    assert.deepEqual(Object.keys(provedores).sort(), ['argus-orca-falso', 'minha'])
    assert.equal(provedores.minha.apiKey, 'sk-da-pessoa')
    assert.equal(provedores['argus-orca-falso'].baseUrl, 'http://127.0.0.1:47617/o/falso/v1')
    assert.equal(f.copia(), original, 'a primeira escrita guarda o original')
    // De novo, igual: não escreve.
    const r2 = await sincronizarPiRemoto(f.canal, PASTA, { 'argus-orca-falso': entrada(47617, 'token-do-servidor') }, minha)
    assert.equal(r2.mudou, false)
    assert.equal(f.gravacoes(), 1)
    // Desligado (nada desejado): a do ARGUS sai, a da pessoa fica.
    await sincronizarPiRemoto(f.canal, PASTA, {}, minha)
    assert.deepEqual(Object.keys(JSON.parse(f.atual()!).providers), ['minha'])
  }
  // Entrada "argus-orca-*" com o token de outro computador: não é nossa, fica.
  {
    const original = JSON.stringify({ providers: { 'argus-orca-de-outro-pc': entrada(47620, 'token-de-outro-pc') } })
    const f = canalDeArquivos(original)
    await sincronizarPiRemoto(f.canal, PASTA, {}, minha)
    assert.equal(f.gravacoes(), 0)
  }
  // Arquivo que não é JSON: não toca.
  {
    const f = canalDeArquivos('{ isto não é json')
    const r = await sincronizarPiRemoto(f.canal, PASTA, { 'argus-orca-falso': entrada(47616, 'token-do-servidor') }, minha)
    assert.match(r.erro ?? '', /models\.json/)
    assert.equal(f.gravacoes(), 0)
  }
})

test('atalho para o Orca de lá: um link pi ao lado de um agente que ele já acha', async () => {
  const s = lerSondagem(SONDAGEM_COM_PI)
  const script = scriptLigarPi(s, ['claude', 'codex', 'a;rm -rf ~', 'agy'])
  assert.match(script, /for c in 'claude' 'codex' 'agy'; do/, 'nomes estranhos ficam de fora')
  assert.match(script, /ALVO='\/home\/deploy\/\.pi\/agent\/bin\/pi'/, 'aponta para o lançador da instalação gerenciada')
  assert.match(script, /case "\$f" in "\$HOME"\/\*\) ;; \*\) continue ;; esac/, 'só dentro da pasta da pessoa')
  assert.match(script, /if \[ -e "\$d\/pi" \] \|\| \[ -L "\$d\/pi" \]; then/, 'nada que já existe é trocado')

  const comandos: string[] = []
  const canal: CanalRemoto = {
    async exec(comando, o) {
      comandos.push(o?.entrada ?? '')
      return { codigo: 0, stdout: 'ARGUS_LINK=/home/deploy/.npm-global/bin/pi\n', stderr: '' }
    },
    async fluxo() {
      throw new Error('não usa')
    }
  }
  const link = await ligarPiParaOrca(canal, s, ['claude', 'antigravity', 'pi'])
  assert.equal(link, '/home/deploy/.npm-global/bin/pi')
  assert.match(comandos[0], /for c in 'claude' 'agy'; do/, 'o id do agente vira o comando dele; o próprio pi fica de fora')
  assert.equal(await ligarPiParaOrca(canal, s, ['pi']), undefined, 'sem outro agente, não há onde pôr')
})

function pedirPelaPonte(porta: number, host: string, caminho: string, token: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: porta, path: caminho, method: 'GET', headers: { host, authorization: `Bearer ${token}` } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end()
  })
}

test('ponte: o Pi de um servidor entra pelo túnel só com o token daquele servidor', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'falso-1' }] }))
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
  const portaUp = (upstream.address() as { port: number }).port
  const dados: Record<string, unknown> = {}
  const segredos = new Map<string, string>()
  const registro = new RegistroProvedores(
    { get: async (c) => dados[c], set: async (c, v) => void (dados[c] = v) },
    { get: async (c) => segredos.get(c) ?? null, set: async (c, v) => void segredos.set(c, v), delete: async (c) => void segredos.delete(c) }
  )
  await registro.carregar()
  const p = await registro.adicionar({ presetId: 'custom-openai', nome: 'Falso', baseUrl: `http://127.0.0.1:${portaUp}/v1`, chave: 'sk-de-verdade', modelos: ['falso-1'] })
  let tuneis = { portas: [47999], servidores: ['orca:vps'] }
  const ponte = new PonteAnthropic({
    porta: 0,
    token: () => 'token-principal',
    provedores: registro,
    log: () => undefined,
    tuneis: () => ({ portas: tuneis.portas, tokens: (id) => tuneis.servidores.map((h) => tokenDoServidor('token-principal', h, id)) })
  })
  await ponte.iniciar()
  try {
    const porta = ponte.estado.porta
    const caminho = `/o/${encodeURIComponent(p.id)}/v1/models`
    const doServidor = tokenDoServidor('token-principal', 'orca:vps', p.id)
    assert.notEqual(doServidor, tokenDerivado('token-principal', p.id), 'cada servidor tem o seu token')
    assert.equal(await pedirPelaPonte(porta, '127.0.0.1:47999', caminho, doServidor), 200, 'pelo túnel, com o token do servidor')
    assert.equal(await pedirPelaPonte(porta, 'localhost:47999', caminho, doServidor), 200)
    assert.equal(await pedirPelaPonte(porta, '127.0.0.1:47999', caminho, tokenDoServidor('token-principal', 'orca:outro', p.id)), 401, 'o token de outro servidor não passa')
    assert.equal(await pedirPelaPonte(porta, '127.0.0.1:48000', caminho, doServidor), 403, 'porta que não é de túnel nenhum')
    assert.equal(await pedirPelaPonte(porta, 'evil.example:47999', caminho, doServidor), 403)
    // O túnel fechou: aquela porta não vale mais, e o token daquele servidor também não.
    tuneis = { portas: [], servidores: [] }
    assert.equal(await pedirPelaPonte(porta, '127.0.0.1:47999', caminho, doServidor), 403)
    assert.equal(await pedirPelaPonte(porta, `127.0.0.1:${porta}`, caminho, doServidor), 401)
  } finally {
    await ponte.parar()
    upstream.close()
  }
})
