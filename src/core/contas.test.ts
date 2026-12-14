// A troca de conta do Codex e do Claude Code sem o Orca de verdade: a lista de `orca account list`,
// o limite pelo uso medido e pela mensagem no terminal, e a troca para a conta livre.
import { assert, test } from 'orca/testing'
import { definirIdioma, idiomaAtual } from '../i18n'
import { agenteDeConta, contaEmUso, lerContas, limiteNoTerminal, limitePeloUso, retornoDaMensagem, TrocaDeContas } from './contas'

// Segunda-feira, 14/12/2026, 15:00 no fuso do PC.
const AGORA = new Date(2026, 11, 14, 15, 0, 0).getTime()
const HORA = 3_600_000

function lista(opcoes: { usoCodex?: number; ativa?: string; lida?: string } = {}) {
  const ativa = opcoes.ativa ?? 'c-plus'
  return {
    codex: {
      accounts: [
        { id: 'c-plus', email: 'pessoa@example.com', workspaceLabel: 'Personal', providerAccountId: 'acc-plus' },
        { id: 'c-team', email: 'pessoa@example.com', workspaceLabel: 'Team', providerAccountId: 'acc-team' }
      ],
      activeAccountId: ativa,
      systemDefault: { providerAccountId: 'acc-plus' }
    },
    claude: {
      accounts: [{ id: 'k1', email: 'pessoa@example.com', organizationName: "pessoa@example.com's Organization", organizationUuid: 'org-1' }],
      activeAccountId: null,
      systemDefaultOrganizationUuid: 'org-1'
    },
    rateLimits: {
      codex: {
        status: 'ok',
        session: { usedPercent: opcoes.usoCodex ?? 100, resetsAt: AGORA + 2 * HORA },
        weekly: { usedPercent: 40, resetsAt: AGORA + 5 * 24 * HORA },
        usageMetadata: { readingAccount: { accountId: opcoes.lida ?? ativa } },
        updatedAt: AGORA - 60_000
      },
      // O Orca não conseguiu ler o uso: não é limite da conta.
      claude: { status: 'error', failureKind: 'rate-limited' }
    }
  }
}

test('lerContas: rótulos, conta do sistema e o limite pelo uso medido', () => {
  const lidos = lerContas(lista())
  const codex = lidos.find((a) => a.agente === 'codex')!
  const claude = lidos.find((a) => a.agente === 'claude')!
  assert.deepEqual(
    codex.contas.map((c) => c.rotulo),
    ['pessoa@example.com · Personal', 'pessoa@example.com · Team']
  )
  assert.equal(claude.contas[0].rotulo, 'pessoa@example.com', '"<email>\'s Organization" não repete o e-mail')
  assert.equal(contaEmUso(claude), 'k1', 'o login do sistema é a conta com a mesma organização')
  assert.deepEqual(limitePeloUso(codex, AGORA), { ate: AGORA + 2 * HORA, janela: 'sessao' })
  assert.equal(limitePeloUso(claude, AGORA), null)
  // Leitura de outra conta (acabou de trocar) ou abaixo de 100%: não é limite.
  assert.equal(limitePeloUso(lerContas(lista({ lida: 'c-team' })).find((a) => a.agente === 'codex')!, AGORA), null)
  assert.equal(limitePeloUso(lerContas(lista({ usoCodex: 99 })).find((a) => a.agente === 'codex')!, AGORA), null)
  assert.equal(agenteDeConta('codex'), 'codex')
  assert.equal(agenteDeConta('claude'), 'claude')
  assert.equal(agenteDeConta('pi'), null)
})

test('a mensagem de limite no terminal e quando a conta volta', () => {
  assert.equal(retornoDaMensagem('Claude AI usage limit reached|1797208496', AGORA), 1797208496000)
  assert.equal(retornoDaMensagem("You've hit your usage limit. Try again in 2 hours 30 minutes.", AGORA), AGORA + 2.5 * HORA)
  assert.equal(retornoDaMensagem('5-hour limit reached ∙ resets 5pm', AGORA), AGORA + 2 * HORA)
  // Segunda 15h, "volta segunda 10h": a próxima segunda.
  assert.equal(retornoDaMensagem('Weekly limit reached ∙ resets Mon 10am', AGORA), AGORA + 7 * 24 * HORA - 5 * HORA)

  const saida = ['> refatorar o login', '⏺ Lendo src/auth.ts', '', "  ⎿  You've hit your weekly limit · resets Mon 10am"].join('\n')
  const achada = limiteNoTerminal(saida, AGORA)
  assert.ok(achada)
  assert.equal(achada.semanal, true)
  assert.equal(achada.ate, AGORA + 7 * 24 * HORA - 5 * HORA)
  // Só as últimas linhas contam; "context limit" é outra coisa.
  const antiga = ['5-hour limit reached ∙ resets 5pm', ...Array.from({ length: 40 }, (_, i) => `linha ${i}`)].join('\n')
  assert.equal(limiteNoTerminal(antiga, AGORA), null)
  assert.equal(limiteNoTerminal('Context limit reached: /compact or /clear to continue', AGORA), null)
})

