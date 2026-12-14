// O painel Hosts com um worker de mentira: o aviso dos hosts que pedem senha, o "senha uma vez
// só" (passos ao vivo, senha apagada no fim, o clique que falta no Orca) e a cópia entre hosts.
import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as hosts from './hosts'
import type { EntradaPublica, HostPublico } from './protocol'

const LOCAL: HostPublico = { id: 'local', nome: 'Este computador', origem: 'local', estado: 'local', manter: false }
const VPS: HostPublico = {
  id: 'orca:abc',
  nome: 'VPS',
  origem: 'orca',
  host: '203.0.113.7',
  porta: 22,
  usuario: 'root',
  orcaId: 'abc',
  orcaConectado: true,
  orcaPedeSenha: true,
  orcaReconectaAoIniciar: true,
  estado: 'desconectado',
  manter: false
}
const BUILD: HostPublico = { id: 'cfg:build', nome: 'build', origem: 'ssh-config', host: '198.51.100.4', porta: 2222, usuario: 'ci', alias: 'build', estado: 'conectado', manter: true, conectadoDesde: Date.now() - 3_600_000, plataforma: 'linux' }

const ENTRADAS: EntradaPublica[] = [
  { nome: 'app', caminho: '/root/app', tipo: 'pasta', tamanho: 4096, modificado: Date.now() - 86_400_000 },
  { nome: 'dados.sql', caminho: '/root/dados.sql', tipo: 'arquivo', tamanho: 2_500_000, modificado: Date.now() - 3_600_000 },
  { nome: 'notas.md', caminho: '/root/notas.md', tipo: 'arquivo', tamanho: 120, modificado: Date.now() }
]

