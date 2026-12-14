// O núcleo sem rede: plano e parecer dos modelos, relatório dos agentes no terminal, a ponte
// Anthropic → OpenAI, o ~/.ssh/config e o script que instala a chave no servidor.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { camadaDoModelo, familiaDoModelo, lerParecer, lerPlano, tarefasRepetidas } from './prompts'
import { extrairRelatorio, instrucaoDeRelatorio, marcadores } from './orcaAgentes'
import { nomeSeguro, paraOpenAi } from './ponteAnthropic'
import { ajustarTexto, lerBlocos } from './ssh/sshConfig'
import { comandoKeepaliveServidor, scriptInstalarChave } from './ssh/hosts'
import { separarReferencia } from './provedores'
import { extrairJson } from './util'
import net from 'node:net'
import { erroDoServidor, ServidorMcp } from './mcp'
import { definirIdioma, idiomaAtual } from '../i18n'

test('lerPlano aceita português e inglês, tira repetidas e respeita "só investigar"', () => {
  const plano = lerPlano(
    {
      fronts: [
        { role: 'implementer', title: 'Corrigir login', objective: 'Corrigir o fluxo de login com token expirado no backend' },
        { role: 'implementer', title: 'Corrigir login 2', objective: 'Corrigir o fluxo de login com token expirado no backend!' },
        { papel: 'test-engineer', titulo: 'Testes', objetivo: 'Escrever testes de integração para o carrinho de compras' }
      ]
    },
    4,
    false
  )
  assert.equal(plano.length, 2)
  // Sem permissão de escrita, papéis que escrevem viram pesquisa.
  assert.deepEqual(
    plano.map((f) => f.papel),
    ['researcher', 'researcher']
  )
  assert.equal(lerPlano('nada', 4, true).length, 0)
  assert.equal(lerPlano({ frentes: [{ objetivo: 'a' }, { objetivo: 'b' }, { objetivo: 'c' }] }, 2, true).length, 2)
})

test('tarefasRepetidas: 75% das palavras longas em comum', () => {
  assert.ok(tarefasRepetidas('Revisar o módulo de pagamentos e corrigir bugs', 'revisar o modulo de pagamentos e corrigir os bugs'))
  assert.ok(!tarefasRepetidas('Revisar o módulo de pagamentos e corrigir bugs', 'Escrever documentação do instalador para Windows'))
})

test('lerParecer lê o JSON do revisor (pt e en) e extrairJson tira as cercas', () => {
  const p = lerParecer(extrairJson('Aqui está:\n```json\n{"approved": false, "failures": [{"criterion": "testes", "reason": "faltam", "where": "src/a.ts", "fix": "escrever", "frente": "2"}], "summary": "quase"}\n```'))
  assert.ok(p)
  assert.equal(p.aprovado, false)
  assert.equal(p.falhas[0].frente, 2)
  assert.equal(p.resumo, 'quase')
  assert.equal(lerParecer({ resumo: 'sem decisão' }), null)
})

test('camadas e famílias dos modelos', () => {
  assert.equal(camadaDoModelo('claude-fable-5-2'), 'A')
  assert.equal(camadaDoModelo('claude-opus-5-5'), 'B')
  assert.equal(camadaDoModelo('claude-sonnet-5-5'), 'C')
  assert.equal(camadaDoModelo('claude-haiku-5-5'), 'D')
  assert.equal(camadaDoModelo('qwen2.5-coder:7b'), 'D')
  assert.equal(familiaDoModelo('openrouter/deepseek/deepseek-chat'), 'deepseek')
  assert.equal(familiaDoModelo('gpt-5.1'), 'openai')
  assert.deepEqual(separarReferencia('openrouter/anthropic/claude-sonnet-5-5'), { provedor: 'openrouter', modelo: 'anthropic/claude-sonnet-5-5' })
})

test('extrairRelatorio pega o último bloco entre marcadores e ignora o eco do prompt', () => {
  const nonce = 'abc123'
  const { inicio, fim } = marcadores(nonce)
  const saida = [
    `> ${instrucaoDeRelatorio(nonce)}`, // o prompt ecoado: marcadores no meio da frase
    'trabalhando...',
    `⏺ ${inicio}`,
    '  rascunho',
    `  ${fim}`,
    'mais trabalho',
    `│ ${inicio} │`,
    '│   Corrigi o login.   │',
    '│   Testes passando.   │',
    `│ ${fim} │`,
    '> '
  ].join('\r\n')
  const r = extrairRelatorio(saida, nonce)
  assert.ok(r)
  assert.equal(r.blocos, 2)
  assert.equal(r.texto, 'Corrigi o login.\nTestes passando.')
  assert.equal(extrairRelatorio(`> ${instrucaoDeRelatorio(nonce)}`, nonce), null)
})

