// As ferramentas do ARGUS para os agentes de um servidor SSH, sem servidor de verdade: o registro
// em cada agente (Claude Code pelo CLI, Codex num bloco do config.toml, os de JSON no arquivo de
// cada um, só a entrada "argus-orca" muda), o conjunto de ferramentas que um servidor recebe (os
// outros servidores sim, este computador não) e a ponte atendendo o /mcp só com o token do servidor.
import http from 'node:http'
import { assert, test } from 'orca/testing'
import { blocoCodex, destinosJson, mesclarCodex, mesclarJsonMcp, registrarMcp, tirarMcp } from './mcpRemoto'
import { lerSondagem, type CanalRemoto } from './piRemoto'
import { criarFerramentas, instrucoesParaServidor, SO_NESTE_COMPUTADOR, Trabalhos, type DepsFerramentas } from './ferramentas'
import { atenderMcp } from './mcp'
import { PonteAnthropic, tokenMcpDoServidor } from './ponteAnthropic'
import { RegistroProvedores } from './provedores'

const URL_MCP = 'http://127.0.0.1:47616/mcp'
const CAB = { Authorization: 'Bearer token-do-vps' }

test('Codex: um bloco marcado no fim do config.toml, trocado quando a porta muda e tirado sem mexer no resto', () => {
  const original = 'model = "gpt-5.5"\n\n[mcp_servers.outro]\ncommand = "outro"\n'
  const bloco = blocoCodex(URL_MCP, CAB)
  assert.match(bloco, /^\[mcp_servers\.argus-orca\]$/m)
  assert.match(bloco, /^url = "http:\/\/127\.0\.0\.1:47616\/mcp"$/m)
  assert.match(bloco, /^http_headers = \{ "Authorization" = "Bearer token-do-vps" \}$/m)

  const com = mesclarCodex(original, bloco).novo!
  assert.ok(com.startsWith(original.trimEnd()), 'o que a pessoa tinha fica igual, no começo')
  assert.ok(com.endsWith(`${bloco}\n`), 'o bloco vai no fim (uma tabela no fim não prende chaves soltas)')
  assert.deepEqual(mesclarCodex(com, bloco), {}, 'igual: não reescreve')

  // Porta nova: o bloco é trocado, não duplicado.
  const novo = mesclarCodex(com, blocoCodex('http://127.0.0.1:47617/mcp', CAB)).novo!
  assert.equal(novo.split('[mcp_servers.argus-orca]').length, 2)
  assert.match(novo, /47617/)
  assert.ok(!/47616/.test(novo))

  // Tirar: volta ao que era.
  assert.equal(mesclarCodex(novo, null).novo, original)
  assert.deepEqual(mesclarCodex(original, null), {}, 'sem o bloco, tirar não reescreve')
  assert.deepEqual(mesclarCodex(null, null), {})
  // Arquivo novo.
  assert.equal(mesclarCodex(null, bloco).novo, `${bloco}\n`)
  // Uma tabela argus-orca que não é do ARGUS: não duplica (o TOML ficaria inválido).
  assert.match(mesclarCodex('[mcp_servers.argus-orca]\ncommand = "x"\n', bloco).erro ?? '', /did not write/)
})