/** `find` compara o texto inteiro do componente (título, descrição e filhos): procura por "contém". */
const contem = (texto: string): RegExp => new RegExp(texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

const pedidos = (host: ReturnType<typeof mockHost>, nome: string): unknown[] =>
  (host.callsOf('plugin.request') as { name: string; input?: unknown }[]).filter((c) => c.name === nome).map((c) => c.input)

test('senha uma vez só: passos ao vivo, senha apagada e o clique que falta no Orca', async () => {
  let lista: HostPublico[] = [LOCAL, VPS, BUILD]
  let postar: ((passo: string) => Promise<void>) | null = null
  const host = mockHost({
    requests: {
      'geral.idioma': null,
      'hosts.listar': () => ({ hosts: lista, orcaLido: true }),
      'arquivos.trabalhos': [],
      'hosts.semSenha': async (input) => {
        assert.equal(input.senha, 'senha-do-vps')
        assert.equal(input.keepaliveServidor, true)
        void postar?.('instalarChave')
        await new Promise((r) => setTimeout(r, 20))
        lista = lista.map((h) => (h.id === VPS.id ? { ...h, semSenhaEm: Date.now(), orcaPedeSenha: true } : h))
        return {
          ok: true,
          chave: 'C:/Users/x/.ssh/id_ed25519',
          reconectarNoOrca: true,
          passos: [
            { passo: 'chaveReusada', ok: true, detalhe: 'C:/Users/x/.ssh/id_ed25519' },
            { passo: 'login', ok: true },
            { passo: 'instalarChave', ok: true, detalhe: 'Chave instalada.' },
            { passo: 'keepaliveServidor', ok: true },
            { passo: 'sshConfig', ok: true, detalhe: 'Já estava certo.' },
            { passo: 'teste', ok: true }
          ]
        }
      }
    }
  })
  const view = await mount(hosts, { host, locale: 'pt-BR' })
  postar = (passo) => view.post('semSenha.passo', { id: VPS.id, passo: { passo, ok: true } })
  assert.ok(view.find({ text: contem('Hosts que pedem senha toda vez') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('Pede senha') }))

  // O host pede senha e o plugin não entrou: o campo já aparece aberto, sem procurar botão.
  assert.ok(view.find({ text: contem('Este servidor pede senha (root)') }), view.summary().join('\n'))
  // (o botão que abre o formulário fica só no host que já entra: o "build")
  assert.equal(view.findAll({ role: 'button', text: 'Senha uma vez só' }).length, 1)
  await view.type({ label: 'Senha do servidor' }, 'senha-do-vps')
  await view.toggle({ label: 'Também impedir que o servidor derrube conexões paradas' })
  await view.press({ role: 'button', text: 'Entrar e configurar sem senha' })

  assert.ok(view.find({ text: contem('Pronto: este host entra sem senha') }), view.summary().join('\n'))
  assert.ok(view.find({ text: contem('Falta um clique no Orca') }))
  assert.ok(view.find({ text: /✓ Instalar a chave no servidor/ }))
  assert.equal(view.valueOf({ label: 'Senha do servidor' }), '', 'a senha não fica no painel')
  assert.equal(JSON.stringify(view.persisted).includes('senha-do-vps'), false, 'nem em nada persistido')
  assert.ok(view.find({ text: contem('Sem senha') }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('arquivos: navega, marca e copia do VPS para o build (servidor para servidor)', async () => {
  const host = mockHost({
    requests: {
      'geral.idioma': null,
      'hosts.listar': { hosts: [LOCAL, VPS, BUILD], orcaLido: true },
      'arquivos.trabalhos': [],
      'arquivos.listar': (input) => ({ caminho: input.caminho === '~' ? '/root' : input.caminho, entradas: input.caminho === '~' ? ENTRADAS : [], truncado: false }),
      'arquivos.ler': { caminho: '/root/notas.md', tamanho: 120, truncado: false, binario: false, texto: '# Notas\nolá' },
      'arquivos.copiar': { trabalhos: ['job-1'] }
    }
  })
  const view = await mount(hosts, { host, locale: 'pt-BR' })
  await view.select({ label: 'Hosts e arquivos' }, 'arquivos')
  await view.select({ label: 'Host' }, VPS.id)
  assert.deepEqual(view.rowsOf({ label: 'Conteúdo da pasta' }), ['app', 'dados.sql', 'notas.md'])

  await view.activateRow({ label: 'Conteúdo da pasta' }, 'notas.md')
  assert.ok(view.find({ text: contem('Prévia: notas.md') }), view.summary().join('\n'))

  await view.selectRows({ label: 'Conteúdo da pasta' }, ['app', 'dados.sql'])
  assert.ok(view.find({ text: contem('2 item(ns) marcado(s)') }))
  await view.select({ label: 'Host de destino' }, BUILD.id)
  await view.type({ label: 'Pasta de destino' }, '/srv/backup')
  await view.press({ role: 'button', text: 'Copiar' })
  const enviado = pedidos(host, 'arquivos.copiar')[0] as { origem: { host: string; caminho: string }[]; destino: { host: string; caminho: string }; ignorar: string[] }
  assert.deepEqual(enviado.origem, [
    { host: VPS.id, caminho: '/root/app' },
    { host: VPS.id, caminho: '/root/dados.sql' }
  ])
  assert.deepEqual(enviado.destino, { host: BUILD.id, caminho: '/srv/backup' })
  assert.ok(enviado.ignorar.includes('node_modules'))

  await view.post('trabalho.mudou', { trabalho: { id: 'job-1', tipo: 'copy', estado: 'ok', inicio: Date.now() - 2000, fim: Date.now(), resultado: 'Copiado para build:/srv/backup/app (4 KB).', titulo: 'VPS:/root/app → build:/srv/backup' } })
  assert.ok(view.find({ text: /Copiado para build/ }), view.summary().join('\n'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('sem acesso por chave: o erro vira explicação e "Só conectar" entra com a senha', async () => {
  const SEM_ACESSO: HostPublico = {
    id: 'man:vps',
    nome: 'Servidor do projeto',
    origem: 'manual',
    host: '203.0.113.9',
    porta: 22,
    usuario: 'deploy',
    estado: 'sem-acesso',
    erro: 'All configured authentication methods failed',
    manter: false
  }
  let lista: HostPublico[] = [LOCAL, SEM_ACESSO]
  let tentativas = 0
  const host = mockHost({
    requests: {
      'geral.idioma': null,
      'hosts.listar': () => ({ hosts: lista, orcaLido: true }),
      'arquivos.trabalhos': [],
      'hosts.conectar': (input) => {
        tentativas++
        if (input.senha !== 'senha-certa') throw hostError('action_failed', 'O servidor recusou a senha. Confira a senha e o usuário.')
        const { erro: _erro, ...semErro } = SEM_ACESSO
        const conectado: HostPublico = { ...semErro, estado: 'conectado', comSenha: true, conectadoDesde: Date.now() }
        lista = [LOCAL, conectado]
        return conectado
      }
    }
  })
  const view = await mount(hosts, { host, locale: 'en' })
  // Not the raw ssh2 text: what happened and what to do.
  assert.ok(view.find({ text: contem('The server refused key sign-in') }), view.summary().join('\n'))
  assert.equal(view.find({ text: contem('All configured authentication methods failed') }), null)
  assert.ok(view.find({ text: contem('This server asks for a password (deploy)') }))
  assert.equal(view.find({ role: 'button', text: 'Just connect now' })?.disabled, true, 'needs the password first')

  await view.type({ label: 'Server password' }, 'errada')
  await view.press({ role: 'button', text: 'Just connect now' })
  assert.ok(view.find({ text: contem('O servidor recusou a senha') }), view.summary().join('\n'))
  assert.equal(view.valueOf({ label: 'Server password' }), '', 'the password is cleared after each try')

  await view.type({ label: 'Server password' }, 'senha-certa')
  await view.press({ role: 'button', text: 'Just connect now' })
  assert.equal(tentativas, 2)
  assert.ok(view.find({ text: 'Connected' }), view.summary().join('\n'))
  assert.ok(view.find({ text: 'Signed in with the password (this session only)' }))
  assert.equal(view.find({ text: contem('This server asks for a password') }), null, 'connected: the form closes')
  assert.equal(JSON.stringify(view.persisted).includes('senha-certa'), false)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