test('TrocaDeContas: troca para a livre, não repete, respeita a conta de abertura do terminal e o desligado', async () => {
  const idiomaAntes = idiomaAtual()
  definirIdioma('pt-BR')
  try {
    let estado = lista()
    const selecionados: [string, string][] = []
    const avisos: string[] = []
    const dados: Record<string, unknown> = {}
    const troca = new TrocaDeContas({
      listar: async () => estado,
      selecionar: async (agente, conta) => {
        selecionados.push([agente, conta])
        if (agente === 'codex') estado = { ...lista({ ativa: conta, usoCodex: 10 }) }
      },
      armazenamento: { get: async (c) => dados[c], set: async (c, v) => void (dados[c] = JSON.parse(JSON.stringify(v))) },
      log: () => undefined,
      avisar: (titulo, corpo) => void avisos.push(`${titulo}: ${corpo}`),
      agora: () => AGORA
    })
    await troca.carregar()

    // A conta do Codex em uso está em 100% da sessão: passa para a Team.
    await troca.verificar()
    assert.deepEqual(selecionados, [['codex', 'c-team']])
    assert.ok(avisos.some((a) => a.startsWith('Codex: conta trocada')), avisos.join('\n'))
    const depois = await troca.estado()
    const codex = depois.agentes.find((a) => a.agente === 'codex')!
    assert.equal(codex.contas.find((c) => c.id === 'c-plus')?.limitadaAte, AGORA + 2 * HORA)
    assert.equal(codex.contas.find((c) => c.id === 'c-team')?.emUso, true)
    assert.ok(depois.historico.some((h) => /trocou de pessoa@example\.com · Personal para pessoa@example\.com · Team/.test(h.texto)), JSON.stringify(depois.historico))
    assert.ok(JSON.stringify(dados).includes('c-plus'), 'a marca de limite fica guardada')

    // Verificar de novo não troca outra vez.
    await troca.verificar()
    assert.equal(selecionados.length, 1)

    // O Claude Code só tem uma conta: avisa que não há livre e não troca.
    const r = await troca.aoLimite('claude', { linha: 'Claude AI usage limit reached|1797208496', ate: 1797208496000, semanal: false }, 't-claude')
    assert.equal(r.trocou, false)
    assert.ok(avisos.some((a) => a.startsWith('Claude Code: todas as contas no limite')), avisos.join('\n'))

    // Um terminal aberto na conta antiga mostra o limite depois da troca: o limite é daquela conta,
    // e a conta em uso (livre) segue; nada de trocar de novo.
    estado = lista({ ativa: 'c-plus', usoCodex: 10 })
    const outra = new TrocaDeContas({
      listar: async () => estado,
      selecionar: async (agente, conta) => {
        selecionados.push([agente, conta])
        estado = lista({ ativa: conta, usoCodex: 10 })
      },
      armazenamento: { get: async () => undefined, set: async () => undefined },
      log: () => undefined,
      avisar: () => undefined,
      agora: () => AGORA
    })
    await outra.estado(true)
    outra.registrarLancamento('codex', 't1')
    await outra.usar('codex', 'c-team')
    const antes = selecionados.length
    const mensagem = { linha: "You've hit your usage limit · resets 5pm", ate: AGORA + 2 * HORA, semanal: false }
    const r2 = await outra.aoLimite('codex', mensagem, 't1')
    assert.deepEqual(r2, { trocou: true, para: 'pessoa@example.com · Team' })
    assert.equal(selecionados.length, antes, 'não selecionou de novo')
    assert.equal(outra.limitadaAte('codex', 'c-plus'), AGORA + 2 * HORA)
    // A mesma mensagem no mesmo terminal conta uma vez só.
    assert.deepEqual(await outra.aoLimite('codex', mensagem, 't1'), r2)

    // Desligado: marca o limite, mas não troca.
    estado = lista({ ativa: 'c-plus' })
    const desligada = new TrocaDeContas({
      listar: async () => estado,
      selecionar: async (agente, conta) => void selecionados.push([agente, conta]),
      armazenamento: { get: async () => ({ ligado: false }), set: async () => undefined },
      log: () => undefined,
      avisar: () => undefined,
      agora: () => AGORA
    })
    await desligada.carregar()
    const total = selecionados.length
    await desligada.verificar()
    assert.equal(selecionados.length, total)
    assert.equal(desligada.limitadaAte('codex', 'c-plus'), AGORA + 2 * HORA)
  } finally {
    definirIdioma(idiomaAntes)
  }
})