test('agentes de JSON: só a entrada argus-orca muda, no lugar e no formato de cada agente', () => {
  const s = { home: '/home/deploy', xdgConfig: undefined }
  const d = Object.fromEntries(destinosJson(s).map((x) => [x.agente, x]))
  assert.equal(d.gemini.arquivo, '/home/deploy/.gemini/settings.json')
  assert.equal(d.antigravity.arquivo, '/home/deploy/.gemini/config/mcp_config.json')
  assert.equal(d.opencode.arquivo, '/home/deploy/.config/opencode/opencode.json')
  assert.equal(d.amp.arquivo, '/home/deploy/.config/amp/settings.json')
  // O Gemini lê "url" como SSE: streamable HTTP é httpUrl. O Antigravity usa serverUrl.
  assert.deepEqual(d.gemini.entrada(URL_MCP, CAB), { httpUrl: URL_MCP, headers: CAB })
  assert.deepEqual(d.antigravity.entrada(URL_MCP, CAB), { serverUrl: URL_MCP, headers: CAB })

  // Gemini com as configurações e outro servidor da pessoa.
  const gemini = JSON.stringify({ theme: 'Dracula', mcpServers: { meu: { command: 'meu-mcp' } } })
  const com = JSON.parse(mesclarJsonMcp(gemini, d.gemini.caminho, d.gemini.entrada(URL_MCP, CAB)).novo!)
  assert.equal(com.theme, 'Dracula')
  assert.deepEqual(com.mcpServers.meu, { command: 'meu-mcp' })
  assert.deepEqual(com.mcpServers['argus-orca'], { httpUrl: URL_MCP, headers: CAB })
  assert.deepEqual(mesclarJsonMcp(JSON.stringify(com), d.gemini.caminho, d.gemini.entrada(URL_MCP, CAB)), {}, 'igual: não reescreve')
  // Tirar: a da pessoa fica.
  const sem = JSON.parse(mesclarJsonMcp(JSON.stringify(com), d.gemini.caminho, null).novo!)
  assert.deepEqual(Object.keys(sem.mcpServers), ['meu'])
  assert.deepEqual(mesclarJsonMcp(gemini, d.gemini.caminho, null), {}, 'nada nosso: não reescreve')

  // OpenCode 1 (mcp direto) e 2 (mcp.servers).
  const v1 = JSON.parse(mesclarJsonMcp(JSON.stringify({ mcp: { meu: { type: 'local', command: ['x'] } } }), d.opencode.caminho, d.opencode.entrada(URL_MCP, CAB)).novo!)
  assert.deepEqual(v1.mcp['argus-orca'], { type: 'remote', url: URL_MCP, headers: CAB, enabled: true })
  const v2 = JSON.parse(mesclarJsonMcp(JSON.stringify({ mcp: { servers: { meu: { type: 'local', command: ['x'] } } } }), d.opencode.caminho, d.opencode.entrada(URL_MCP, CAB)).novo!)
  assert.deepEqual(Object.keys(v2.mcp.servers).sort(), ['argus-orca', 'meu'])
  // Amp guarda numa chave com ponto.
  const amp = JSON.parse(mesclarJsonMcp(null, d.amp.caminho, d.amp.entrada(URL_MCP, CAB)).novo!)
  assert.deepEqual(amp['amp.mcpServers']['argus-orca'], { url: URL_MCP, headers: CAB })

  // JSON com comentários ou estrutura estranha: o arquivo da pessoa não é tocado.
  assert.match(mesclarJsonMcp('{ // comentário\n "a": 1 }', d.gemini.caminho, d.gemini.entrada(URL_MCP, CAB)).erro ?? '', /not plain JSON/)
  assert.match(mesclarJsonMcp('{"mcpServers": []}', d.gemini.caminho, d.gemini.entrada(URL_MCP, CAB)).erro ?? '', /not an object/)
})

/** Um servidor de mentira: arquivos num mapa e o CLI do Claude respondendo ao script. */
function servidorFalso(arquivos: Record<string, string>, opcoes: { claudeFalha?: boolean } = {}) {
  const scripts: string[] = []
  const canal: CanalRemoto = {
    async exec(comando, o) {
      if (comando === 'sh -s') {
        scripts.push(o?.entrada ?? '')
        return { codigo: 0, stdout: opcoes.claudeFalha ? 'Error: invalid configuration\nARGUS_FIM=1\n' : 'Added HTTP MCP server argus-orca to user config\nARGUS_FIM=0\n', stderr: '' }
      }
      const arquivo = /argus '([^']+)'$/.exec(comando)?.[1] ?? ''
      if (comando.includes('ARGUS_NAO_EXISTE')) return { codigo: 0, stdout: arquivo in arquivos ? `ARGUS_EXISTE\n${arquivos[arquivo]}` : 'ARGUS_NAO_EXISTE\n', stderr: '' }
      if (comando.includes('ARGUS_GRAVADO')) {
        arquivos[arquivo] = o?.entrada ?? ''
        return { codigo: 0, stdout: 'ARGUS_GRAVADO\n', stderr: '' }
      }
      throw new Error(`inesperado: ${comando}`)
    },
    async fluxo() {
      throw new Error('não usa')
    }
  }
  return { canal, scripts, arquivos }
}

