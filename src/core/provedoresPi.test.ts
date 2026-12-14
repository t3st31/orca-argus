// Os provedores no seletor de modelos do Orca, sem rede de verdade: ícones (um diferente para cada
// provedor), os modelos ligados, o models.json do Pi (só as entradas do ARGUS mudam) e a ponte
// local que o Pi usa (chave derivada, campos que o servidor recusa, provedor desligado).
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { CORES_GERADAS, MARCAS, caminhoDoIcone, iconeAutomatico, iconeDoCaminho, lerIcone, marcaDoProvedor, proximoIcone } from '../icones'
import { modelosAtivos, RegistroProvedores, type Provedor } from './provedores'
import { modeloParaPi, PREFIXO_PI, provedoresParaPi, sincronizarPi } from './pi'
import { ajustarCorpoOpenAi, camposRecusados, PonteAnthropic, tokenDerivado } from './ponteAnthropic'

// `orca plugin test .` roda na pasta do plugin.
const RAIZ = process.cwd()

function armazenamentoEmMemoria(): { get(c: string): Promise<unknown>; set(c: string, v: unknown): Promise<void>; dados: Record<string, unknown> } {
  const dados: Record<string, unknown> = {}
  return {
    dados,
    get: async (c) => (c in dados ? JSON.parse(JSON.stringify(dados[c])) : undefined),
    set: async (c, v) => void (dados[c] = JSON.parse(JSON.stringify(v)))
  }
}

function cofreEmMemoria(): { get(c: string): Promise<string | null>; set(c: string, v: string): Promise<void>; delete(c: string): Promise<void> } {
  const dados = new Map<string, string>()
  return { get: async (c) => dados.get(c) ?? null, set: async (c, v) => void dados.set(c, v), delete: async (c) => void dados.delete(c) }
}

test('ícones: todos os arquivos existem, a marca é reconhecida e cada personalizado ganha um diferente', () => {
  assert.ok(existsSync(path.join(RAIZ, 'orca-plugin.json')), 'rodar na pasta do plugin')
  for (const marca of MARCAS) assert.ok(existsSync(path.join(RAIZ, caminhoDoIcone(`marca:${marca}`))), `falta o ícone ${marca}`)
  for (const letra of 'abcdefghijklmnopqrstuvwxyz0123456789')
    for (let cor = 0; cor < CORES_GERADAS; cor++) assert.ok(existsSync(path.join(RAIZ, caminhoDoIcone(`gerado:${letra}:${cor}`))), `falta ${letra}-${cor}`)

  assert.equal(marcaDoProvedor({ presetId: 'openrouter', nome: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }), 'openrouter')
  assert.equal(marcaDoProvedor({ presetId: 'custom-openai', nome: 'Meu DeepSeek', baseUrl: 'https://x.example/v1' }), 'deepseek')
  // "custom-openai" não vira OpenAI: um personalizado sem marca conhecida fica com a inicial.
  assert.equal(marcaDoProvedor({ presetId: 'custom-openai', nome: 'Refuseless', baseUrl: 'https://api.refuseless.example/v1' }), null)

  // Oito personalizados (mesma letra inclusive): oito ícones diferentes.
  const usados: string[] = []
  for (const nome of ['Refuseless', 'Rapido', 'Alfa', 'Beta', 'Rede', 'Gama', 'Rota', 'Ribeira']) {
    const icone = iconeAutomatico({ id: `custom-openai-${nome}`, presetId: 'custom-openai', nome, baseUrl: `https://${nome.toLowerCase()}.example/v1` }, usados)
    assert.ok(!usados.includes(icone), `${nome} repetiu ${icone}`)
    assert.equal(lerIcone(icone)?.tipo, 'gerado')
    assert.ok(icone.startsWith(`gerado:${nome[0].toLowerCase()}:`))
    usados.push(icone)
  }
  // Com as oito cores em uso, o nono não repete a combinação de alguém da mesma letra.
  const nono = iconeAutomatico({ id: 'custom-openai-r9', presetId: 'custom-openai', nome: 'Ressaca', baseUrl: 'https://r9.example/v1' }, usados)
  assert.ok(!usados.includes(nono), nono)

  // "Trocar ícone": logotipo e cores em ciclo, pulando o que outro provedor usa.
  const p = { id: 'or', presetId: 'openrouter', nome: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }
  const segundo = proximoIcone(p, 'marca:openrouter', ['gerado:o:0'])
  assert.equal(segundo, 'gerado:o:1')
  assert.equal(proximoIcone(p, 'gerado:o:7', []), 'marca:openrouter')
  // O painel recebe caminhos e volta deles para o ícone.
  assert.equal(iconeDoCaminho(caminhoDoIcone('gerado:r:3')), 'gerado:r:3')
  assert.equal(iconeDoCaminho(caminhoDoIcone('marca:deepseek')), 'marca:deepseek')
  assert.equal(iconeDoCaminho('assets/outro.png'), null)
})