test('ponte: Anthropic → OpenAI com sistema, ferramentas, resultados e conversa começando pelo usuário', () => {
  const { corpo, nomes } = paraOpenAi(
    {
      model: 'qualquer',
      max_tokens: 1000,
      stream: true,
      system: [{ type: 'text', text: 'Você é útil.' }],
      tools: [{ name: 'mcp__argus__ler arquivo', description: 'lê', input_schema: { type: 'object', properties: { p: { type: 'string' } } } }],
      tool_choice: { type: 'any' },
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__argus__ler arquivo', input: { p: 'a.txt' } }] },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'conteúdo' }] },
            { type: 'text', text: 'e agora?' }
          ]
        }
      ]
    },
    'deepseek-chat',
    false
  )
  const msgs = corpo.messages as { role: string; content?: unknown; tool_calls?: { function: { name: string; arguments: string } }[]; tool_call_id?: string }[]
  assert.deepEqual(
    msgs.map((m) => m.role),
    ['system', 'user', 'assistant', 'tool', 'user']
  )
  assert.equal(msgs[1].content, '(continue)')
  const seguro = msgs[2].tool_calls![0].function.name
  assert.match(seguro, /^[a-zA-Z0-9_-]{1,64}$/)
  assert.equal(nomes.get(seguro), 'mcp__argus__ler arquivo')
  assert.equal(seguro, nomeSeguro('mcp__argus__ler arquivo'))
  assert.equal(msgs[3].tool_call_id, 'tu_1')
  assert.equal(msgs[3].content, 'conteúdo')
  assert.equal(corpo.tool_choice, 'required')
  assert.equal(corpo.max_tokens, 1000)
  assert.deepEqual(corpo.stream_options, { include_usage: true })
  // Na API oficial da OpenAI o limite tem outro nome.
  assert.equal(paraOpenAi({ model: 'x', max_tokens: 5, messages: [{ role: 'user', content: 'oi' }] }, 'gpt-5', true).corpo.max_completion_tokens, 5)
})

test('~/.ssh/config: completa o bloco existente, cria um novo antes do "Host *" e não repete', () => {
  const original = ['Host vps', '    HostName 203.0.113.7', '    User deploy', '', 'Host *', '    ServerAliveInterval 0', ''].join('\r\n')
  const ajuste = { alias: 'vps', hostName: '203.0.113.7', user: 'deploy', keepaliveSegundos: 20 }
  const um = ajustarTexto(original, ajuste)
  assert.ok(um.includes('\r\n    ServerAliveInterval 20'), um)
  assert.ok(!/\n(?!\r)/.test(um.replace(/\r\n/g, '')), 'mantém CRLF')
  assert.equal(ajustarTexto(um, ajuste), um, 'idempotente')
  const blocos = lerBlocos(um)
  assert.equal(blocos[0].opcoes.serveraliveinterval, '20')

  const novo = ajustarTexto(original, { alias: 'outro', hostName: '198.51.100.2', user: 'root', port: 2222, keepaliveSegundos: 15, identityFile: path.join(os.homedir(), '.ssh', 'argus_orca_ed25519') })
  const ordem = lerBlocos(novo).map((b) => b.padroes[0])
  assert.deepEqual(ordem, ['vps', 'outro', '*'])
  const outro = lerBlocos(novo)[1].opcoes
  assert.equal(outro.port, '2222')
  assert.equal(outro.identityfile, '~/.ssh/argus_orca_ed25519')
  assert.equal(ajustarTexto('', ajuste).split('\n')[0], 'Host vps')
})

test('keepalive do servidor: uma linha, sem "!" (csh) e com sudo -S só quando não é root', () => {
  const comSudo = comandoKeepaliveServidor(30, false)
  assert.ok(comSudo.startsWith("sudo -S -p '' sh -c '"))
  assert.ok(!comSudo.includes('!'))
  assert.ok(!comSudo.includes('\n'))
  assert.ok(comSudo.includes('ClientAliveInterval 30'))
  assert.ok(comandoKeepaliveServidor(30, true).startsWith("sh -c '"))
})

/** Um sh POSIX para rodar o script de verdade (Git Bash no Windows). */
function acharSh(): string | null {
  if (process.platform !== 'win32') return '/bin/sh'
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
  return [path.join(pf, 'Git', 'usr', 'bin', 'sh.exe'), path.join(pf, 'Git', 'bin', 'sh.exe')].find((p) => existsSync(p)) ?? null
}

test('o script que instala a chave cria authorized_keys, não duplica e aceita aspas', () => {
  const sh = acharSh()
  if (!sh) return // sem sh POSIX nesta máquina: os outros testes cobrem a montagem
  const casa = mkdtempSync(path.join(os.tmpdir(), 'argus-chave-'))
  const publica = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK3vC3wTeste0123456789abcdefghijklmnopqrstu argus-orca@pc d'ouro"
  const rodar = (): string => {
    const r = spawnSync(sh, ['-s'], { input: scriptInstalarChave(publica), env: { ...process.env, HOME: casa.replace(/\\/g, '/') }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  assert.match(rodar(), /ARGUS_CHAVE_INSTALADA/)
  assert.match(rodar(), /ARGUS_CHAVE_JA_EXISTIA/)
  const conteudo = readFileSync(path.join(casa, '.ssh', 'authorized_keys'), 'utf8')
  assert.equal(conteudo, `${publica}\n`)
})

test('porta em uso: o aviso sai no idioma de agora, não no idioma de quando o servidor tentou ligar', async () => {
  const ocupante = net.createServer()
  await new Promise<void>((r) => ocupante.listen(0, '127.0.0.1', () => r()))
  const porta = (ocupante.address() as net.AddressInfo).port
  const antes = idiomaAtual()
  definirIdioma('pt-BR')
  const servidor = new ServidorMcp({ porta, versao: 'teste', instrucoes: '', ferramentas: () => [], log: () => undefined })
  try {
    await servidor.iniciar()
    assert.equal(servidor.estado.ouvindo, false)
    assert.equal(servidor.estado.portaEmUso, true)
    assert.match(erroDoServidor(servidor.estado) ?? '', /já está em uso/)
    definirIdioma('en')
    const emIngles = erroDoServidor(servidor.estado) ?? ''
    assert.match(emIngles, new RegExp(`port ${porta} is already used`))
    assert.ok(!/já|porta|programa/.test(emIngles), emIngles)
    definirIdioma('es')
    assert.match(erroDoServidor(servidor.estado) ?? '', /ya lo usa otro programa/)
  } finally {
    definirIdioma(antes)
    await servidor.parar()
    await new Promise((r) => ocupante.close(() => r(undefined)))
  }
})