const SONDAGEM = [
  'ARGUS_OK=1',
  'ARGUS_HOME=/home/deploy',
  'ARGUS_LOGIN_PATH=/home/deploy/.local/bin:/usr/bin:/bin',
  'ARGUS_PI_DIR=/home/deploy/.pi/agent',
  'ARGUS_CODEXHOME=',
  'ARGUS_XDGCONFIG=',
  'ARGUS_CMD_claude=/home/deploy/.local/bin/claude',
  'ARGUS_CMD_codex=/usr/local/bin/codex',
  'ARGUS_CMD_antigravity=/home/deploy/.local/bin/agy',
  ''
].join('\n')

test('registrar no servidor: Claude Code pelo CLI, Codex e Antigravity nos arquivos, e só os agentes instalados', async () => {
  const s = lerSondagem(SONDAGEM)
  assert.deepEqual(Object.keys(s.comandos).sort(), ['antigravity', 'claude', 'codex'])
  const f = servidorFalso({ '/home/deploy/.codex/config.toml': 'model = "gpt-5.5"\n' })
  const r = await registrarMcp(f.canal, s, URL_MCP, 'token-do-vps')
  assert.deepEqual(
    r.map((x) => [x.agente, x.ok]),
    [
      ['claude', true],
      ['codex', true],
      ['antigravity', true]
    ]
  )
  // Claude: tira o antigo e adiciona pelo CLI, no escopo do usuário, com o PATH de um terminal novo.
  const script = f.scripts[0]
  assert.match(script, /P='\/home\/deploy\/\.local\/bin:\/usr\/bin:\/bin'/)
  assert.match(script, /"\$C" mcp remove argus-orca -s user/)
  assert.match(script, /"\$C" mcp add-json argus-orca '\{"type":"http","url":"http:\/\/127\.0\.0\.1:47616\/mcp","headers":\{"Authorization":"Bearer token-do-vps"\}\}' -s user/)
  assert.match(f.arquivos['/home/deploy/.codex/config.toml'], /^model = "gpt-5\.5"\n\n# >>> ARGUS for Orca/)
  assert.deepEqual(JSON.parse(f.arquivos['/home/deploy/.gemini/config/mcp_config.json']).mcpServers['argus-orca'], { serverUrl: URL_MCP, headers: CAB })
  assert.equal('/home/deploy/.gemini/settings.json' in f.arquivos, false, 'sem o Gemini instalado, o arquivo dele não é criado')

  // O CLI do Claude recusou: os outros seguem, e o motivo vem junto.
  const g = servidorFalso({}, { claudeFalha: true })
  const r2 = await registrarMcp(g.canal, s, URL_MCP, 'token-do-vps')
  assert.equal(r2.find((x) => x.agente === 'claude')?.ok, false)
  assert.match(r2.find((x) => x.agente === 'claude')?.erro ?? '', /invalid configuration/)
  assert.equal(r2.find((x) => x.agente === 'codex')?.ok, true)

  // Tirar: some de todos (o CLI do Claude só remove).
  const antes = f.scripts.length
  await tirarMcp(f.canal, s)
  assert.match(f.scripts[antes], /mcp remove argus-orca -s user/)
  assert.ok(!f.scripts[antes].includes('add-json'))
  assert.equal(f.arquivos['/home/deploy/.codex/config.toml'], 'model = "gpt-5.5"\n')
  assert.deepEqual(JSON.parse(f.arquivos['/home/deploy/.gemini/config/mcp_config.json']).mcpServers, {})
})

function depsFalsas(): DepsFerramentas {
  const hostsLista = [
    { id: 'local', nome: 'meu-pc', origem: 'local', estado: 'local', manter: false },
    { id: 'orca:vps', nome: 'MINHA VPS', origem: 'orca', host: '203.0.113.10', porta: 22, usuario: 'deploy', estado: 'conectado', manter: true },
    { id: 'orca:build', nome: 'build', origem: 'orca', host: '203.0.113.11', porta: 22, usuario: 'deploy', estado: 'conectado', manter: true }
  ]
  const resolver = (ref: string) => {
    const r = ref.toLowerCase()
    const h = hostsLista.find((x) => x.id === ref || x.nome.toLowerCase() === r) ?? (['local', 'pc'].includes(r) ? hostsLista[0] : undefined)
    if (!h) throw new Error(`host not found: ${ref}`)
    return h
  }
  return {
    hosts: { listar: () => hostsLista, resolver, lado: (id: string) => ({ tipo: id === 'local' ? 'local' : 'ssh', id }) } as unknown as DepsFerramentas['hosts'],
    orquestrador: { iniciar: async () => ({ id: 'm1', estado: 'planejando' }) } as unknown as DepsFerramentas['orquestrador'],
    provedores: { listar: () => [] } as unknown as DepsFerramentas['provedores'],
    trabalhos: new Trabalhos(),
    agentes: async () => [],
    hostsLiberados: () => true
  }
}

test('ferramentas vistas de um servidor: os outros servidores sim, este computador e o Orca daqui não', async () => {
  const deps = depsFalsas()
  const daqui = criarFerramentas(deps).map((f) => f.nome)
  const chamador = { hostId: 'orca:vps', nome: 'MINHA VPS' }
  const doServidor = criarFerramentas(deps, chamador)
  const nomes = doServidor.map((f) => f.nome)
  for (const n of SO_NESTE_COMPUTADOR) {
    assert.ok(daqui.includes(n), `${n} existe aqui`)
    assert.ok(!nomes.includes(n), `${n} não vai para o servidor`)
  }
  assert.ok(nomes.includes('argus_host_exec') && nomes.includes('argus_host_copy') && nomes.includes('argus_hosts') && nomes.includes('argus_subagents'))

  const usar = (nome: string, args: Record<string, unknown>) => doServidor.find((f) => f.nome === nome)!.executar(args, new AbortController().signal)
  // A lista marca onde o agente está e o computador como fora de alcance.
  const lista = JSON.parse((await usar('argus_hosts', {})) as string) as { id: string; this_server?: boolean; reachable?: boolean }[]
  assert.equal(lista.find((h) => h.id === 'orca:vps')?.this_server, true)
  assert.equal(lista.find((h) => h.id === 'local')?.reachable, false)
  // Este computador: recusado em comandos, arquivos e cópias (de e para).
  for (const [nome, args] of [
    ['argus_host_exec', { host: 'local', command: 'whoami' }],
    ['argus_host_read', { host: 'pc', path: 'C:/segredo.txt' }],
    ['argus_host_copy', { from_host: 'orca:build', from_path: '/x', to_host: 'local', to_dir: 'C:/' }],
    ['argus_host_copy', { from_host: 'local', from_path: 'C:/x', to_host: 'orca:build', to_dir: '/tmp' }]
  ] as const) {
    await assert.rejects(usar(nome, args), /not reachable from agents running on an SSH server/)
  }
  // Missões a partir do servidor: só pelos modelos.
  await assert.rejects(usar('argus_mission_start', { request: 'x', mode: 'orca' }), /mode "api"/)
  assert.match((await usar('argus_mission_start', { request: 'x' })) as string, /"mission_id": "m1"/)
  assert.match(instrucoesParaServidor(chamador), /reached from the SSH server "MINHA VPS"/)
})

test('ponte: o /mcp de um servidor só com o token daquele servidor, e com as ferramentas de servidor', async () => {
  const dados: Record<string, unknown> = {}
  const registro = new RegistroProvedores({ get: async (c) => dados[c], set: async (c, v) => void (dados[c] = v) }, { get: async () => null, set: async () => undefined, delete: async () => undefined })
  await registro.carregar()
  const deps = depsFalsas()
  const servidores = ['orca:vps']
  const ponte = new PonteAnthropic({
    porta: 0,
    token: () => 'token-principal',
    provedores: registro,
    log: () => undefined,
    tuneis: () => ({
      portas: [47999],
      tokens: () => [],
      mcp: {
        servidorDoToken: (token) => servidores.find((h) => tokenMcpDoServidor('token-principal', h) === token) ?? null,
        atender: (req, res, hostId) =>
          atenderMcp(req, res, {
            versao: 'teste',
            instrucoes: instrucoesParaServidor({ hostId, nome: 'MINHA VPS' }),
            ferramentas: () => criarFerramentas(deps, { hostId, nome: 'MINHA VPS' }),
            log: () => undefined
          })
      }
    })
  })
  await ponte.iniciar()
  const rpc = (token: string, corpo: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> =>
    new Promise((resolve, reject) => {
      const texto = JSON.stringify(corpo)
      const req = http.request(
        { host: '127.0.0.1', port: ponte.estado.porta, path: '/mcp', method: 'POST', headers: { host: '127.0.0.1:47999', authorization: `Bearer ${token}`, 'content-type': 'application/json' } },
        (res) => {
          let bruto = ''
          res.on('data', (d) => (bruto += d))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, json: bruto ? (JSON.parse(bruto) as Record<string, unknown>) : null }))
        }
      )
      req.on('error', reject)
      req.end(texto)
    })
  try {
    const token = tokenMcpDoServidor('token-principal', 'orca:vps')
    const inicio = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    assert.equal(inicio.status, 200)
    assert.match(JSON.stringify(inicio.json), /reached from the SSH server/)
    const lista = await rpc(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const nomes = ((lista.json?.result as { tools: { name: string }[] }).tools ?? []).map((x) => x.name)
    assert.ok(nomes.includes('argus_host_exec'))
    assert.ok(!nomes.includes('argus_spawn_agent'))
    assert.equal((await rpc(tokenMcpDoServidor('token-principal', 'orca:outro'), { jsonrpc: '2.0', id: 3, method: 'tools/list' })).status, 401, 'o token de outro servidor não passa')
    assert.equal((await rpc('token-principal', { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 401, 'nem o token principal da ponte')
  } finally {
    await ponte.parar()
  }
})

test('agente sem o comando no PATH, mas com a configuração lá (a cópia que o Orca roda): também recebe as ferramentas', async () => {
  const s = lerSondagem(['ARGUS_OK=1', 'ARGUS_HOME=/home/deploy', 'ARGUS_CFG_codex=1', 'ARGUS_CFG_droid=1', ''].join('\n'))
  assert.deepEqual(s.comandos, {})
  assert.deepEqual(s.configs, { codex: true, droid: true })
  const f = servidorFalso({})
  const r = await registrarMcp(f.canal, s, URL_MCP, 'token-do-vps')
  assert.deepEqual(r.map((x) => [x.agente, x.ok]), [
    ['codex', true],
    ['droid', true]
  ])
  assert.match(f.arquivos['/home/deploy/.codex/config.toml'], /^\[mcp_servers\.argus-orca\]$/m)
  assert.deepEqual(JSON.parse(f.arquivos['/home/deploy/.factory/mcp.json']).mcpServers['argus-orca'], { type: 'http', url: URL_MCP, headers: CAB })
  assert.equal(f.scripts.length, 0, 'sem o CLI do Claude, nada do Claude')
  assert.equal(Object.keys(f.arquivos).length, 2, 'nenhum arquivo de agente que não existe lá')
})