test('modelos ligados: poucos entram todos, muitos só o padrão; desmarcar tudo, ligar um, adicionar e tirar pelo nome', async () => {
  const poucos = { modelos: ['a', 'b', 'c'], modeloPadrao: 'b' }
  assert.deepEqual(modelosAtivos(poucos), ['b', 'a', 'c'], 'o padrão vem primeiro')
  const muitos = { modelos: Array.from({ length: 300 }, (_, i) => `m-${i}`), modeloPadrao: 'm-7' }
  assert.deepEqual(modelosAtivos(muitos), ['m-7'])

  const armazenamento = armazenamentoEmMemoria()
  const registro = new RegistroProvedores(armazenamento, cofreEmMemoria())
  await registro.carregar()
  let mudancas = 0
  registro.aoMudar = () => mudancas++
  const p = await registro.adicionar({ presetId: 'custom-openai', nome: 'Refuseless', baseUrl: 'https://api.refuseless.example/v1', chave: 'sk-x', modelos: muitos.modelos })
  assert.ok(lerIcone(p.icone), 'ganhou um ícone')
  assert.equal(modelosAtivos(p).length, 1, 'com 300 modelos só um entra sozinho')

  await registro.definirAtivos(p.id, [])
  assert.deepEqual(modelosAtivos(registro.obter(p.id)!), [], 'desmarcar todos vale')
  await registro.definirAtivos(p.id, ['m-200', 'nao-existe'])
  const depois = registro.obter(p.id)!
  assert.deepEqual(modelosAtivos(depois), ['m-200'], 'só os que o provedor tem')
  assert.equal(depois.modeloPadrao, 'm-200', 'o padrão passa para um ligado')

  await registro.adicionarModelo(p.id, 'org/secreto')
  assert.ok(registro.obter(p.id)!.modelos.includes('org/secreto'))
  assert.deepEqual(modelosAtivos(registro.obter(p.id)!), ['m-200', 'org/secreto'])
  await assert.rejects(registro.adicionarModelo(p.id, 'com espaco'), /model/i)

  // Nova busca na rota /models: o adicionado à mão continua, a escolha da pessoa também.
  await registro.atualizar(p.id, { modelos: ['m-200', 'm-201'] })
  const atualizado = registro.obter(p.id)!
  assert.deepEqual(atualizado.modelos, ['m-200', 'm-201', 'org/secreto'])
  assert.deepEqual(modelosAtivos(atualizado), ['m-200', 'org/secreto'])

  await registro.removerModelo(p.id, 'org/secreto')
  assert.deepEqual(modelosAtivos(registro.obter(p.id)!), ['m-200'])
  assert.ok(mudancas >= 5, 'cada mudança avisa o worker (que atualiza o Pi)')
  assert.ok(!JSON.stringify(armazenamento.dados).includes('sk-x'), 'a chave fica no cofre')
})

