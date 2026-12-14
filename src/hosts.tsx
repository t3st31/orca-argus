// Painel Hosts: os hosts SSH (do Orca, do ~/.ssh/config e os adicionados aqui), o "senha uma vez
// só", a ligação direta entre servidores e um navegador de arquivos que copia entre quaisquer
// dois hosts. Sem build: o Orca transpila ao abrir.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  CodeView,
  Collapsible,
  EmptyState,
  env,
  IconButton,
  Input,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  update,
  type PanelContext,
  type TableRow,
  type Tone
} from 'orca'
import type { EntradaPublica, HostPublico, PassoPublico, TrabalhoPublico } from './protocol'
import { normalizarIdioma, t as traduzir, type Chave, type Params } from './i18n'
import { pedir } from './pedir'

// Lido a cada uso: o Orca define env.locale quando o painel abre, depois de o módulo carregar.
const idioma = (): ReturnType<typeof normalizarIdioma> => normalizarIdioma(env.locale)
const t = (chave: Chave, params?: Params): string => traduzir(chave, params, idioma())

/** O que "Pular node_modules, .git e caches" deixa de fora numa cópia. */
const PULAR_COMUNS = ['node_modules', '.git', '__pycache__', '.venv', '.cache', '.next', '.turbo', '.pytest_cache', '.mypy_cache']

type ResultadoSemSenha = { ok: boolean; erro?: string; chave?: string; reconectarNoOrca: boolean }
type ResultadoLigacao = { ok: boolean; passos: PassoPublico[]; alias?: string; erro?: string }
type Previa = { caminho: string; tamanho: number; truncado: boolean; binario: boolean; texto?: string }

// ---------- estado ----------

const aba = atom('hosts.aba', 'hosts', { persist: 'plugin' })
const erro = atom<string | null>(null)
const ocupado = atom<Record<string, boolean>>({})

const lista = atom<HostPublico[]>([])
/** Até a primeira lista chegar o painel diz "carregando", não "nenhum host". */
const listaCarregada = atom(false)
const orcaLido = atom(true)
const motivoOrca = atom<string | undefined>(undefined)

const formAberto = atom<string | null>(null)
// Senhas: só nesta execução do painel (atom sem chave) e apagadas depois de cada tentativa.
const senha = atom('')
const senhaSudo = atom('')
const keepaliveServidor = atom(false)
const passos = atom<Record<string, PassoPublico[]>>({})
const resultados = atom<Record<string, ResultadoSemSenha>>({})
/** Erro do último Conectar / Só conectar de cada host, mostrado no próprio cartão. */
const errosHost = atom<Record<string, string>>({})

const novoHost = atom({ nome: '', host: '', porta: '22', usuario: '' })
const ligacao = atom({ origem: '', destino: '' })
const resultadoLigacao = atom<ResultadoLigacao | null>(null)

const hostArq = atom('hosts.arqHost', 'local', { persist: 'plugin' })
const caminhoArq = atom('hosts.arqCaminho', '~', { persist: 'plugin' })
const caminhoDigitado = atom('~')
const caminhoReal = atom('')
const entradas = atom<EntradaPublica[]>([])
const truncado = atom(false)
const carregandoPasta = atom(false)
const erroPasta = atom<string | null>(null)
const marcados = atom<string[]>([])
const previa = atom<Previa | null>(null)
const novaPasta = atom('')
const destinoHost = atom('hosts.destinoHost', '', { persist: 'plugin' })
const destinoPasta = atom('hosts.destinoPasta', '', { persist: 'plugin' })
const pularComuns = atom('hosts.pularComuns', true, { persist: 'plugin' })
const trabalhos = atom<TrabalhoPublico[]>([])

// ---------- ações ----------

async function acao(chave: string, fazer: () => Promise<unknown>): Promise<void> {
  update(ocupado, (o) => ({ ...o, [chave]: true }))
  set(erro, null)
  try {
    await fazer()
  } catch (e) {
    set(erro, (e as Error)?.message || String(e))
  } finally {
    update(ocupado, (o) => ({ ...o, [chave]: false }))
  }
}

const estaOcupado = (chave: string): boolean => read(ocupado)[chave] === true

async function carregarHosts(atualizar = false): Promise<void> {
  const r = await pedir('hosts.listar', { atualizar }, { timeoutMs: 60_000 })
  set(lista, r.hosts)
  set(listaCarregada, true)
  set(orcaLido, r.orcaLido)
  set(motivoOrca, r.motivoOrca)
}