test('models.json do Pi: entra só o que é do ARGUS, o resto do arquivo fica igual', async () => {
  const pasta = mkdtempSync(path.join(os.tmpdir(), 'argus-pi-'))
  const arquivo = path.join(pasta, 'models.json')
  const alheio = {
    providers: {
      'argus-lauren': { baseUrl: 'https://api.example/v1', api: 'openai-completions', apiKey: 'SEGREDO-ALHEIO', models: [{ id: 'x' }] },
      'argus-orca-de-outro-pc': { baseUrl: 'http://127.0.0.1:9/o/z/v1', apiKey: 'outro', models: [] }
    },
    outroCampo: true
  }
  writeFileSync(arquivo, JSON.stringify(alheio, null, 4))

  const provedor: Provedor = {
    id: 'custom-openai-r1',
    presetId: 'custom-openai',
    nome: 'Refuseless',
    protocolo: 'openai',
    baseUrl: 'https://api.deepseek.example/v1',
    modelos: ['deepseek-v4.1-flash', 'qwen4-35b'],
    modeloPadrao: 'deepseek-v4.1-flash',
    detalhes: { 'deepseek-v4.1-flash': { contexto: 262_144, saidaMax: 65_536, raciocinio: true } },
    ativo: true,
    criadoEm: 1
  }
  const desejados = provedoresParaPi([provedor, { ...provedor, id: 'desligado', ativo: false }, { ...provedor, id: 'fora', noOrca: false }], {
    ponte: 'http://127.0.0.1:47616',
    token: (id) => tokenDerivado('token-principal', id)
  })
  assert.deepEqual(Object.keys(desejados), [`${PREFIXO_PI}custom-openai-r1`], 'desligados e "fora do Orca" não entram')
  const entrada = desejados[`${PREFIXO_PI}custom-openai-r1`]
  assert.equal(entrada.baseUrl, 'http://127.0.0.1:47616/o/custom-openai-r1/v1')
  assert.equal(entrada.apiKey, tokenDerivado('token-principal', 'custom-openai-r1'))
  assert.notEqual(entrada.apiKey, 'token-principal')
  assert.deepEqual(
    entrada.models.map((m) => m.name),
    ['Refuseless · deepseek-v4.1-flash', 'Refuseless · qwen4-35b']
  )
  assert.equal(entrada.models[0].contextWindow, 262_144)
  assert.equal(entrada.models[0].maxTokens, 65_536)
  assert.equal(entrada.compat?.thinkingFormat, 'deepseek', 'o que o Pi deduziria do endereço vai escrito')
  assert.equal(modeloParaPi('X', 'qwen4-35b', undefined).reasoning, true)
  assert.equal(modeloParaPi('X', 'ergo-1.0', undefined).reasoning, false)

  const minha = (_chave: string, valor: unknown): boolean => (valor as { apiKey?: string }).apiKey === entrada.apiKey || (valor as { apiKey?: string }).apiKey === 'velha'
  const r1 = await sincronizarPi(desejados, { pasta, minha })
  assert.equal(r1.erro, undefined)
  assert.equal(r1.mudou, true)
  const escrito = JSON.parse(readFileSync(arquivo, 'utf8'))
  assert.deepEqual(escrito.providers['argus-lauren'], alheio.providers['argus-lauren'], 'entrada de outro programa intacta')
  assert.deepEqual(escrito.providers['argus-orca-de-outro-pc'], alheio.providers['argus-orca-de-outro-pc'], 'argus-orca-* que não é deste plugin fica')
  assert.equal(escrito.outroCampo, true)
  assert.ok(escrito.providers[`${PREFIXO_PI}custom-openai-r1`])
  assert.ok(existsSync(`${arquivo}.argus-orca.bak`), 'cópia antes da primeira escrita')
  assert.ok(readFileSync(`${arquivo}.argus-orca.bak`, 'utf8').includes('SEGREDO-ALHEIO'))

  // De novo, igual: não reescreve (o Orca não reconsulta o Pi à toa).
  const r2 = await sincronizarPi(desejados, { pasta, minha })
  assert.equal(r2.mudou, false)

  // Uma entrada nossa que não vale mais sai; as alheias ficam.
  writeFileSync(arquivo, JSON.stringify({ ...escrito, providers: { ...escrito.providers, 'argus-orca-velho': { apiKey: 'velha', models: [] } } }))
  await sincronizarPi(desejados, { pasta, minha })
  const limpo = JSON.parse(readFileSync(arquivo, 'utf8'))
  assert.equal(limpo.providers['argus-orca-velho'], undefined)
  assert.ok(limpo.providers['argus-lauren'])

  // Provedor desligado depois: some do arquivo.
  await sincronizarPi({}, { pasta, minha })
  assert.equal(JSON.parse(readFileSync(arquivo, 'utf8')).providers[`${PREFIXO_PI}custom-openai-r1`], undefined)

  // JSON quebrado não é tocado.
  writeFileSync(arquivo, '{ "providers": { quebrado')
  const r3 = await sincronizarPi(desejados, { pasta, minha })
  assert.ok(r3.erro)
  assert.equal(readFileSync(arquivo, 'utf8'), '{ "providers": { quebrado')

  // Sem o Pi instalado e sem a pasta dele: não cria nada e não acusa erro.
  const semPi = path.join(pasta, 'nao-existe', 'agent')
  const r4 = await sincronizarPi(desejados, { pasta: semPi, minha, criarPasta: false })
  assert.equal(r4.erro, undefined)
  assert.equal(existsSync(semPi), false)
})

test('ponte do Pi: chave derivada, chave de verdade só no servidor, campos recusados e provedor desligado', async () => {
  // Corpo para servidores que não são a OpenAI.
  assert.deepEqual(ajustarCorpoOpenAi({ store: true, max_completion_tokens: 10, model: 'x' }, false), { model: 'x', max_tokens: 10 })
  assert.deepEqual(ajustarCorpoOpenAi({ store: true }, true), { store: true })
  assert.deepEqual(camposRecusados('Unrecognized request argument supplied: reasoning_effort', { reasoning_effort: 'high', model: 'x' }), ['reasoning_effort'])

  const recebidos: { caminho: string; autorizacao?: string; corpo?: Record<string, unknown> }[] = []
  const upstream = http.createServer(async (req, res) => {
    let bruto = ''
    for await (const parte of req) bruto += String(parte)
    const corpo = bruto ? (JSON.parse(bruto) as Record<string, unknown>) : undefined
    recebidos.push({ caminho: req.url ?? '', autorizacao: req.headers.authorization, corpo })
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ object: 'list', data: [{ id: 'falso-1' }] }))
    }
    if (corpo && 'reasoning_effort' in corpo) {
      res.writeHead(400, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: reasoning_effort' } }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'olá' } }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
  const portaUp = (upstream.address() as { port: number }).port

  const registro = new RegistroProvedores(armazenamentoEmMemoria(), cofreEmMemoria())
  await registro.carregar()
  const p = await registro.adicionar({ presetId: 'custom-openai', nome: 'Falso', baseUrl: `http://127.0.0.1:${portaUp}/v1`, chave: 'sk-de-verdade', modelos: ['falso-1'] })
  const ponte = new PonteAnthropic({ porta: 0, token: () => 'token-principal', provedores: registro, log: () => undefined })
  await ponte.iniciar()
  try {
    assert.ok(ponte.estado.ouvindo)
    const base = `${ponte.endereco}/o/${encodeURIComponent(p.id)}/v1`
    const derivado = tokenDerivado('token-principal', p.id)
    const pedido = (caminho: string, chave: string, corpo?: unknown): Promise<Response> =>
      fetch(`${base}${caminho}`, {
        method: corpo ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${chave}`, 'content-type': 'application/json' },
        body: corpo ? JSON.stringify(corpo) : undefined
      })

    assert.equal((await pedido('/models', 'errado')).status, 401)
    assert.equal((await pedido('/models', tokenDerivado('token-principal', 'outro-provedor'))).status, 401, 'o token de um provedor não abre outro')
    const modelos = await pedido('/models', derivado)
    assert.equal(modelos.status, 200)
    assert.equal(recebidos.at(-1)?.autorizacao, 'Bearer sk-de-verdade', 'o servidor recebe a chave do cofre, nunca o token')

    const r = await pedido('/chat/completions', derivado, { model: 'falso-1', stream: true, store: false, max_completion_tokens: 100, reasoning_effort: 'high', messages: [{ role: 'user', content: 'oi' }] })
    assert.equal(r.status, 200)
    assert.match(await r.text(), /olá/)
    const ultimo = recebidos.at(-1)?.corpo ?? {}
    assert.equal('reasoning_effort' in ultimo, false, 'tirou o campo recusado e tentou de novo')
    assert.equal('store' in ultimo, false)
    assert.equal(ultimo.max_tokens, 100)
    assert.equal(recebidos.filter((x) => x.caminho.endsWith('/chat/completions')).length, 2)

    await registro.atualizar(p.id, { ativo: false })
    assert.equal((await pedido('/models', derivado)).status, 403, 'provedor desligado não passa')
  } finally {
    await ponte.parar()
    upstream.close()
  }
})