async function carregarTrabalhos(): Promise<void> {
  set(
    trabalhos,
    (await pedir('arquivos.trabalhos')).filter((x) => x.tipo === 'copy')
  )
}

async function abrirPasta(host: string, caminho: string): Promise<void> {
  set(carregandoPasta, true)
  set(erroPasta, null)
  try {
    const r = await pedir('arquivos.listar', { host, caminho: caminho.trim() || '~' }, { timeoutMs: 60_000 })
    set(entradas, r.entradas)
    set(truncado, r.truncado)
    set(caminhoReal, r.caminho)
    set(caminhoArq, r.caminho)
    set(caminhoDigitado, r.caminho)
    set(marcados, [])
    set(previa, null)
  } catch (e) {
    set(erroPasta, (e as Error)?.message || String(e))
  } finally {
    set(carregandoPasta, false)
  }
}

async function verArquivo(host: string, caminho: string): Promise<void> {
  set(erroPasta, null)
  try {
    set(previa, await pedir('arquivos.ler', { host, caminho }, { timeoutMs: 60_000 }))
  } catch (e) {
    set(erroPasta, (e as Error)?.message || String(e))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('hosts.mudou', ({ hosts }) => {
      set(lista, hosts)
      set(listaCarregada, true)
    }),
    plugin.on('semSenha.passo', ({ id, passo }) => update(passos, (p) => ({ ...p, [id]: [...(p[id] ?? []), passo] }))),
    plugin.on('trabalho.mudou', ({ trabalho }) => {
      if (trabalho.tipo !== 'copy') return
      update(trabalhos, (l) => [trabalho, ...l.filter((x) => x.id !== trabalho.id)].sort((a, b) => b.inicio - a.inicio).slice(0, 60))
      // Terminou uma cópia para a pasta aberta: mostra o que chegou.
      if (trabalho.estado === 'ok' && read(destinoHost) === read(hostArq) && read(destinoPasta) === read(caminhoReal)) void abrirPasta(read(hostArq), read(caminhoReal))
    })
  )
  void pedir('geral.idioma', { idioma: idioma() }).catch(() => undefined)
  void carregarHosts().catch((e) => set(erro, String(e?.message ?? e)))
  void carregarTrabalhos().catch(() => undefined)
  set(caminhoDigitado, read(caminhoArq))
  if (read(aba) === 'arquivos') void abrirPasta(read(hostArq), read(caminhoArq))
}

// ---------- utilitários de tela ----------

function tomDoHost(estado: HostPublico['estado']): Tone {
  if (estado === 'conectado') return 'success'
  if (estado === 'conectando' || estado === 'reconectando') return 'accent'
  if (estado === 'sem-acesso') return 'warning'
  if (estado === 'erro') return 'danger'
  return 'neutral'
}

function endereco(h: HostPublico): string {
  if (h.origem === 'local') return t('h.origem.local')
  const base = `${h.usuario ? `${h.usuario}@` : ''}${h.host ?? ''}${h.porta && h.porta !== 22 ? `:${h.porta}` : ''}`
  return h.alias && h.alias !== h.host ? `${base} · ${h.alias}` : base
}

function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return n === 0 ? '0 B' : ''
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`
}

/** Pasta acima, para caminhos do Windows (C:\a\b) e POSIX (/a/b). */
function pastaAcima(caminho: string): string {
  const windows = /^[a-zA-Z]:([\\/]|$)/.test(caminho)
  if (windows) {
    const partes = caminho.replace(/[\\/]+$/, '').split(/[\\/]+/)
    if (partes.length <= 1) return `${partes[0]}\\`
    partes.pop()
    return partes.length === 1 ? `${partes[0]}\\` : partes.join('\\')
  }
  const limpo = caminho.replace(/\/+$/, '')
  const i = limpo.lastIndexOf('/')
  return i <= 0 ? '/' : limpo.slice(0, i)
}

const LINGUAGENS: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  py: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'powershell',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  scss: 'scss',
  html: 'html',
  xml: 'xml',
  sql: 'sql',
  php: 'php',
  rb: 'ruby',
  swift: 'swift',
  lua: 'lua'
}

function linguagem(caminho: string): string | undefined {
  const nome = caminho.split(/[\\/]/).pop() ?? ''
  if (/^dockerfile$/i.test(nome)) return 'dockerfile'
  const ext = nome.includes('.') ? nome.split('.').pop()!.toLowerCase() : ''
  return LINGUAGENS[ext]
}

function ErroGlobal() {
  const e = read(erro)
  if (!e) return null
  return (
    <Callout tone="danger" title={t('geral.erro')} icon="error">
      <Stack gap="xs">
        <Text size="sm">{e.slice(0, 2000)}</Text>
        <Row>
          <Button size="sm" variant="ghost" onPress={() => set(erro, null)}>
            {t('geral.fechar')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function ListaDePassos({ itens }: { itens: PassoPublico[] }) {
  if (!itens.length) return null
  return (
    <Stack gap="xs">
      {itens.map((p, i) => (
        <Text key={`p${i}`} size="sm" tone={p.ok ? 'success' : 'danger'}>
          {p.ok ? '✓' : '✗'} {t(`passo.${p.passo}` as Chave)}
          {p.detalhe ? ` — ${p.detalhe.slice(0, 600)}` : ''}
        </Text>
      ))}
    </Stack>
  )
}

// ---------- hosts ----------

function definirErroHost(id: string, texto: string | null): void {
  update(errosHost, (e) => {
    const copia = { ...e }
    if (texto) copia[id] = texto
    else delete copia[id]
    return copia
  })
}

/** Conectar (só por chave) ou "Só conectar" (com a senha digitada, guardada só na memória do worker). */
async function conectarHost(id: string, comSenha: boolean): Promise<void> {
  const chave = comSenha ? `ss:${id}` : `con:${id}`
  update(ocupado, (o) => ({ ...o, [chave]: true }))
  definirErroHost(id, null)
  try {
    await pedir('hosts.conectar', comSenha ? { id, senha: read(senha) } : { id }, { timeoutMs: 60_000 })
  } catch (e) {
    definirErroHost(id, (e as Error)?.message || String(e))
  } finally {
    if (comSenha) {
      set(senha, '')
      set(senhaSudo, '')
    }
    update(ocupado, (o) => ({ ...o, [chave]: false }))
  }
  await carregarHosts().catch(() => undefined)
}

async function configurarSemSenha(id: string): Promise<void> {
  definirErroHost(id, null)
  // O formulário pode ter aberto sozinho (host pedindo senha): fica aberto para mostrar o resultado.
  set(formAberto, id)
  await acao(`ss:${id}`, async () => {
    update(passos, (p) => ({ ...p, [id]: [] }))
    update(resultados, (r) => {
      const copia = { ...r }
      delete copia[id]
      return copia
    })
    try {
      const r = await pedir(
        'hosts.semSenha',
        { id, senha: read(senha), keepaliveServidor: read(keepaliveServidor), senhaSudo: read(senhaSudo) || undefined },
        { timeoutMs: 120_000 }
      )
      update(passos, (p) => ({ ...p, [id]: r.passos }))
      update(resultados, (x) => ({ ...x, [id]: { ok: r.ok, erro: r.erro, chave: r.chave, reconectarNoOrca: r.reconectarNoOrca } }))
    } finally {
      set(senha, '')
      set(senhaSudo, '')
    }
    await carregarHosts()
  })
}

function FormSemSenha({ h, pedindo }: { h: HostPublico; pedindo: boolean }) {
  const rodando = estaOcupado(`ss:${h.id}`)
  const r = read(resultados)[h.id]
  const temSenha = read(senha).length > 0
  return (
    <Box border={pedindo ? 'warning' : true} radius="md" padding="sm" gap="sm">
      <Text size="sm" weight="semibold">
        {pedindo ? t('h.formTitulo', { usuario: h.usuario ?? '' }) : t('h.semSenhaBotao')}
      </Text>
      <Text size="sm" muted>
        {t('h.ssExplica')}
      </Text>
      <Input label={t('h.ssSenha')} type="password" value={read(senha)} disabled={rodando} onChange={(v) => set(senha, v)} onSubmit={() => void configurarSemSenha(h.id)} />
      <Checkbox label={t('h.ssKeepalive')} description={t('h.ssKeepaliveDescricao')} checked={read(keepaliveServidor)} disabled={rodando} onChange={(v) => set(keepaliveServidor, v)} />
      {read(keepaliveServidor) && <Input label={t('h.ssSudo')} type="password" value={read(senhaSudo)} disabled={rodando} onChange={(v) => set(senhaSudo, v)} />}
      <Row gap="sm" align="center" wrap>
        <Button tone="accent" variant="solid" icon="check" disabled={rodando} onPress={() => void configurarSemSenha(h.id)}>
          {rodando ? t('h.ssRodando') : t('h.ssBotao')}
        </Button>
        <Button variant="outline" icon="play" disabled={rodando || !temSenha} tooltip={t('h.soConectarDica')} onPress={() => void conectarHost(h.id, true)}>
          {t('h.soConectar')}
        </Button>
        {rodando && <Spinner label={t('h.ssRodando')} labelHidden />}
      </Row>
      <ListaDePassos itens={read(passos)[h.id] ?? []} />
      {r &&
        (r.ok ? (
          <Stack gap="sm">
            <Callout tone="success" icon="check" title={t('h.ssOkTitulo')}>
              <Text size="sm">{t('h.ssOkTexto', { chave: r.chave ?? '' })}</Text>
            </Callout>
            {r.reconectarNoOrca && (
              <Callout tone="warning" icon="info" title={t('h.ssOrcaTitulo')}>
                <Text size="sm">{t('h.ssOrcaTexto')}</Text>
              </Callout>
            )}
          </Stack>
        ) : (
          <Callout tone="danger" icon="error" title={t('h.ssFalhouTitulo')}>
            <Text size="sm">{(r.erro ?? '').slice(0, 2000)}</Text>
          </Callout>
        ))}
    </Box>
  )
}

function CartaoHost({ h }: { h: HostPublico }) {
  const conectado = h.estado === 'conectado' || h.estado === 'reconectando'
  const pedeSenha = !!h.orcaPedeSenha && !h.semSenhaEm
  // O servidor recusou a chave, ou o Orca diz que ele pede senha e o plugin ainda não entrou:
  // o campo de senha já aparece aberto, sem precisar achar o botão.
  const pedindo = h.estado === 'sem-acesso' || (pedeSenha && !conectado && h.estado !== 'conectando')
  const aberto = read(formAberto) === h.id || pedindo
  const erroDoCartao = read(errosHost)[h.id]
  return (
    <Card title={h.nome} description={endereco(h)}>
      <Stack gap="sm">
        <Row gap="xs" wrap>
          <Badge tone={tomDoHost(h.estado)}>{t(`estadoHost.${h.estado}` as Chave)}</Badge>
          <Badge tone="neutral">{t(`h.origem.${h.origem}` as Chave)}</Badge>
          {h.orcaId && h.orcaConectado !== undefined && h.orcaConectado !== null && (
            <Badge tone={h.orcaConectado ? 'success' : 'neutral'}>{h.orcaConectado ? t('h.orcaConectado') : t('h.orcaDesconectado')}</Badge>
          )}
          {pedeSenha && <Badge tone="warning">{t('h.pedeSenha')}</Badge>}
          {!!h.semSenhaEm && <Badge tone="success">{t('h.semSenha')}</Badge>}
          {h.comSenha && conectado && <Badge tone="accent">{t('h.comSenha')}</Badge>}
          {h.orcaReconectaAoIniciar === false && <Badge tone="warning">{t('h.reconectaDesligado')}</Badge>}
        </Row>
        {h.estado === 'sem-acesso' ? (
          <Text size="sm" tone="warning">
            {t('h.semAcessoTexto')}
          </Text>
        ) : (
          h.erro && (
            <Text size="sm" tone={h.estado === 'reconectando' ? 'warning' : 'danger'}>
              {h.erro.slice(0, 1000)}
            </Text>
          )
        )}
        {erroDoCartao && erroDoCartao !== h.erro && (
          <Text size="sm" tone="danger">
            {erroDoCartao.slice(0, 1000)}
          </Text>
        )}
        {h.orcaReconectaAoIniciar === false && (
          <Text size="xs" muted>
            {t('h.reconectaDesligadoTexto')}
          </Text>
        )}
        {h.estado === 'conectado' && h.conectadoDesde && (
          <Text size="xs" muted>
            {t('h.conectadoDesde')} <RelativeTime at={h.conectadoDesde} format="short" />
            {h.plataforma ? ` · ${t('h.sistema')}: ${h.plataforma}` : ''}
          </Text>
        )}
        {h.impressaoHost && (
          <Text size="xs" muted truncate>
            {t('h.impressao')}: {h.impressaoHost}
          </Text>
        )}
        <Row gap="xs" wrap>
          {conectado ? (
            <Button size="sm" variant="outline" icon="stop" onPress={() => void acao(`con:${h.id}`, () => pedir('hosts.desconectar', { id: h.id }))}>
              {t('h.desconectar')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              icon="play"
              disabled={estaOcupado(`con:${h.id}`) || h.estado === 'conectando'}
              onPress={() => void conectarHost(h.id, false)}
            >
              {pedindo ? t('h.tentarDeNovo') : t('h.conectar')}
            </Button>
          )}
          {!pedindo && (
            <Button size="sm" variant={pedeSenha ? 'solid' : 'outline'} tone={pedeSenha ? 'accent' : 'neutral'} icon="zap" onPress={() => set(formAberto, read(formAberto) === h.id ? null : h.id)}>
              {t('h.semSenhaBotao')}
            </Button>
          )}
          {h.origem === 'manual' && (
            <IconButton
              icon="delete"
              label={t('h.remover')}
              variant="ghost"
              tone="danger"
              onPress={() => void acao(`rm:${h.id}`, async () => (await pedir('hosts.remover', { id: h.id }), await carregarHosts()))}
            />
          )}
        </Row>
        <Switch label={t('h.manter')} checked={h.manter} onChange={(v) => void acao(`manter:${h.id}`, () => pedir('hosts.manter', { id: h.id, manter: v }))} />
        {aberto && <FormSemSenha h={h} pedindo={pedindo} />}
      </Stack>
    </Card>
  )
}

function AdicionarServidor() {
  const n = read(novoHost)
  const porta = Number(n.porta || 22)
  return (
    <Collapsible title={t('h.addTitulo')} description={t('h.addDescricao')}>
      <Stack gap="sm">
        <Input label={t('h.addNome')} value={n.nome} onChange={(v) => update(novoHost, (x) => ({ ...x, nome: v }))} />
        <Input label={t('h.addHost')} placeholder="203.0.113.10" value={n.host} onChange={(v) => update(novoHost, (x) => ({ ...x, host: v }))} />
        <Row gap="sm">
          <Input label={t('h.addUsuario')} placeholder="root" value={n.usuario} onChange={(v) => update(novoHost, (x) => ({ ...x, usuario: v }))} />
          <Input label={t('h.addPorta')} value={n.porta} invalid={!Number.isInteger(porta) || porta < 1 || porta > 65535} onChange={(v) => update(novoHost, (x) => ({ ...x, porta: v.replace(/\D/g, '') }))} />
        </Row>
        <Row>
          <Button
            icon="add"
            disabled={!n.host.trim() || !n.usuario.trim() || estaOcupado('addHost')}
            onPress={() =>
              void acao('addHost', async () => {
                const h = await pedir('hosts.adicionar', { nome: n.nome || undefined, host: n.host, porta, usuario: n.usuario })
                set(novoHost, { nome: '', host: '', porta: '22', usuario: '' })
                await carregarHosts()
                set(formAberto, h.id)
              })
            }
          >
            {t('h.addBotao')}
          </Button>
        </Row>
      </Stack>
    </Collapsible>
  )
}

function LigarServidores({ remotos }: { remotos: HostPublico[] }) {
  const l = read(ligacao)
  const r = read(resultadoLigacao)
  const opcoes = remotos.map((h) => ({ value: h.id, label: `${h.nome} (${endereco(h)})`.slice(0, 200) }))
  return (
    <Collapsible title={t('h.ligarTitulo')} description={t('h.ligarDescricao')}>
      {remotos.length < 2 ? (
        <Text size="sm" muted>
          {t('h.ligarPrecisaDois')}
        </Text>
      ) : (
        <Stack gap="sm">
          <Select label={t('h.ligarOrigem')} value={l.origem} placeholder={t('arqp.escolhaHost')} options={opcoes} onChange={(v) => update(ligacao, (x) => ({ ...x, origem: v }))} />
          <Select label={t('h.ligarDestino')} value={l.destino} placeholder={t('arqp.escolhaHost')} options={opcoes.filter((o) => o.value !== l.origem)} onChange={(v) => update(ligacao, (x) => ({ ...x, destino: v }))} />
          <Row gap="sm" align="center">
            <Button
              icon="link"
              tone="accent"
              disabled={!l.origem || !l.destino || l.origem === l.destino || estaOcupado('ligar')}
              onPress={() =>
                void acao('ligar', async () => {
                  set(resultadoLigacao, null)
                  set(resultadoLigacao, await pedir('hosts.ligar', { origem: l.origem, destino: l.destino }, { timeoutMs: 120_000 }))
                })
              }
            >
              {estaOcupado('ligar') ? t('h.ligarRodando') : t('h.ligarBotao')}
            </Button>
            {estaOcupado('ligar') && <Spinner label={t('h.ligarRodando')} labelHidden />}
          </Row>
          {r && <ListaDePassos itens={r.passos} />}
          {r &&
            (r.ok ? (
              <Callout tone="success" icon="check" title={t('h.ligarBotao')}>
                <Text size="sm">{t('h.ligarOk', { alias: r.alias ?? '' })}</Text>
              </Callout>
            ) : (
              <Callout tone="danger" icon="error" title={t('h.ssFalhouTitulo')}>
                <Text size="sm">{t('h.ligarFalhou', { erro: (r.erro ?? '').slice(0, 1500) })}</Text>
              </Callout>
            ))}
        </Stack>
      )}
    </Collapsible>
  )
}

function AbaHosts() {
  const todos = read(lista)
  const remotos = todos.filter((h) => h.origem !== 'local')
  const pedem = remotos.filter((h) => h.orcaPedeSenha && !h.semSenhaEm)
  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm">
        <Text size="sm" muted>
          {t('h.explica')}
        </Text>
        <IconButton icon="refresh" label={t('geral.atualizar')} variant="ghost" disabled={estaOcupado('hosts')} onPress={() => void acao('hosts', () => carregarHosts(true))} />
      </Row>
      {pedem.length > 0 && (
        <Callout tone="warning" icon="warning" title={t('h.pedemSenhaTitulo')}>
          <Text size="sm">{t('h.pedemSenhaTexto', { nomes: pedem.map((h) => h.nome).join(', ') })}</Text>
        </Callout>
      )}
      {!read(orcaLido) && (
        <Text size="xs" muted>
          {t('h.orcaNaoLido', { motivo: read(motivoOrca) ?? '' })}
        </Text>
      )}
      {!read(listaCarregada) ? (
        <Spinner label={t('geral.carregando')} />
      ) : remotos.length === 0 ? (
        <EmptyState icon="globe" title={t('h.nenhum')} description={t('h.nenhumTexto')} />
      ) : (
        <Stack gap="sm">
          {remotos.map((h) => (
            <CartaoHost key={h.id} h={h} />
          ))}
        </Stack>
      )}
      <AdicionarServidor />
      <LigarServidores remotos={remotos} />
    </Stack>
  )
}

// ---------- arquivos ----------

function acaoNaLinha(nome: string): void {
  const e = read(entradas).find((x) => x.nome === nome)
  if (!e) return
  const host = read(hostArq)
  if (e.tipo === 'pasta') void abrirPasta(host, e.caminho)
  else if (e.tipo === 'link')
    void abrirPasta(host, e.caminho).then(() => {
      // Link para arquivo: abrir como pasta falha; então mostra o conteúdo.
      if (read(erroPasta)) void verArquivo(host, e.caminho)
    })
  else void verArquivo(host, e.caminho)
}

function copiarMarcados(): void {
  void acao('copiar', async () => {
    const porNome = new Map(read(entradas).map((e) => [e.nome, e.caminho]))
    const origem = read(marcados)
      .map((nome) => porNome.get(nome))
      .filter((c): c is string => !!c)
      .map((caminho) => ({ host: read(hostArq), caminho }))
    await pedir('arquivos.copiar', {
      origem,
      destino: { host: read(destinoHost), caminho: read(destinoPasta).trim() },
      ignorar: read(pularComuns) ? PULAR_COMUNS : []
    })
    set(marcados, [])
    await carregarTrabalhos()
  })
}

function PreviaArquivo({ p }: { p: Previa }) {
  const nome = p.caminho.split(/[\\/]/).pop() ?? p.caminho
  return (
    <Card title={`${t('arqp.previa')}: ${nome}`.slice(0, 300)} description={`${bytes(p.tamanho)}`}>
      <Stack gap="sm">
        {p.binario || p.texto === undefined ? (
          <Text size="sm" muted>
            {t('arqp.binario', { tamanho: bytes(p.tamanho) })}
          </Text>
        ) : (
          <Stack gap="xs">
            <CodeView code={p.texto.slice(0, 48_000)} language={linguagem(p.caminho)} lineNumbers maxHeight="lg" />
            {(p.truncado || p.texto.length > 48_000) && (
              <Text size="xs" muted>
                {t('arqp.previaCortada', { tamanho: bytes(Math.min(p.texto.length, 48_000)) })}
              </Text>
            )}
          </Stack>
        )}
        <Row>
          <Button size="sm" variant="ghost" icon="close" onPress={() => set(previa, null)}>
            {t('geral.fechar')}
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function Transferencias() {
  const lista = read(trabalhos)
  return (
    <Collapsible title={t('arqp.transferencias')} description={lista.length ? `${lista.filter((x) => x.estado === 'rodando').length} / ${lista.length}` : t('arqp.semTransferencias')} defaultOpen>
      {lista.length === 0 ? (
        <Text size="sm" muted>
          {t('arqp.semTransferencias')}
        </Text>
      ) : (
        <Stack gap="xs">
          {lista.slice(0, 30).map((tr) => (
            <Card key={tr.id} title={(tr.titulo ?? tr.id).slice(0, 400)}>
              <Stack gap="xs">
                <Row gap="xs" align="center" wrap>
                  <Badge tone={tr.estado === 'ok' ? 'success' : tr.estado === 'erro' ? 'danger' : 'accent'}>{t(`estadoTrabalho.${tr.estado}` as Chave)}</Badge>
                  <Text size="xs" muted>
                    <RelativeTime at={tr.inicio} format="short" />
                  </Text>
                  {tr.estado === 'rodando' && tr.progresso && <Text size="xs">{tr.progresso}</Text>}
                  {tr.estado === 'rodando' && (
                    <Button size="xs" variant="ghost" tone="danger" icon="stop" onPress={() => void acao(`cancelar:${tr.id}`, () => pedir('arquivos.cancelar', { id: tr.id }))}>
                      {t('geral.cancelar')}
                    </Button>
                  )}
                </Row>
                {tr.resultado && (
                  <Text size="sm" tone="success">
                    {tr.resultado.slice(0, 1000)}
                  </Text>
                )}
                {tr.erro && (
                  <Text size="sm" tone="danger">
                    {tr.erro.slice(0, 1500)}
                  </Text>
                )}
              </Stack>
            </Card>
          ))}
        </Stack>
      )}
    </Collapsible>
  )
}

function AbaArquivos() {
  const hs = read(lista)
  const host = read(hostArq)
  const opcoesHost = hs.map((h) => ({
    value: h.id,
    label: (h.origem === 'local' ? t('estadoHost.local') : `${h.nome}${h.estado === 'conectado' ? ' ●' : ''}`).slice(0, 200)
  }))
  const itens = read(entradas)
  const linhas: TableRow[] = itens.map((e) => ({
    key: e.nome,
    cells: {
      nome: e.tipo === 'pasta' ? `${e.nome}/` : e.tipo === 'link' ? `${e.nome} ↗` : e.nome,
      tamanho: e.tipo === 'pasta' ? '' : bytes(e.tamanho),
      modificado: e.modificado > 0 ? { type: 'relative', at: e.modificado, format: 'short' } : null
    }
  }))
  const marcadosAgora = read(marcados)
  const p = read(previa)
  return (
    <Stack gap="md">
      <Card>
        <Stack gap="sm">
          <Select
            label={t('arqp.host')}
            value={host}
            options={opcoesHost}
            onChange={(v) => {
              set(hostArq, v)
              set(caminhoDigitado, '~')
              void abrirPasta(v, '~')
            }}
          />
          <Input label={t('arqp.caminho')} value={read(caminhoDigitado)} onChange={(v) => set(caminhoDigitado, v)} onSubmit={(v) => void abrirPasta(host, v)} />
          <Row gap="xs" wrap align="center">
            <Button size="sm" variant="outline" icon="folder" onPress={() => void abrirPasta(host, read(caminhoDigitado))}>
              {t('arqp.abrir')}
            </Button>
            <Button size="sm" variant="ghost" icon="collapse" disabled={!read(caminhoReal)} onPress={() => void abrirPasta(host, pastaAcima(read(caminhoReal)))}>
              {t('arqp.subir')}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => void abrirPasta(host, '~')}>
              {t('arqp.inicio')}
            </Button>
            <IconButton icon="refresh" label={t('geral.atualizar')} variant="ghost" onPress={() => void abrirPasta(host, read(caminhoReal) || read(caminhoDigitado))} />
            {read(carregandoPasta) && <Spinner label={t('geral.carregando')} labelHidden />}
          </Row>
          {read(erroPasta) && (
            <Callout tone="danger" icon="error" title={t('geral.erro')}>
              <Text size="sm">{(read(erroPasta) ?? '').slice(0, 1500)}</Text>
            </Callout>
          )}
          <Table
            label={t('arqp.tabela')}
            columns={[
              { key: 'nome', label: t('arqp.colNome') },
              { key: 'tamanho', label: t('arqp.colTamanho'), align: 'end', width: 'sm', hideBelow: 'sm' },
              { key: 'modificado', label: t('arqp.colModificado'), width: 'sm', hideBelow: 'md' }
            ]}
            rows={linhas}
            selectionMode="multiple"
            selected={marcadosAgora}
            onSelectionChange={({ keys }) => set(marcados, keys)}
            onRowAction={({ key }) => acaoNaLinha(key)}
            loading={read(carregandoPasta)}
            emptyText={read(caminhoReal) ? t('arqp.vazia') : t('arqp.escolhaHost')}
            maxHeight="lg"
          />
          <Text size="xs" muted>
            {read(truncado) ? `${t('arqp.truncado')} ` : ''}
            {t('arqp.dica')}
          </Text>
          <Row gap="sm" align="end">
            <Input label={t('arqp.novaPastaNome')} value={read(novaPasta)} onChange={(v) => set(novaPasta, v)} />
            <Button
              size="sm"
              icon="add"
              disabled={!read(novaPasta).trim() || !read(caminhoReal) || /[\\/]/.test(read(novaPasta))}
              onPress={() =>
                void acao('novaPasta', async () => {
                  const base = read(caminhoReal)
                  const sep = /^[a-zA-Z]:/.test(base) ? '\\' : '/'
                  await pedir('arquivos.criarPasta', { host, caminho: `${base.replace(/[\\/]+$/, '')}${sep}${read(novaPasta).trim()}` })
                  set(novaPasta, '')
                  await abrirPasta(host, base)
                })
              }
            >
              {t('arqp.criar')}
            </Button>
          </Row>
        </Stack>
      </Card>
      {p && <PreviaArquivo p={p} />}
      <Card title={t('arqp.copiarTitulo')} description={t('arqp.copiarDescricao')}>
        <Stack gap="sm">
          <Text size="sm" weight="medium">
            {marcadosAgora.length ? t('arqp.selecionados', { n: marcadosAgora.length }) : t('arqp.nadaMarcado')}
          </Text>
          <Select label={t('arqp.destinoHost')} value={read(destinoHost)} placeholder={t('arqp.escolhaHost')} options={opcoesHost} onChange={(v) => set(destinoHost, v)} />
          <Input label={t('arqp.destinoPasta')} placeholder="~/projetos" value={read(destinoPasta)} onChange={(v) => set(destinoPasta, v)} />
          <Row gap="xs" wrap>
            <Button
              size="sm"
              variant="ghost"
              icon="folder"
              disabled={!read(caminhoReal)}
              onPress={() => {
                set(destinoHost, host)
                set(destinoPasta, read(caminhoReal))
              }}
            >
              {t('arqp.usarComoDestino')}
            </Button>
          </Row>
          <Checkbox label={t('arqp.ignorar')} checked={read(pularComuns)} onChange={(v) => set(pularComuns, v)} />
          <Row gap="sm" align="center">
            <Button tone="accent" icon="copy" disabled={!marcadosAgora.length || !read(destinoHost) || !read(destinoPasta).trim() || estaOcupado('copiar')} onPress={copiarMarcados}>
              {t('arqp.copiar')}
            </Button>
          </Row>
        </Stack>
      </Card>
      <Transferencias />
    </Stack>
  )
}

export default function Panel() {
  return (
    <Stack gap="md">
      <ErroGlobal />
      <Tabs
        label={t('h.abaRotulo')}
        value={read(aba)}
        onChange={(v) => {
          set(aba, v)
          if (v === 'arquivos' && !read(caminhoReal)) void abrirPasta(read(hostArq), read(caminhoArq))
        }}
      >
        <Tab value="hosts" label={t('h.abaHosts')} icon="globe">
          <AbaHosts />
        </Tab>
        <Tab value="arquivos" label={t('h.abaArquivos')} icon="folder">
          <AbaArquivos />
        </Tab>
      </Tabs>
    </Stack>
  )
}
