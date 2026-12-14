// Painel ARGUS: missões (orquestração e subagentes), provedores externos e o Claude Code, e as
// ferramentas MCP para os agentes. Sem build: o Orca transpila ao abrir.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  Collapsible,
  EmptyState,
  env,
  files,
  Heading,
  IconButton,
  Image,
  Input,
  KeyValue,
  Link,
  Markdown,
  plugin,
  Progress,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Slider,
  Spinner,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  Textarea,
  update,
  type PanelContext,
  type TableRow,
  type Tone
} from 'orca'
import type {
  AgenteContasPublico,
  InstalacaoPiPublica,
  ConfigClaudeCode,
  ConfigGeral,
  ConfigOrq,
  ContextoOrq,
  EstadoContasPublico,
  EstadoGeral,
  FrentePublica,
  MissaoPublica,
  PiRemotoPublico,
  PresetPublico,
  ProvedorPublico
} from './protocol'
import { normalizarIdioma, t as traduzir, type Chave, type Params } from './i18n'
import { pedir } from './pedir'
import { caminhoDoIcone, iconeAutomatico, iconeDoCaminho } from './icones'

// Lido a cada uso: o Orca define env.locale quando o painel abre, depois de o módulo carregar.
const idioma = (): ReturnType<typeof normalizarIdioma> => normalizarIdioma(env.locale)
const t = (chave: Chave, params?: Params): string => traduzir(chave, params, idioma())

// ---------- estado ----------

const aba = atom('argus.aba', 'missoes', { persist: 'plugin' })
const geral = atom<EstadoGeral | null>(null)
const erro = atom<string | null>(null)
const ocupado = atom<Record<string, boolean>>({})

const missoes = atom<MissaoPublica[]>([])
const aberta = atom<string | null>('argus.missaoAberta', null)
const detalhe = atom<MissaoPublica | null>(null)
const parciais = atom<Record<string, string>>({})
const contexto = atom<ContextoOrq | null>(null)

const pedido = atom('argus.pedido', '')
const modo = atom<'orca' | 'api'>('argus.modo', 'orca', { persist: 'plugin' })
const workspaceEscolhido = atom('argus.workspace', '', { persist: 'plugin' })
const agenteEscolhido = atom('argus.agente', '', { persist: 'plugin' })
const isolar = atom('argus.isolar', false, { persist: 'plugin' })
const soInvestigar = atom('argus.soInvestigar', false)
const tarefasManuais = atom('argus.tarefas', '')
const contextoExtra = atom('argus.contexto', '')
const revisar = atom('argus.revisar', true, { persist: 'plugin' })

const presets = atom<PresetPublico[]>([])
const provedores = atom<ProvedorPublico[]>([])
const claude = atom<ConfigClaudeCode | null>(null)
const testes = atom<Record<string, { ok: boolean; detalhe: string; latenciaMs?: number }>>({})
const editando = atom<string | null>(null)
const edicao = atom<{ nome: string; baseUrl: string; chave: string; anthropicBaseUrl: string }>({ nome: '', baseUrl: '', chave: '', anthropicBaseUrl: '' })
const novo = atom('argus.novoProvedor', { presetId: 'openrouter', nome: '', baseUrl: '', chave: '', modeloPadrao: '', protocolo: 'openai' as 'openai' | 'anthropic' })
const claudeForm = atom<ConfigClaudeCode>({ provedorId: '', modelo: '', modeloRapido: '', remotos: false })

const configOrq = atom<ConfigOrq | null>(null)
const configGeral = atom<ConfigGeral | null>(null)
const poolTexto = atom('')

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

async function carregarGeral(): Promise<void> {
  set(geral, await pedir('geral.estado'))
}

async function carregarMissoes(): Promise<void> {
  set(missoes, await pedir('orq.listar'))
  const id = read(aberta)
  if (id) await abrirMissao(id)
}

async function abrirMissao(id: string): Promise<void> {
  const m = await pedir('orq.obter', { id })
  set(detalhe, m)
  set(aberta, m ? id : null)
  set(parciais, {})
}

/** O Orca recusa opção de Select com valor vazio (e aí descarta a lista inteira): "nenhum" usa este marcador. */
const VAZIO = '@nenhum'
const paraSelect = (v: string | undefined): string => v || VAZIO
const deSelect = (v: string): string => (v === VAZIO ? '' : v)

async function carregarContexto(): Promise<void> {
  const c = await pedir('orq.contexto', undefined, { timeoutMs: 60_000 })
  set(contexto, c)
  set(configOrq, c.config)
  set(poolTexto, c.config.poolSubagentes.join('\n'))
  if (!read(workspaceEscolhido) || !c.workspaces.some((w) => w.id === read(workspaceEscolhido))) set(workspaceEscolhido, c.focado ?? c.workspaces[0]?.id ?? '')
  if (c.agentes.length) {
    if (!read(agenteEscolhido) || !c.agentes.some((a) => a.id === read(agenteEscolhido)))
      set(agenteEscolhido, c.agentes.find((a) => a.id === c.config.agentePadrao)?.id ?? c.agentes.find((a) => a.padrao)?.id ?? c.agentes[0]?.id ?? '')
  } else if (!read(agenteEscolhido)) {
    // Sem a lista do Orca, a pessoa digita o id; começa pelo agente padrão das configurações.
    set(agenteEscolhido, c.config.agentePadrao)
  }
}

async function carregarProvedores(): Promise<void> {
  const r = await pedir('provedores.listar')
  set(presets, r.presets)
  set(provedores, r.provedores)
  set(claude, r.claudeCode)
  set(claudeForm, r.claudeCode ?? { provedorId: '', modelo: '', modeloRapido: '', remotos: false })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('geral.mudou', ({ estado }) => {
      set(geral, estado)
      set(configGeral, estado.config)
    }),
    plugin.on('missao.mudou', ({ missao }) => {
      update(missoes, (lista) => {
        const sem = lista.filter((m) => m.id !== missao.id)
        return [{ ...missao, frentes: missao.frentes.map((f) => ({ ...f, saida: undefined })), sintese: undefined }, ...sem].sort((a, b) => b.criadaEm - a.criadaEm)
      })
      if (read(aberta) === missao.id) {
        // O evento traz as saídas cortadas: busca a versão completa quando algo termina.
        set(detalhe, missao)
        if (['concluida', 'falhou', 'cancelada'].includes(missao.estado) || missao.frentes.some((f) => f.estado === 'concluida')) void abrirMissaoSilencioso(missao.id)
      }
    }),
    plugin.on('missao.lista', ({ missoes: lista }) => set(missoes, lista)),
    plugin.on('contas.mudou', ({ estado }) => set(contas, estado)),
    plugin.on('provedores.mudou', ({ provedores: lista }) => set(provedores, lista)),
    plugin.on('piRemoto.mudou', ({ hosts }) => set(piServidores, hosts)),
    plugin.on('missao.parcial', ({ missaoId, partes }) => {
      if (read(aberta) === missaoId) update(parciais, (p) => ({ ...p, ...partes }))
    })
  )
  void pedir('geral.idioma', { idioma: idioma() }).catch(() => undefined)
  void carregarGeral()
    .then(() => set(configGeral, read(geral)?.config ?? null))
    .catch((e) => set(erro, String(e?.message ?? e)))
  void carregarMissoes().catch((e) => set(erro, String(e?.message ?? e)))
  void carregarProvedores().catch((e) => set(erro, String(e?.message ?? e)))
  void carregarContexto().catch(() => undefined)
  void carregarContas().catch(() => undefined)
  // Os servidores SSH que o Orca tem conectados são olhados já (o Pi e os provedores de lá).
  void carregarPiServidores(true).catch(() => undefined)
}

let buscandoDetalhe = false
async function abrirMissaoSilencioso(id: string): Promise<void> {
  if (buscandoDetalhe) return
  buscandoDetalhe = true
  try {
    const m = await pedir('orq.obter', { id })
    if (m && read(aberta) === id) set(detalhe, m)
  } catch {
    // ignora: o próximo evento tenta de novo
  } finally {
    buscandoDetalhe = false
  }
}

// ---------- utilitários de tela ----------

const FINAIS = ['concluida', 'falhou', 'cancelada']

function tomDoEstado(estado: string): Tone {
  if (estado === 'concluida') return 'success'
  if (estado === 'falhou') return 'danger'
  if (estado === 'cancelada') return 'neutral'
  if (estado === 'esperando') return 'warning'
  return 'accent'
}

function rotuloEstadoMissao(estado: MissaoPublica['estado']): string {
  return t(`estadoMissao.${estado}` as Chave)
}

function rotuloEstadoFrente(estado: FrentePublica['estado']): string {
  return t(`estadoFrente.${estado}` as Chave)
}

function rotuloPapel(id: string): string {
  const chave = `papel.${id}` as Chave
  const texto = t(chave)
  return texto === chave ? id : texto
}

/** Markdown tem teto de 64 KiB: corta com aviso. */
function md(texto: string, max = 24_000): string {
  return texto.length > max ? `${texto.slice(0, max)}\n\n_${t('geral.cortado')}_` : texto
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

function Avisos() {
  const g = read(geral)
  if (!g?.avisos.length) return null
  return (
    <Callout tone="warning" title={t('geral.atencao')} icon="warning">
      <Stack gap="xs">
        {g.avisos.map((a, i) => (
          <Text key={`a${i}`} size="sm">
            {a}
          </Text>
        ))}
      </Stack>
    </Callout>
  )
}

// ---------- missões ----------

async function iniciarMissao(): Promise<void> {
  await acao('iniciar', async () => {
    const m = read(modo)
    const tarefas = read(tarefasManuais)
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    const r = await pedir(
      'orq.iniciar',
      {
        pedido: read(pedido),
        modo: m,
        contexto: read(contextoExtra) || undefined,
        podeEscrever: !read(soInvestigar),
        workspaceId: m === 'orca' ? read(workspaceEscolhido) || undefined : undefined,
        agente: m === 'orca' ? read(agenteEscolhido) || undefined : undefined,
        isolar: m === 'orca' ? read(isolar) : false,
        tarefas: tarefas.length ? tarefas : undefined,
        revisar: read(revisar)
      },
      { timeoutMs: 60_000 }
    )
    set(pedido, '')
    set(tarefasManuais, '')
    await abrirMissao(r.id)
  })
}

function NovaMissao() {
  const c = read(contexto)
  const temProvedor = read(provedores).some((p) => p.ativo)
  const m = read(modo)
  const semWorkspace = m === 'orca' && !(c?.workspaces.length ?? 0)
  return (
    <Card title={t('orq.novaTitulo')} description={t('orq.novaDescricao')}>
      <Stack gap="sm">
        {!temProvedor && (
          <Callout tone="accent" icon="info" title={t('orq.semProvedorTitulo')}>
            <Text size="sm">{t('orq.semProvedorTexto')}</Text>
          </Callout>
        )}
        <Textarea label={t('orq.pedido')} placeholder={t('orq.pedidoExemplo')} rows={4} value={read(pedido)} onChange={(v) => set(pedido, v)} onSubmit={() => void iniciarMissao()} />
        <RadioGroup
          label={t('orq.modo')}
          value={m}
          onChange={(v) => set(modo, v === 'api' ? 'api' : 'orca')}
          options={[
            { value: 'orca', label: t('orq.modoOrca'), description: t('orq.modoOrcaDescricao') },
            { value: 'api', label: t('orq.modoApi'), description: t('orq.modoApiDescricao') }
          ]}
        />
        {m === 'orca' && (
          <Stack gap="sm">
            {c?.erroOrca && (
              <Text size="xs" tone="warning">
                {c.erroOrca}
              </Text>
            )}
            {semWorkspace ? (
              <Callout tone="warning" icon="folder" title={t('orq.semWorkspaceTitulo')}>
                <Text size="sm">{t('orq.semWorkspaceTexto')}</Text>
              </Callout>
            ) : (
              <Select
                label={t('orq.workspace')}
                value={read(workspaceEscolhido)}
                onChange={(v) => set(workspaceEscolhido, v)}
                options={(c?.workspaces ?? []).slice(0, 400).map((w) => ({
                  value: w.id,
                  label: `${w.nome}${w.hostId && w.hostId !== 'local' ? ` · ${w.hostId.replace(/^ssh:.*$/, 'SSH')}` : ''}${w.id === c?.focado ? ` (${t('orq.focado')})` : ''}`
                }))}
              />
            )}
            {(c?.agentes ?? []).length ? (
              <Select
                label={t('orq.agente')}
                value={read(agenteEscolhido)}
                onChange={(v) => set(agenteEscolhido, v)}
                placeholder={t('orq.agenteNenhum')}
                options={(c?.agentes ?? []).map((a) => ({ value: a.id, label: `${a.nome}${a.padrao ? ` (${t('orq.padraoOrca')})` : ''}` }))}
              />
            ) : (
              <Stack gap="xs">
                <Input label={t('orq.agente')} placeholder="claude" maxLength={64} value={read(agenteEscolhido)} onChange={(v) => set(agenteEscolhido, v.trim())} />
                <Text size="xs" muted>
                  {t('orq.agenteDigite')}
                </Text>
              </Stack>
            )}
            <Checkbox label={t('orq.isolar')} description={t('orq.isolarDescricao')} checked={read(isolar)} onChange={(v) => set(isolar, v)} />
            <Checkbox label={t('orq.soInvestigar')} description={t('orq.soInvestigarDescricao')} checked={read(soInvestigar)} onChange={(v) => set(soInvestigar, v)} />
          </Stack>
        )}
        <Collapsible title={t('orq.opcoes')} description={t('orq.opcoesDescricao')}>
          <Stack gap="sm">
            <Textarea label={t('orq.tarefas')} placeholder={t('orq.tarefasExemplo')} rows={3} value={read(tarefasManuais)} onChange={(v) => set(tarefasManuais, v)} />
            <Textarea label={t('orq.contextoExtra')} placeholder={t('orq.contextoExtraExemplo')} rows={3} value={read(contextoExtra)} onChange={(v) => set(contextoExtra, v)} />
            <Checkbox label={t('orq.revisar')} description={t('orq.revisarDescricao')} checked={read(revisar)} onChange={(v) => set(revisar, v)} />
          </Stack>
        </Collapsible>
        <Row gap="sm" align="center">
          <Button
            icon="play"
            tone="accent"
            disabled={!read(pedido).trim() || estaOcupado('iniciar') || (m === 'orca' && (semWorkspace || !read(agenteEscolhido))) || (m === 'api' && !temProvedor && !read(tarefasManuais).trim())}
            onPress={() => void iniciarMissao()}
          >
            {t('orq.iniciar')}
          </Button>
          {estaOcupado('iniciar') && <Spinner label={t('geral.carregando')} labelHidden />}
        </Row>
      </Stack>
    </Card>
  )
}

function ListaMissoes() {
  const lista = read(missoes)
  if (!lista.length) return <EmptyState icon="rocket" title={t('orq.semMissoes')} description={t('orq.semMissoesTexto')} />
  return (
    <Stack gap="sm">
      {lista.map((m) => {
        const feitas = m.frentes.filter((f) => FINAIS.includes(f.estado)).length
        return (
          <Card key={m.id} title={m.titulo} description={`${m.modo === 'orca' ? t('orq.modoOrca') : t('orq.modoApi')} · ${t('orq.frentesN', { n: m.frentes.length })}`}>
            <Stack gap="xs">
              <Row gap="sm" align="center" wrap>
                <Badge tone={tomDoEstado(m.estado)}>{rotuloEstadoMissao(m.estado)}</Badge>
                <Text size="xs" muted>
                  <RelativeTime at={m.criadaEm} format="short" />
                </Text>
                {m.pareceres.length > 0 && (
                  <Badge tone={m.pareceres[m.pareceres.length - 1].aprovado ? 'success' : 'warning'}>
                    {m.pareceres[m.pareceres.length - 1].aprovado ? t('orq.aprovada') : t('orq.reprovada')}
                  </Badge>
                )}
              </Row>
              {!FINAIS.includes(m.estado) && m.frentes.length > 0 && <Progress label={t('orq.progresso')} labelHidden value={Math.round((feitas / m.frentes.length) * 100)} />}
              <Row gap="xs">
                <Button size="sm" variant="outline" icon="expand" onPress={() => void acao(`abrir:${m.id}`, () => abrirMissao(m.id))}>
                  {t('orq.abrir')}
                </Button>
              </Row>
            </Stack>
          </Card>
        )
      })}
    </Stack>
  )
}

function Frente({ f, m }: { f: FrentePublica; m: MissaoPublica }) {
  const parcial = read(parciais)[f.id]
  const texto = f.saida ?? (f.estado === 'rodando' || f.estado === 'esperando' ? parcial : undefined)
  return (
    <Collapsible
      title={`${f.indice + 1}. ${f.titulo}`}
      description={`${rotuloPapel(f.papel)} · ${rotuloEstadoFrente(f.estado)}${f.rota ? ` · ${f.rota}` : ''}`}
      defaultOpen={m.frentes.length === 1}
    >
      <Stack gap="sm">
        <Row gap="xs" wrap align="center">
          <Badge tone={tomDoEstado(f.estado)}>{rotuloEstadoFrente(f.estado)}</Badge>
          {f.inicio && (
            <Text size="xs" muted>
              {f.fim ? t('orq.duracao', { s: Math.round((f.fim - f.inicio) / 1000) }) : <RelativeTime at={f.inicio} format="duration" />}
            </Text>
          )}
        </Row>
        <Text size="sm" muted>
          {f.objetivo.slice(0, 1500)}
        </Text>
        {f.estado === 'esperando' && (
          <Callout tone="warning" icon="warning" title={t('orq.esperandoTitulo')}>
            <Text size="sm">{t('orq.esperandoTexto')}</Text>
          </Callout>
        )}
        {f.erro && (
          <Text size="sm" tone="warning">
            {f.erro.slice(0, 1500)}
          </Text>
        )}
        {texto ? <Markdown content={md(texto)} /> : !FINAIS.includes(f.estado) && <Spinner label={t('orq.trabalhando')} />}
        {f.terminalId && (
          <Row>
            <Button size="sm" variant="outline" icon="terminal" onPress={() => void acao(`term:${f.id}`, () => pedir('orq.abrirTerminal', { terminalId: f.terminalId! }))}>
              {t('orq.abrirTerminal')}
            </Button>
          </Row>
        )}
      </Stack>
    </Collapsible>
  )
}

function DetalheMissao({ m }: { m: MissaoPublica }) {
  const rodando = !FINAIS.includes(m.estado)
  return (
    <Stack gap="md">
      <Row gap="sm" align="center" justify="between">
        <IconButton icon="next" label={t('orq.voltar')} variant="ghost" onPress={() => (set(aberta, null), set(detalhe, null))} />
        <Badge tone={tomDoEstado(m.estado)}>{rotuloEstadoMissao(m.estado)}</Badge>
      </Row>
      <Heading level={2}>{m.titulo}</Heading>
      <KeyValue
        items={[
          { label: t('orq.modo'), value: m.modo === 'orca' ? `${t('orq.modoOrca')}${m.agente ? ` · ${m.agente}` : ''}` : t('orq.modoApi') },
          { label: t('orq.planejador'), value: m.planejador ?? t('orq.semPlanejador') },
          { label: t('orq.rodadas'), value: m.rodadasMax ? `${m.rodada}/${m.rodadasMax}` : t('orq.semRevisao') },
          { label: t('orq.tokens'), value: m.uso.entrada || m.uso.saida ? `${m.uso.entrada.toLocaleString()} / ${m.uso.saida.toLocaleString()}` : '—' }
        ]}
      />
      {m.erro && (
        <Callout tone="danger" icon="error" title={t('orq.falhou')}>
          <Text size="sm">{m.erro}</Text>
        </Callout>
      )}
      <Row gap="sm" wrap>
        {rodando && (
          <Button size="sm" tone="danger" variant="outline" icon="stop" onPress={() => void acao('cancelar', () => pedir('orq.cancelar', { id: m.id }))}>
            {t('orq.cancelar')}
          </Button>
        )}
        {m.sintese && (
          <Button
            size="sm"
            variant="outline"
            icon="download"
            onPress={() =>
              void acao('salvar', () =>
                files.saveAs({ suggestedName: `argus-${m.id}.md`, mimeType: 'text/markdown', data: `# ${m.titulo}\n\n${m.sintese ?? ''}\n` })
              )
            }
          >
            {t('orq.salvar')}
          </Button>
        )}
        {!rodando && (
          <Button
            size="sm"
            variant="ghost"
            tone="danger"
            icon="delete"
            onPress={() =>
              void acao('remover', async () => {
                await pedir('orq.remover', { id: m.id })
                set(aberta, null)
                set(detalhe, null)
                await carregarMissoes()
              })
            }
          >
            {t('orq.remover')}
          </Button>
        )}
      </Row>
      {m.estado === 'planejando' && <Spinner label={t('orq.planejando')} />}
      {m.frentes.length > 0 && <Heading level={3}>{t('orq.frentes')}</Heading>}
      <Stack gap="xs">
        {m.frentes.map((f) => (
          <Frente key={f.id} f={f} m={m} />
        ))}
      </Stack>
      {m.pareceres.length > 0 && <Heading level={3}>{t('orq.revisao')}</Heading>}
      {m.pareceres.map((p) => (
        <Callout key={`p${p.rodada}`} tone={p.aprovado ? 'success' : 'warning'} icon={p.aprovado ? 'check' : 'warning'} title={`${t('orq.rodadaN', { n: p.rodada })} · ${p.aprovado ? t('orq.aprovada') : t('orq.reprovada')} · ${p.revisor}`}>
          <Stack gap="xs">
            {p.resumo && <Text size="sm">{p.resumo}</Text>}
            {p.falhas.length > 0 && (
              <Markdown content={md(p.falhas.map((f) => `- **${f.criterio}**: ${f.motivo}${f.onde ? ` _(${f.onde})_` : ''}${f.correcao ? ` → ${f.correcao}` : ''}`).join('\n'), 12_000)} />
            )}
          </Stack>
        </Callout>
      ))}
      {(m.estado === 'revisando' || m.estado === 'sintetizando') && <Spinner label={m.estado === 'revisando' ? t('orq.revisando') : t('orq.sintetizando')} />}
      {m.sintese && (
        <Stack gap="sm">
          <Heading level={3}>{t('orq.resposta')}</Heading>
          <Markdown content={md(m.sintese, 40_000)} />
        </Stack>
      )}
      {m.eventos.length > 0 && (
        <Collapsible title={t('orq.registro')} description={t('orq.registroN', { n: m.eventos.length })}>
          <Stack gap="xs">
            {m.eventos
              .slice(-40)
              .reverse()
              .map((e, i) => (
                <Text key={`e${i}`} size="xs" muted>
                  <RelativeTime at={e.em} format="short" /> · {e.texto.slice(0, 400)}
                </Text>
              ))}
          </Stack>
        </Collapsible>
      )}
    </Stack>
  )
}

function AbaMissoes() {
  const d = read(detalhe)
  if (read(aberta) && d) return <DetalheMissao m={d} />
  return (
    <Stack gap="md">
      <NovaMissao />
      <Row justify="between" align="center">
        <Heading level={3}>{t('orq.missoes')}</Heading>
        <IconButton icon="refresh" label={t('geral.atualizar')} variant="ghost" onPress={() => void acao('missoes', carregarMissoes)} />
      </Row>
      <ListaMissoes />
    </Stack>
  )
}

// ---------- provedores ----------

function presetDe(id: string): PresetPublico | undefined {
  return read(presets).find((p) => p.id === id)
}

/** A resposta dos pedidos de modelos e de ícone já traz o provedor inteiro: troca na lista. */
function trocarNaLista(p: ProvedorPublico): void {
  update(provedores, (l) => l.map((x) => (x.id === p.id ? p : x)))
}

async function adicionarProvedor(): Promise<void> {
  await acao('adicionar', async () => {
    const n = read(novo)
    const preset = presetDe(n.presetId)
    const r = await pedir(
      'provedores.adicionar',
      {
        presetId: n.presetId,
        nome: n.nome || undefined,
        baseUrl: n.baseUrl || preset?.baseUrl || undefined,
        chave: n.chave || undefined,
        modeloPadrao: n.modeloPadrao || undefined,
        protocolo: n.presetId.startsWith('custom-') ? n.protocolo : undefined
      },
      { timeoutMs: 120_000 }
    )
    if (r.teste) update(testes, (x) => ({ ...x, [r.provedor.id]: r.teste! }))
    set(novo, { presetId: n.presetId, nome: '', baseUrl: '', chave: '', modeloPadrao: '', protocolo: 'openai' })
    await carregarProvedores()
    void carregarContexto().catch(() => undefined)
  })
}

// --- editor de modelos ---

/** Linhas da tabela por vez (rolar até o fim carrega mais): uma lista de 3000 modelos não pesa. */
const POR_PAGINA = 150

type EditorModelos = { busca: string; soAtivos: boolean; mostrar: number; novo: string }
const EDITOR_VAZIO: EditorModelos = { busca: '', soAtivos: false, mostrar: POR_PAGINA, novo: '' }
const editores = atom<Record<string, EditorModelos>>({})
/** Ativos escolhidos no painel e ainda não confirmados pelo worker: a tela não espera a gravação. */
const ativosLocais = atom<Record<string, string[]>>({})

const editorDe = (id: string): EditorModelos => read(editores)[id] ?? EDITOR_VAZIO
function mudarEditor(id: string, mudanca: Partial<EditorModelos>): void {
  update(editores, (e) => ({ ...e, [id]: { ...(e[id] ?? EDITOR_VAZIO), ...mudanca } }))
}

/** "deepseek v4" acha "deepseek-v4.1-flash": hífen, ponto, barra e dois-pontos contam como espaço. */
const normalizarBusca = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[-_./:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function filtrarModelos(modelos: readonly string[], busca: string): string[] {
  const termos = normalizarBusca(busca).split(' ').filter(Boolean)
  if (!termos.length) return [...modelos]
  return modelos.filter((m) => {
    const n = normalizarBusca(m)
    return termos.every((termo) => n.includes(termo))
  })
}

const ativosDe = (p: ProvedorPublico): string[] => read(ativosLocais)[p.id] ?? p.modelosAtivos

/** Grava os ativos em fila (um pedido por vez, sempre com a escolha mais nova). */
const filaAtivos = new Map<string, Promise<void>>()
function definirAtivos(p: ProvedorPublico, ativos: Iterable<string>): void {
  const conjunto = new Set(ativos)
  const ordenados = p.modelos.filter((m) => conjunto.has(m))
  update(ativosLocais, (a) => ({ ...a, [p.id]: ordenados }))
  const anterior = filaAtivos.get(p.id) ?? Promise.resolve()
  const esta: Promise<void> = anterior.then(async () => {
    const maisNova = read(ativosLocais)[p.id] ?? ordenados
    try {
      trocarNaLista(await pedir('provedores.ativos', { id: p.id, ativos: maisNova }))
    } catch (e) {
      set(erro, (e as Error)?.message || String(e))
    }
  })
  filaAtivos.set(p.id, esta)
  void esta.then(() => {
    if (filaAtivos.get(p.id) !== esta) return
    filaAtivos.delete(p.id)
    update(ativosLocais, (a) => {
      const copia = { ...a }
      delete copia[p.id]
      return copia
    })
  })
}

function rotuloContexto(n?: number): string {
  if (!n) return ''
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}K`
}

function EditorDeModelos({ p }: { p: ProvedorPublico }) {
  const ed = editorDe(p.id)
  const ativos = ativosDe(p)
  const conjunto = new Set(ativos)
  const manuais = new Set(p.modelosManuais)
  const base = ed.soAtivos ? p.modelos.filter((m) => conjunto.has(m)) : p.modelos
  const filtrados = filtrarModelos(base, ed.busca)
  const visiveis = filtrados.slice(0, ed.mostrar)
  const ativosFiltrados = filtrados.filter((m) => conjunto.has(m)).length
  const buscando = ed.busca.trim().length > 0
  const buscaComoModelo = ed.busca.trim()
  const podeAdicionarBusca = buscando && !/\s/.test(buscaComoModelo) && !p.modelos.includes(buscaComoModelo) && filtrados.length === 0
  const linhas: TableRow[] = visiveis.map((m) => {
    const d = p.detalhes[m]
    const recursos = [d?.imagem ? t('mod.imagem') : '', d?.raciocinio ? t('mod.raciocinio') : '', manuais.has(m) ? t('mod.manual') : ''].filter(Boolean).join(' · ')
    return { key: m, cells: { modelo: m, contexto: rotuloContexto(d?.contexto), recursos } }
  })
  const adicionar = (modelo: string): void =>
    void acao(`addModelo:${p.id}`, async () => {
      trocarNaLista(await pedir('provedores.adicionarModelo', { id: p.id, modelo }))
      mudarEditor(p.id, { novo: '', busca: '' })
    })
  return (
    <Stack gap="sm">
      <Text size="xs" muted>
        {t('mod.explica')}
      </Text>
      <Input label={t('mod.buscar')} type="search" placeholder={t('mod.buscarExemplo')} value={ed.busca} onChange={(v) => mudarEditor(p.id, { busca: v, mostrar: POR_PAGINA })} />
      <Row gap="xs" wrap align="center">
        <Button size="sm" variant="outline" icon="check" disabled={!filtrados.length || ativosFiltrados === filtrados.length} onPress={() => definirAtivos(p, [...ativos, ...filtrados])}>
          {buscando ? t('mod.marcarEncontrados', { n: filtrados.length }) : t('mod.marcarTodos')}
        </Button>
        <Button size="sm" variant="outline" icon="close" disabled={!ativosFiltrados} onPress={() => definirAtivos(p, ativos.filter((m) => !filtrados.includes(m)))}>
          {buscando ? t('mod.desmarcarEncontrados', { n: ativosFiltrados }) : t('mod.desmarcarTodos')}
        </Button>
        <Checkbox label={t('mod.soAtivos')} checked={ed.soAtivos} onChange={(v) => mudarEditor(p.id, { soAtivos: v, mostrar: POR_PAGINA })} />
      </Row>
      <Table
        label={t('mod.tabela', { nome: p.nome })}
        columns={[
          { key: 'modelo', label: t('mod.colModelo') },
          { key: 'contexto', label: t('mod.colContexto'), align: 'end', width: 'xs', hideBelow: 'sm' },
          { key: 'recursos', label: t('mod.colRecursos'), width: 'sm', hideBelow: 'md' }
        ]}
        rows={linhas}
        selectionMode="multiple"
        selected={visiveis.filter((m) => conjunto.has(m))}
        onSelectionChange={({ keys }) => {
          // A tabela só conhece as linhas à vista: o que está fora delas fica como estava.
          const naTela = new Set(visiveis)
          definirAtivos(p, [...ativos.filter((m) => !naTela.has(m)), ...keys])
        }}
        hasMore={filtrados.length > visiveis.length}
        onLoadMore={() => mudarEditor(p.id, { mostrar: ed.mostrar + POR_PAGINA })}
        emptyText={buscando ? t('mod.nadaEncontrado') : t('mod.semModelos')}
        maxHeight="md"
      />
      <Text size="xs" muted>
        {buscando ? t('mod.resumoBusca', { ativos: ativos.length, total: p.modelos.length, achados: filtrados.length }) : t('mod.resumo', { ativos: ativos.length, total: p.modelos.length })}
        {p.totalModelos > p.modelos.length ? ` ${t('mod.cortado', { n: p.totalModelos })}` : ''}
      </Text>
      {podeAdicionarBusca && (
        <Row>
          <Button size="sm" tone="accent" icon="add" disabled={estaOcupado(`addModelo:${p.id}`)} onPress={() => adicionar(buscaComoModelo)}>
            {t('mod.adicionarBusca', { modelo: buscaComoModelo.slice(0, 80) })}
          </Button>
        </Row>
      )}
      <Row gap="sm" align="end">
        <Input
          label={t('mod.adicionarNome')}
          placeholder={t('prov.modeloExemplo')}
          value={ed.novo}
          invalid={/\s/.test(ed.novo.trim())}
          onChange={(v) => mudarEditor(p.id, { novo: v })}
          onSubmit={(v) => {
            if (v.trim() && !/\s/.test(v.trim())) adicionar(v.trim())
          }}
        />
        <Button size="sm" icon="add" disabled={!ed.novo.trim() || /\s/.test(ed.novo.trim()) || estaOcupado(`addModelo:${p.id}`)} onPress={() => adicionar(ed.novo.trim())}>
          {t('mod.adicionar')}
        </Button>
      </Row>
      {p.modelosManuais.length > 0 && (
        <Stack gap="xs">
          <Text size="xs" muted>
            {t('mod.manuais')}
          </Text>
          <Row gap="xs" wrap>
            {p.modelosManuais.slice(0, 60).map((m) => (
              <Button
                key={m}
                size="xs"
                variant="ghost"
                icon="close"
                tooltip={t('mod.removerManual', { modelo: m })}
                onPress={() => void acao(`rmModelo:${p.id}`, async () => trocarNaLista(await pedir('provedores.removerModelo', { id: p.id, modelo: m })))}
              >
                {m.slice(0, 60)}
              </Button>
            ))}
          </Row>
        </Stack>
      )}
    </Stack>
  )
}

/** O ícone do provedor: o logotipo da marca ou a inicial colorida (assets/provedores). */
function IconeProvedor({ src }: { src: string }) {
  return (
    <Box width={40} height={40} shrink={false}>
      <Image src={src || 'assets/provedores/gerados/a-0.webp'} alt="" size="full" />
    </Box>
  )
}

function CartaoProvedor({ p }: { p: ProvedorPublico }) {
  const teste = read(testes)[p.id] ?? (p.teste ? { ok: p.teste.ok, detalhe: p.teste.detalhe ?? '', latenciaMs: p.teste.latenciaMs } : undefined)
  const noClaude = read(claude)?.provedorId === p.id
  const emEdicao = read(editando) === p.id
  const e = read(edicao)
  const ativos = ativosDe(p)
  const pi = read(geral)?.pi
  const salvarPadrao = (v: string): void => void acao(`modelo:${p.id}`, async () => (await pedir('provedores.atualizar', { id: p.id, modeloPadrao: v }), await carregarProvedores()))
  return (
    <Card>
      <Stack gap="sm">
        <Row gap="sm" align="center">
          <IconeProvedor src={p.icone} />
          <Box grow gap="none" minWidth={0}>
            <Text weight="semibold" truncate>
              {p.nome}
            </Text>
            <Text size="xs" muted truncate>
              {p.baseUrl}
            </Text>
          </Box>
          <IconButton
            icon="refresh"
            label={t('prov.trocarIcone')}
            variant="ghost"
            size="sm"
            disabled={estaOcupado(`icone:${p.id}`)}
            onPress={() => void acao(`icone:${p.id}`, async () => trocarNaLista(await pedir('provedores.icone', { id: p.id })))}
          />
        </Row>
        <Row gap="xs" wrap>
          {p.padrao && <Badge tone="accent">{t('prov.padrao')}</Badge>}
          <Badge tone={p.ativo ? 'success' : 'neutral'}>{p.ativo ? t('prov.ativo') : t('prov.inativo')}</Badge>
          <Badge tone="neutral">{p.protocolo === 'anthropic' ? 'Anthropic' : 'OpenAI'}</Badge>
          {!p.temChave && presetDe(p.presetId)?.precisaChave && <Badge tone="danger">{t('prov.semChave')}</Badge>}
          {noClaude && <Badge tone="accent">Claude Code</Badge>}
          {p.ativo && p.noOrca && ativos.length > 0 && pi?.instalado !== false && !pi?.erro && <Badge tone="success">{t('prov.naListaOrca')}</Badge>}
          {p.ativo && p.noOrca && pi?.instalado === false && <Badge tone="warning">{t('prov.faltaPi')}</Badge>}
          {teste && <Badge tone={teste.ok ? 'success' : 'danger'}>{teste.ok ? `${t('prov.testeOk')}${teste.latenciaMs ? ` · ${(teste.latenciaMs / 1000).toFixed(1)} s` : ''}` : t('prov.testeFalhou')}</Badge>}
        </Row>
        {teste && !teste.ok && (
          <Text size="xs" tone="danger">
            {teste.detalhe.slice(0, 600)}
          </Text>
        )}
        {ativos.length > 0 ? (
          <Select
            label={t('prov.modeloPadrao')}
            value={p.modeloPadrao && ativos.includes(p.modeloPadrao) ? p.modeloPadrao : ''}
            placeholder={t('prov.escolhaModelo')}
            options={ativos.slice(0, 500).map((x) => ({ value: x, label: x }))}
            onChange={salvarPadrao}
          />
        ) : p.modelos.length > 0 ? (
          <Text size="sm" tone="warning">
            {t('mod.nenhumAtivo')}
          </Text>
        ) : (
          <Input label={t('prov.modeloPadrao')} placeholder={t('prov.modeloExemplo')} defaultValue={p.modeloPadrao ?? ''} onSubmit={salvarPadrao} />
        )}
        {p.modelos.length > 0 && (
          <Collapsible title={t('mod.titulo', { ativos: ativos.length, total: p.modelos.length })} description={t('mod.descricao')}>
            <EditorDeModelos p={p} />
          </Collapsible>
        )}
        <Switch
          label={t('prov.noOrca')}
          checked={p.noOrca}
          disabled={!p.ativo}
          onChange={(v) => void acao(`noOrca:${p.id}`, async () => trocarNaLista(await pedir('provedores.atualizar', { id: p.id, noOrca: v })))}
        />
        <Row gap="xs" wrap>
          <Button
            size="sm"
            variant="outline"
            icon="play"
            disabled={estaOcupado(`teste:${p.id}`)}
            onPress={() =>
              void acao(`teste:${p.id}`, async () => {
                const r = await pedir('provedores.testar', { id: p.id }, { timeoutMs: 120_000 })
                update(testes, (x) => ({ ...x, [p.id]: r }))
                await carregarProvedores()
              })
            }
          >
            {estaOcupado(`teste:${p.id}`) ? t('prov.testando') : t('prov.testar')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="refresh"
            disabled={estaOcupado(`modelos:${p.id}`)}
            onPress={() =>
              void acao(`modelos:${p.id}`, async () => {
                await pedir('provedores.modelos', { id: p.id }, { timeoutMs: 60_000 })
                await carregarProvedores()
                void carregarContexto().catch(() => undefined)
              })
            }
          >
            {t('prov.buscarModelos')}
          </Button>
          {!p.padrao && (
            <Button size="sm" variant="ghost" icon="star" onPress={() => void acao(`padrao:${p.id}`, async () => (await pedir('provedores.padrao', { id: p.id }), await carregarProvedores()))}>
              {t('prov.tornarPadrao')}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="edit" onPress={() => (set(editando, emEdicao ? null : p.id), set(edicao, { nome: p.nome, baseUrl: p.baseUrl, chave: '', anthropicBaseUrl: p.anthropicBaseUrl ?? '' }))}>
            {t('prov.editar')}
          </Button>
          <IconButton
            icon="delete"
            label={t('prov.remover')}
            variant="ghost"
            tone="danger"
            onPress={() => void acao(`remover:${p.id}`, async () => (await pedir('provedores.remover', { id: p.id }), await carregarProvedores()))}
          />
        </Row>
        {emEdicao && (
          <Stack gap="sm">
            <Input label={t('prov.nome')} value={e.nome} onChange={(v) => update(edicao, (x) => ({ ...x, nome: v }))} />
            <Input label={t('prov.baseUrl')} value={e.baseUrl} onChange={(v) => update(edicao, (x) => ({ ...x, baseUrl: v }))} />
            <Input label={t('prov.chave')} type="password" placeholder={p.temChave ? t('prov.chaveManter') : t('prov.chaveCole')} value={e.chave} onChange={(v) => update(edicao, (x) => ({ ...x, chave: v }))} />
            <Input
              label={t('prov.anthropicUrl')}
              placeholder={t('prov.anthropicUrlExemplo')}
              value={e.anthropicBaseUrl}
              onChange={(v) => update(edicao, (x) => ({ ...x, anthropicBaseUrl: v }))}
            />
            <Switch label={t('prov.ativo')} checked={p.ativo} onChange={(v) => void acao(`ativo:${p.id}`, async () => (await pedir('provedores.atualizar', { id: p.id, ativo: v }), await carregarProvedores()))} />
            <Row gap="xs">
              <Button
                size="sm"
                tone="accent"
                icon="check"
                onPress={() =>
                  void acao(`salvar:${p.id}`, async () => {
                    await pedir('provedores.atualizar', {
                      id: p.id,
                      nome: e.nome,
                      baseUrl: e.baseUrl,
                      anthropicBaseUrl: e.anthropicBaseUrl,
                      ...(e.chave ? { chave: e.chave } : {})
                    })
                    set(editando, null)
                    await carregarProvedores()
                  })
                }
              >
                {t('geral.salvar')}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => set(editando, null)}>
                {t('geral.cancelar')}
              </Button>
            </Row>
          </Stack>
        )}
      </Stack>
    </Card>
  )
}

/**
 * O ícone que o provedor novo vai ganhar (a mesma regra do worker). Só muda com a primeira letra do
 * nome ou com a marca reconhecida: o Orca guarda até 64 imagens por painel aberto.
 */
function iconeDoNovo(presetId: string, nome: string, baseUrl: string): string {
  const preset = presetDe(presetId)
  if (preset?.icone) return preset.icone
  const usados = read(provedores)
    .map((p) => iconeDoCaminho(p.icone))
    .filter((x): x is string => !!x)
  return caminhoDoIcone(iconeAutomatico({ id: '', presetId, nome, baseUrl }, usados))
}

function NovoProvedor() {
  const n = read(novo)
  const preset = presetDe(n.presetId)
  const personalizado = n.presetId.startsWith('custom-')
  return (
    <Card title={t('prov.adicionarTitulo')} description={t('prov.adicionarDescricao')}>
      <Stack gap="sm">
        <Row gap="sm" align="end">
          <IconeProvedor src={iconeDoNovo(n.presetId, n.nome || (personalizado ? '' : (preset?.nome ?? '')), n.baseUrl)} />
          <Box grow minWidth={0}>
            <Select
              label={t('prov.tipo')}
              value={n.presetId}
              options={read(presets).map((p) => ({ value: p.id, label: p.id === 'custom-openai' ? t('prov.customOpenai') : p.id === 'custom-anthropic' ? t('prov.customAnthropic') : p.nome }))}
              onChange={(v) => update(novo, (x) => ({ ...x, presetId: v, baseUrl: '', protocolo: (v === 'custom-anthropic' ? 'anthropic' : 'openai') as 'openai' | 'anthropic' }))}
            />
          </Box>
        </Row>
        <Input label={t('prov.nome')} placeholder={preset?.nome ?? ''} value={n.nome} onChange={(v) => update(novo, (x) => ({ ...x, nome: v }))} />
        <Input
          label={t('prov.baseUrl')}
          placeholder={preset?.baseUrl || 'https://…/v1'}
          value={n.baseUrl}
          onChange={(v) => update(novo, (x) => ({ ...x, baseUrl: v }))}
        />
        {!personalizado && preset?.baseUrl && (
          <Text size="xs" muted>
            {t('prov.baseUrlPadrao', { url: preset.baseUrl })}
          </Text>
        )}
        <Input
          label={preset?.precisaChave ? t('prov.chave') : t('prov.chaveOpcional')}
          type="password"
          placeholder={t('prov.chaveCole')}
          value={n.chave}
          onChange={(v) => update(novo, (x) => ({ ...x, chave: v }))}
        />
        <Input label={t('prov.modeloPadraoOpcional')} placeholder={t('prov.modeloExemplo')} value={n.modeloPadrao} onChange={(v) => update(novo, (x) => ({ ...x, modeloPadrao: v }))} />
        <Row gap="sm" align="center" wrap>
          <Button
            icon="add"
            tone="accent"
            disabled={estaOcupado('adicionar') || (personalizado && !n.baseUrl.trim()) || (!!preset?.precisaChave && !n.chave.trim())}
            onPress={() => void adicionarProvedor()}
          >
            {estaOcupado('adicionar') ? t('prov.adicionando') : t('prov.adicionar')}
          </Button>
          {preset?.site && <Link href={preset.site}>{preset.local ? t('prov.baixar') : t('prov.criarChave')}</Link>}
        </Row>
        <Text size="xs" muted>
          {t('prov.cofre')}
        </Text>
      </Stack>
    </Card>
  )
}

function ClaudeCodeCard() {
  const f = read(claudeForm)
  const lista = read(provedores).filter((p) => p.ativo)
  const p = lista.find((x) => x.id === f.provedorId)
  const preset = p ? presetDe(p.presetId) : undefined
  const direto = !!p && (!!p.anthropicBaseUrl || p.protocolo === 'anthropic')
  const g = read(geral)
  const atual = read(claude)
  // Os modelos ligados no editor (e o já escolhido, para não sumir da lista).
  const modelos = p ? [...new Set([f.modelo, p.modeloPadrao, ...ativosDe(p)].filter(Boolean) as string[])] : []
  return (
    <Card title={t('cc.titulo')} description={t('cc.descricao')}>
      <Stack gap="sm">
        <Select
          label={t('cc.provedor')}
          value={paraSelect(f.provedorId)}
          options={[{ value: VAZIO, label: t('cc.nenhum') }, ...lista.map((x) => ({ value: x.id, label: x.nome }))]}
          onChange={(v) => update(claudeForm, (x) => ({ ...x, provedorId: deSelect(v), modelo: '', modeloRapido: '' }))}
        />
        {p && (
          <Stack gap="sm">
            {modelos.length ? (
              <Select label={t('cc.modelo')} value={f.modelo || p.modeloPadrao || ''} options={modelos.slice(0, 500).map((x) => ({ value: x, label: x }))} onChange={(v) => update(claudeForm, (x) => ({ ...x, modelo: v }))} />
            ) : (
              <Input label={t('cc.modelo')} placeholder={t('prov.modeloExemplo')} value={f.modelo} onChange={(v) => update(claudeForm, (x) => ({ ...x, modelo: v }))} />
            )}
            {modelos.length > 1 && (
              <Select
                label={t('cc.modeloRapido')}
                value={paraSelect(f.modeloRapido)}
                options={[{ value: VAZIO, label: t('cc.mesmoModelo') }, ...modelos.slice(0, 500).map((x) => ({ value: x, label: x }))]}
                onChange={(v) => update(claudeForm, (x) => ({ ...x, modeloRapido: deSelect(v) }))}
              />
            )}
            <Text size="xs" muted>
              {direto ? t('cc.viaDireto', { url: p.anthropicBaseUrl ?? p.baseUrl }) : t('cc.viaPonte')}
            </Text>
            {direto && <Switch label={t('cc.remotos')} checked={f.remotos === true} onChange={(v) => update(claudeForm, (x) => ({ ...x, remotos: v }))} />}
            {preset && !direto && preset.local && (
              <Text size="xs" muted>
                {t('cc.localDica')}
              </Text>
            )}
          </Stack>
        )}
        <Row gap="sm" wrap>
          <Button
            size="sm"
            tone="accent"
            icon="check"
            onPress={() =>
              void acao('claude', async () => {
                const r = await pedir('provedores.claudeCode', {
                  provedorId: f.provedorId,
                  modelo: f.modelo || p?.modeloPadrao || '',
                  modeloRapido: f.modeloRapido || undefined,
                  remotos: f.remotos === true
                })
                set(claude, r)
                await carregarGeral()
              })
            }
          >
            {t('geral.salvar')}
          </Button>
        </Row>
        {atual ? (
          <Callout tone="success" icon="check" title={t('cc.ativo', { nome: read(provedores).find((x) => x.id === atual.provedorId)?.nome ?? '?' })}>
            <Text size="sm">{t('cc.ativoTexto')}</Text>
          </Callout>
        ) : (
          <Text size="xs" muted>
            {t('cc.desligado')}
          </Text>
        )}
        {g && !g.ponte.ouvindo && (
          <Text size="xs" tone="warning">
            {t('cc.ponteParada', { erro: g.ponte.erro ?? '' })}
          </Text>
        )}
      </Stack>
    </Card>
  )
}

/** Como os provedores chegam ao seletor de modelos do Orca (pelo agente Pi). */
/** Fim da instalação do Pi já visto ("Entendi"): o aviso de sucesso some. */
const piVisto = atom<number>(0)

const instalarOPi = (): void =>
  void acao('pi', async () => {
    await pedir('pi.instalar', undefined, { timeoutMs: 30_000 })
    await carregarGeral()
  })

function InstalandoPi({ inst }: { inst: InstalacaoPiPublica }) {
  const etapa = t(`pi.etapa.${inst.etapa ?? 'baixar'}` as 'pi.etapa.baixar')
  const cancelar = (): void =>
    void acao('piCancelar', async () => {
      await pedir('pi.cancelarInstalacao', undefined, { timeoutMs: 30_000 })
      await carregarGeral()
    })
  return (
    <Callout tone="accent" icon="download" title={t('pi.instalandoTitulo')}>
      <Stack gap="xs">
        <Row gap="sm">
          <Spinner label={etapa} labelHidden />
          <Text size="sm">{etapa}</Text>
        </Row>
        {inst.linhas.length > 0 && <Code block>{inst.linhas.slice(-6).join('\n')}</Code>}
        <Row>
          <Button size="sm" variant="ghost" icon="stop" disabled={estaOcupado('piCancelar')} onPress={cancelar}>
            {t('geral.cancelar')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function SaidaDoInstalador({ linhas }: { linhas: string[] }) {
  if (linhas.length === 0) return null
  return (
    <Collapsible title={t('pi.saida')}>
      <Code block>{linhas.join('\n')}</Code>
    </Collapsible>
  )
}

function FalhaDoPi({ inst, verificar }: { inst: InstalacaoPiPublica; verificar: () => void }) {
  const falha = inst.falha === 'fora-do-path' ? 'foraDoPath' : (inst.falha ?? 'saida')
  return (
    <Callout tone="danger" icon="error" title={t('pi.falhaTitulo')}>
      <Stack gap="xs">
        <Text size="sm">{t(`pi.falha.${falha}` as 'pi.falha.saida')}</Text>
        {inst.detalhe && (inst.falha === 'saida' || inst.falha === 'baixar') && <Code block>{inst.detalhe}</Code>}
        <SaidaDoInstalador linhas={inst.linhas} />
        <Row gap="sm">
          <Button size="sm" variant="solid" icon="download" disabled={estaOcupado('pi')} onPress={instalarOPi}>
            {t('pi.tentarDeNovo')}
          </Button>
          <Button size="sm" variant="ghost" icon="refresh" disabled={estaOcupado('pi')} onPress={verificar}>
            {t('pi.verificar')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function PiInstalado({ inst }: { inst: InstalacaoPiPublica }) {
  if (read(piVisto) === inst.fim) return null
  return (
    <Callout tone="success" icon="check" title={t('pi.instaladoTitulo', { versao: inst.versao ?? '' })}>
      <Stack gap="xs">
        <Text size="sm">{inst.orcaVe ? t('pi.instaladoOrcaVe') : t('pi.instaladoAbrir')}</Text>
        {inst.comando && (
          <Text size="xs" muted>
            {t('pi.instaladoEm', { caminho: inst.comando })}
          </Text>
        )}
        <Row>
          <Button size="sm" variant="ghost" onPress={() => set(piVisto, inst.fim ?? 0)}>
            {t('pi.entendi')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function ListaDoOrca() {
  const pi = read(geral)?.pi
  const lista = read(provedores)
  if (!pi) return null
  const inst = pi.instalacao
  const exemplo = lista.find((p) => p.ativo && p.noOrca && ativosDe(p).length > 0)
  const sincronizar = (): void => void acao('pi', async () => (await pedir('pi.sincronizar', undefined, { timeoutMs: 60_000 }), await carregarGeral()))
  if (inst?.rodando) return <InstalandoPi inst={inst} />
  // A última tentativa falhou (cancelar não é falha: volta o aviso com o botão).
  if (inst && inst.ok === false && inst.falha !== 'cancelado' && pi.instalado !== true) return <FalhaDoPi inst={inst} verificar={sincronizar} />
  if (pi.instalado === false)
    return (
      <Callout tone="warning" icon="warning" title={t('pi.semPiTitulo')}>
        <Stack gap="xs">
          <Text size="sm">{t('pi.semPiTexto')}</Text>
          {inst?.falha === 'cancelado' && (
            <Text size="xs" muted>
              {t('pi.falha.cancelado')}
            </Text>
          )}
          <Row gap="sm">
            <Button size="sm" variant="solid" icon="download" disabled={estaOcupado('pi')} onPress={instalarOPi}>
              {t('pi.instalar')}
            </Button>
            <Button size="sm" variant="ghost" icon="refresh" disabled={estaOcupado('pi')} onPress={sincronizar}>
              {t('pi.verificar')}
            </Button>
          </Row>
        </Stack>
      </Callout>
    )
  const sucesso = inst?.ok ? <PiInstalado inst={inst} /> : null
  if (lista.length === 0) return sucesso
  if (pi.erro)
    return (
      <Callout tone="danger" icon="error" title={t('pi.erroTitulo')}>
        <Stack gap="xs">
          <Text size="sm">{pi.erro.slice(0, 800)}</Text>
          <Row>
            <Button size="sm" variant="ghost" icon="refresh" disabled={estaOcupado('pi')} onPress={sincronizar}>
              {t('pi.tentarDeNovo')}
            </Button>
          </Row>
        </Stack>
      </Callout>
    )
  return (
    <Stack gap="sm">
      {sucesso}
      <Collapsible title={pi.provedores > 0 ? t('pi.okTitulo', { provedores: pi.provedores, modelos: pi.modelos }) : t('pi.vazioTitulo')} description={t('pi.descricao')}>
        <Stack gap="xs">
          <Text size="sm">{pi.provedores > 0 && exemplo ? t('pi.okTexto', { exemplo: `${exemplo.nome} · ${ativosDe(exemplo)[0] ?? ''}` }) : t('pi.vazioTexto')}</Text>
          <Text size="xs" muted>
            {t('pi.porque')}
          </Text>
          <Text size="xs" muted>
            {t('pi.arquivo', { arquivo: pi.arquivo })}
          </Text>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

// ---------- o Pi nos servidores SSH ----------

/** Os servidores SSH do Orca e o Pi em cada um (o worker manda as mudanças por piRemoto.mudou). */
const piServidores = atom<PiRemotoPublico[]>([])
/** A senha digitada para o ARGUS entrar num servidor: só no painel, até o clique (nunca guardada). */
const senhaServidor = atom<Record<string, string>>({})
/** Fim da instalação já visto ("Entendi"), por servidor. */
const piServidorVisto = atom<Record<string, number>>({})

async function carregarPiServidores(verificar: boolean): Promise<void> {
  set(piServidores, await pedir('piRemoto.listar', { verificar }, { timeoutMs: 30_000 }))
}

const trocarServidor = (s: PiRemotoPublico): void => update(piServidores, (lista) => lista.map((x) => (x.hostId === s.hostId ? s : x)))

const verificarServidor = (hostId: string): void =>
  void acao(`prVer:${hostId}`, async () => trocarServidor(await pedir('piRemoto.verificar', { hostId }, { timeoutMs: 30_000 })))

const instalarNoServidor = (hostId: string): void =>
  void acao(`prInst:${hostId}`, async () => trocarServidor(await pedir('piRemoto.instalar', { hostId }, { timeoutMs: 30_000 })))

function entrarNoServidor(hostId: string): void {
  const senha = read(senhaServidor)[hostId] ?? ''
  void acao(`prEntrar:${hostId}`, async () => {
    try {
      // O mesmo "senha uma vez só" da aba Hosts: a chave do ARGUS vai para o servidor; a senha, não fica.
      const r = await pedir('hosts.semSenha', { id: hostId, senha }, { timeoutMs: 120_000 })
      if (!r.ok) throw new Error(r.erro || t('pr.entrarFalhou'))
    } finally {
      update(senhaServidor, (x) => ({ ...x, [hostId]: '' }))
    }
    await carregarPiServidores(false)
  })
}

function EntrarNoServidor({ s }: { s: PiRemotoPublico }) {
  const rodando = estaOcupado(`prEntrar:${s.hostId}`)
  const senha = read(senhaServidor)[s.hostId] ?? ''
  return (
    <Callout tone="warning" icon="warning" title={t('pr.semAcessoTitulo')}>
      <Stack gap="xs">
        <Text size="sm">{t('pr.semAcessoTexto')}</Text>
        <Input
          label={t('pr.senha')}
          type="password"
          value={senha}
          disabled={rodando}
          onChange={(v) => update(senhaServidor, (x) => ({ ...x, [s.hostId]: v }))}
          onSubmit={() => senha && entrarNoServidor(s.hostId)}
        />
        <Row gap="sm" align="center">
          <Button size="sm" variant="solid" tone="accent" icon="check" disabled={rodando || !senha} onPress={() => entrarNoServidor(s.hostId)}>
            {rodando ? t('pr.entrando') : t('pr.entrar')}
          </Button>
          {rodando && <Spinner label={t('pr.entrando')} labelHidden />}
        </Row>
      </Stack>
    </Callout>
  )
}

function InstalandoNoServidor({ s, inst }: { s: PiRemotoPublico; inst: InstalacaoPiPublica }) {
  const etapa = t(`pi.etapa.${inst.etapa ?? 'baixar'}` as 'pi.etapa.baixar')
  return (
    <Callout tone="accent" icon="download" title={t('pr.instalandoTitulo')}>
      <Stack gap="xs">
        <Row gap="sm">
          <Spinner label={etapa} labelHidden />
          <Text size="sm">{etapa}</Text>
        </Row>
        {inst.linhas.length > 0 && <Code block>{inst.linhas.slice(-6).join('\n')}</Code>}
        <Row>
          <Button
            size="sm"
            variant="ghost"
            icon="stop"
            disabled={estaOcupado(`prCancelar:${s.hostId}`)}
            onPress={() => void acao(`prCancelar:${s.hostId}`, async () => trocarServidor(await pedir('piRemoto.cancelar', { hostId: s.hostId }, { timeoutMs: 30_000 })))}
          >
            {t('geral.cancelar')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function SemPiNoServidor({ s }: { s: PiRemotoPublico }) {
  const inst = s.instalacao
  const falhou = inst && inst.ok === false && inst.falha !== 'cancelado'
  const falha = inst?.falha === 'fora-do-path' ? 'foraDoPath' : (inst?.falha ?? 'saida')
  return (
    <Callout tone={falhou ? 'danger' : 'warning'} icon={falhou ? 'error' : 'warning'} title={falhou ? t('pr.falhaTitulo') : t('pr.semPiTitulo')}>
      <Stack gap="xs">
        <Text size="sm">{!falhou ? t('pr.semPiTexto') : falha === 'foraDoPath' ? t('pr.foraDoPath') : t(`pi.falha.${falha}` as 'pi.falha.saida')}</Text>
        {falhou && inst?.detalhe && (inst.falha === 'saida' || inst.falha === 'baixar') && <Code block>{inst.detalhe}</Code>}
        {falhou && inst && <SaidaDoInstalador linhas={inst.linhas} />}
        {inst?.falha === 'cancelado' && (
          <Text size="xs" muted>
            {t('pi.falha.cancelado')}
          </Text>
        )}
        <Row gap="sm">
          <Button size="sm" variant="solid" icon="download" disabled={estaOcupado(`prInst:${s.hostId}`)} onPress={() => instalarNoServidor(s.hostId)}>
            {falhou ? t('pi.tentarDeNovo') : t('pr.instalar')}
          </Button>
          <Button size="sm" variant="ghost" icon="refresh" disabled={s.verificando} onPress={() => verificarServidor(s.hostId)}>
            {t('pi.verificar')}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

function PiProntoNoServidor({ s }: { s: PiRemotoPublico }) {
  const inst = s.instalacao
  const novo = inst?.ok && read(piServidorVisto)[s.hostId] !== inst.fim
  const levando = estaOcupado(`prLevar:${s.hostId}`)
  const detalhes = [
    ...(s.pi?.caminho ? [{ label: 'Pi', value: s.pi.caminho }] : []),
    ...(s.sincronizado ? [{ label: t('pr.arquivo'), value: s.sincronizado.arquivo }] : []),
    ...(s.link ? [{ label: t('pr.link'), value: s.link }] : [])
  ]
  return (
    <Stack gap="xs">
      {novo && inst && (
        <Callout tone="success" icon="check" title={t('pr.instaladoTitulo', { versao: inst.versao ?? '' })}>
          <Stack gap="xs">
            <Text size="sm">{inst.orcaVe ? t('pi.instaladoOrcaVe') : t('pr.instaladoAbrir')}</Text>
            <Row>
              <Button size="sm" variant="ghost" onPress={() => update(piServidorVisto, (x) => ({ ...x, [s.hostId]: inst.fim ?? 0 }))}>
                {t('pi.entendi')}
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}
      <Switch
        label={t('pr.levar')}
        checked={s.levar}
        disabled={levando}
        onChange={(v) => void acao(`prLevar:${s.hostId}`, async () => trocarServidor(await pedir('piRemoto.levar', { hostId: s.hostId, levar: v }, { timeoutMs: 120_000 })))}
      />
      <Text size="xs" muted>
        {t('pr.levarDescricao')}
      </Text>
      {s.levar ? (
        <Stack gap="xs">
          {s.tunel?.ativo ? (
            <Text size="sm" tone="success">
              {t('pr.tunelOk', { porta: s.tunel.porta ?? '' })}
            </Text>
          ) : s.tunel?.erro ? (
            <Text size="sm" tone="danger">
              {t('pr.tunelErro', { erro: s.tunel.erro })}
            </Text>
          ) : (
            <Text size="sm" muted>
              {s.acesso === 'conectado' ? t('pr.tunelAbrindo') : t('pr.tunelEsperando')}
            </Text>
          )}
          {s.sincronizado && <Text size="sm">{t('pr.sincronizado', { provedores: s.sincronizado.provedores, modelos: s.sincronizado.modelos })}</Text>}
          {s.erroSincronizar && (
            <Text size="sm" tone="danger">
              {t('pr.erroSincronizar', { erro: s.erroSincronizar.slice(0, 400) })}
            </Text>
          )}
        </Stack>
      ) : (
        <Text size="sm" muted>
          {t('pr.desligado')}
        </Text>
      )}
      {s.orcaVe === true ? (
        <Text size="sm" tone="success">
          {t('pr.orcaVe')}
        </Text>
      ) : s.semServidorOrca ? (
        <Text size="sm" muted>
          {t('pr.semServidorOrca')}
        </Text>
      ) : s.orcaVe === false ? (
        <Text size="sm" tone="warning">
          {t('pr.orcaNaoVe')}
        </Text>
      ) : null}
      <Text size="xs" muted>
        {t('pr.pcLigado')}
      </Text>
      {detalhes.length > 0 && (
        <Collapsible title={t('pr.detalhes')}>
          <KeyValue items={detalhes} />
        </Collapsible>
      )}
      <Row>
        <Button size="sm" variant="ghost" icon="refresh" disabled={s.verificando} onPress={() => verificarServidor(s.hostId)}>
          {t('pi.verificar')}
        </Button>
      </Row>
    </Stack>
  )
}

const NOMES_AGENTES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  droid: 'Droid',
  amp: 'Amp'
}

/** As ferramentas do ARGUS para os agentes do servidor: com elas, os servidores se enxergam. */
function FerramentasNoServidor({ s }: { s: PiRemotoPublico }) {
  const mudando = estaOcupado(`prFerr:${s.hostId}`)
  const ok = (s.mcp?.agentes ?? []).filter((a) => a.ok).map((a) => NOMES_AGENTES[a.agente] ?? a.agente)
  const falhas = (s.mcp?.agentes ?? []).filter((a) => !a.ok)
  return (
    <Stack gap="xs">
      <Switch
        label={t('pr.ferramentas')}
        checked={s.ferramentas}
        disabled={mudando}
        onChange={(v) => void acao(`prFerr:${s.hostId}`, async () => trocarServidor(await pedir('piRemoto.ferramentas', { hostId: s.hostId, ligadas: v }, { timeoutMs: 120_000 })))}
      />
      <Text size="xs" muted>
        {t('pr.ferramentasDescricao')}
      </Text>
      {!s.ferramentas ? (
        <Text size="sm" muted>
          {t('pr.ferramentasDesligadas')}
        </Text>
      ) : s.mcp ? (
        <Stack gap="xs">
          {ok.length > 0 ? (
            <Text size="sm" tone="success">
              {t('pr.ferramentasOk', { agentes: ok.join(', ') })}
            </Text>
          ) : (
            falhas.length === 0 && (
              <Text size="sm" muted>
                {t('pr.ferramentasSemAgente')}
              </Text>
            )
          )}
          {falhas.map((a) => (
            <Text key={a.agente} size="sm" tone="warning">
              {t('pr.ferramentasFalhou', { agente: NOMES_AGENTES[a.agente] ?? a.agente, erro: (a.erro ?? '').slice(0, 300) })}
            </Text>
          ))}
        </Stack>
      ) : (
        <Text size="sm" muted>
          {s.tunel?.erro ? t('pr.tunelErro', { erro: s.tunel.erro }) : t('pr.ferramentasAbrindo')}
        </Text>
      )}
    </Stack>
  )
}

function ServidorPi({ s }: { s: PiRemotoPublico }) {
  const inst = s.instalacao
  let corpo
  if (s.semShell)
    corpo = (
      <Text size="sm" muted>
        {t('pr.semShell')}
      </Text>
    )
  else if (s.acesso === 'sem-acesso' && !inst?.rodando) corpo = <EntrarNoServidor s={s} />
  else if (s.verificando && s.pi === undefined)
    corpo = (
      <Row gap="sm">
        <Spinner label={t('pr.verificando')} labelHidden />
        <Text size="sm">{t('pr.verificando')}</Text>
      </Row>
    )
  else if (s.pi !== undefined || inst?.rodando)
    corpo = (
      <Stack gap="sm">
        <FerramentasNoServidor s={s} />
        {inst?.rodando ? <InstalandoNoServidor s={s} inst={inst} /> : s.pi === null ? <SemPiNoServidor s={s} /> : <PiProntoNoServidor s={s} />}
      </Stack>
    )
  else
    corpo = (
      <Stack gap="xs">
        <Text size="sm" muted>
          {s.erro ? t('pr.erroVerificar', { erro: s.erro.slice(0, 400) }) : s.orcaConectado === false ? t('pr.orcaDesconectado') : t('pr.naoVerificado')}
        </Text>
        <Row>
          <Button size="sm" variant="outline" icon="refresh" disabled={s.verificando || estaOcupado(`prVer:${s.hostId}`)} onPress={() => verificarServidor(s.hostId)}>
            {t('pi.verificar')}
          </Button>
        </Row>
      </Stack>
    )
  return (
    <Card title={s.nome}>
      <Stack gap="sm">
        <Row gap="xs" wrap>
          {s.pi ? <Badge tone="success">{s.pi.versao ? t('pr.badgePi', { versao: s.pi.versao }) : 'Pi'}</Badge> : s.pi === null ? <Badge tone="warning">{t('pr.badgeSemPi')}</Badge> : null}
          {s.acesso === 'sem-acesso' && <Badge tone="warning">{t('pr.badgeSemAcesso')}</Badge>}
          {s.ferramentas && (s.mcp?.agentes ?? []).some((a) => a.ok) && <Badge tone="accent">{t('pr.badgeFerramentas')}</Badge>}
          {s.pi && s.levar && s.tunel?.ativo && <Badge tone="accent">{t('pr.badgeLigado')}</Badge>}
          {s.orcaVe === true && <Badge tone="success">{t('pr.badgeNoSeletor')}</Badge>}
          {s.verificando && s.pi !== undefined && <Spinner label={t('pr.verificando')} labelHidden />}
        </Row>
        {corpo}
      </Stack>
    </Card>
  )
}

function PiNosServidores() {
  const lista = read(piServidores)
  return (
    <Stack gap="sm">
      <Heading level={3}>{t('pr.titulo')}</Heading>
      <Text size="sm" muted>
        {t('pr.descricao')}
      </Text>
      {lista.length === 0 ? (
        <EmptyState icon="globe" title={t('pr.nenhum')} description={t('pr.nenhumTexto')} />
      ) : (
        lista.map((s) => <ServidorPi key={s.hostId} s={s} />)
      )}
    </Stack>
  )
}

function AbaProvedores() {
  const lista = read(provedores)
  return (
    <Stack gap="md">
      <Text size="sm" muted>
        {t('prov.explica')}
      </Text>
      <ListaDoOrca />
      <PiNosServidores />
      {lista.length === 0 ? (
        <EmptyState icon="plug" title={t('prov.nenhum')} description={t('prov.nenhumTexto')} />
      ) : (
        <Stack gap="sm">
          {lista.map((p) => (
            <CartaoProvedor key={p.id} p={p} />
          ))}
        </Stack>
      )}
      <NovoProvedor />
      <ClaudeCodeCard />
    </Stack>
  )
}

// ---------- contas (troca automática quando uma bate o limite) ----------

const contas = atom<EstadoContasPublico | null>(null)

async function carregarContas(atualizar = false): Promise<void> {
  set(contas, await pedir('contas.estado', { atualizar }, { timeoutMs: 60_000 }))
}

function horaCurta(ms: number): string {
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return ms - Date.now() > 20 * 3_600_000 ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${hh}:${mm}` : `${hh}:${mm}`
}

function textoDoUso(uso: AgenteContasPublico['uso']): string {
  if (!uso) return ''
  const partes: string[] = []
  const janela = (rotulo: string, j?: { usado: number; reiniciaEm?: number }): void => {
    if (!j) return
    partes.push(`${rotulo} ${Math.round(j.usado)}%${j.reiniciaEm && j.usado >= 100 ? ` (${t('contas.voltaAs', { hora: horaCurta(j.reiniciaEm) })})` : ''}`)
  }
  janela(t('contas.usoSessao'), uso.sessao)
  janela(t('contas.usoSemanal'), uso.semanal)
  janela(t('contas.usoMensal'), uso.mensal)
  return partes.join(' · ')
}

function CartaoAgenteContas({ a }: { a: AgenteContasPublico }) {
  const nome = a.agente === 'claude' ? 'Claude Code' : 'Codex'
  const uso = textoDoUso(a.uso)
  return (
    <Card title={nome} description={a.sistema ? t('contas.usandoSistema') : undefined}>
      <Stack gap="sm">
        {uso && (
          <Text size="sm" muted>
            {t('contas.usoAgora', { uso })}
          </Text>
        )}
        {a.contas.length === 0 ? (
          <Text size="sm" muted>
            {t('contas.nenhumaConta', { agente: nome })}
          </Text>
        ) : (
          a.contas.map((c) => (
            <Row key={c.id} gap="sm" align="center" wrap>
              <Box grow gap="none" minWidth={0}>
                <Text size="sm" weight={c.emUso ? 'semibold' : 'regular'} truncate>
                  {c.rotulo}
                </Text>
                {c.limitadaAte && (
                  <Text size="xs" tone="warning">
                    {t('contas.noLimiteAte', { hora: horaCurta(c.limitadaAte) })}
                  </Text>
                )}
              </Box>
              {c.emUso && <Badge tone="accent">{t('contas.emUso')}</Badge>}
              {c.limitadaAte ? <Badge tone="warning">{t('contas.noLimite')}</Badge> : <Badge tone="success">{t('contas.livre')}</Badge>}
              {!c.emUso && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={estaOcupado(`usar:${a.agente}`)}
                  onPress={() => void acao(`usar:${a.agente}`, async () => set(contas, await pedir('contas.usar', { agente: a.agente, conta: c.id }, { timeoutMs: 60_000 })))}
                >
                  {t('contas.usarEsta')}
                </Button>
              )}
              {!!c.limitadaAte && (
                <Button size="xs" variant="ghost" tooltip={t('contas.liberarDica')} onPress={() => void acao(`liberar:${a.agente}`, async () => set(contas, await pedir('contas.liberar', { agente: a.agente, conta: c.id })))}>
                  {t('contas.liberar')}
                </Button>
              )}
            </Row>
          ))
        )}
      </Stack>
    </Card>
  )
}

function AbaContas() {
  const e = read(contas)
  if (!e) return <Spinner label={t('geral.carregando')} />
  return (
    <Stack gap="md">
      <Text size="sm" muted>
        {t('contas.explica')}
      </Text>
      <Switch label={t('contas.ligar')} checked={e.ligado} onChange={(v) => void acao('contasConfig', async () => set(contas, await pedir('contas.config', { ligado: v })))} />
      <Switch label={t('contas.retomar')} checked={e.retomar} disabled={!e.ligado} onChange={(v) => void acao('contasConfig', async () => set(contas, await pedir('contas.config', { retomar: v })))} />
      {e.erro && (
        <Callout tone="danger" icon="error" title={t('contas.erroTitulo')}>
          <Text size="sm">{e.erro.slice(0, 800)}</Text>
        </Callout>
      )}
      {e.agentes.length === 0 && !e.erro ? (
        <EmptyState icon="agent" title={t('contas.vazioTitulo')} description={t('contas.vazioTexto')} />
      ) : (
        <Stack gap="sm">
          {e.agentes.map((a) => (
            <CartaoAgenteContas key={a.agente} a={a} />
          ))}
        </Stack>
      )}
      <Row gap="sm" align="center" wrap>
        <Button size="sm" variant="outline" icon="refresh" disabled={e.verificando || estaOcupado('contasVerificar')} onPress={() => void acao('contasVerificar', () => carregarContas(true))}>
          {e.verificando || estaOcupado('contasVerificar') ? t('contas.verificando') : t('contas.verificar')}
        </Button>
        {e.verificadoEm && (
          <Text size="xs" muted>
            {t('contas.verificadoEm')} <RelativeTime at={e.verificadoEm} format="short" />
          </Text>
        )}
      </Row>
      <Collapsible title={t('contas.historico')} description={e.historico.length ? String(e.historico.length) : t('contas.semHistorico')}>
        {e.historico.length === 0 ? (
          <Text size="sm" muted>
            {t('contas.semHistorico')}
          </Text>
        ) : (
          <Stack gap="xs">
            {e.historico.map((h, i) => (
              <Text key={`h${i}`} size="sm">
                <RelativeTime at={h.em} format="short" muted /> — {h.texto.slice(0, 400)}
              </Text>
            ))}
          </Stack>
        )}
      </Collapsible>
    </Stack>
  )
}

// ---------- agentes e MCP ----------

const FERRAMENTAS = [
  'argus_providers',
  'argus_ask',
  'argus_subagents',
  'argus_mission_start',
  'argus_mission_status',
  'argus_job',
  'argus_orca_agents',
  'argus_spawn_agent',
  'argus_agent_read',
  'argus_agent_send',
  'argus_hosts',
  'argus_host_exec',
  'argus_host_ls',
  'argus_host_read',
  'argus_host_write',
  'argus_host_copy',
  'argus_host_link'
]

function salvarConfigOrq(mudancas: Partial<ConfigOrq>): void {
  void acao('configOrq', async () => set(configOrq, await pedir('orq.config', mudancas)))
}

function salvarConfigGeral(mudancas: Partial<ConfigGeral>): void {
  void acao('configGeral', async () => set(configGeral, await pedir('geral.config', mudancas)))
}

function AbaFerramentas() {
  const g = read(geral)
  const c = read(configOrq)
  const cg = read(configGeral)
  const ctx = read(contexto)
  const rotas = ctx?.rotas ?? []
  const opcoesRota = (vazio: string) => [{ value: VAZIO, label: vazio }, ...rotas.map((r) => ({ value: r.valor, label: r.rotulo }))]
  return (
    <Stack gap="md">
      <Card title={t('mcp.titulo')} description={t('mcp.descricao')}>
        <Stack gap="sm">
          {g && (
            <KeyValue
              items={[
                { label: t('mcp.endereco'), value: g.mcp.url, code: true },
                { label: t('mcp.estado'), value: g.mcp.ouvindo ? t('mcp.ouvindo') : `${t('mcp.parado')}: ${g.mcp.erro ?? ''}`, tone: g.mcp.ouvindo ? 'success' : 'danger' },
                { label: t('mcp.chamadas'), value: g.mcp.chamadas ?? 0 },
                { label: t('mcp.ultima'), value: g.mcp.ultimaFerramenta ?? '—' }
              ]}
            />
          )}
          <Callout tone="accent" icon="info" title={t('mcp.comoTitulo')}>
            <Text size="sm">{t('mcp.comoTexto')}</Text>
          </Callout>
          <Collapsible title={t('mcp.lista')} description={t('mcp.listaN', { n: FERRAMENTAS.length })}>
            <Stack gap="xs">
              {FERRAMENTAS.map((nome) => (
                <Text key={nome} size="sm">
                  <Code>{nome}</Code> — {t(`ferramenta.${nome}` as Chave)}
                </Text>
              ))}
            </Stack>
          </Collapsible>
        </Stack>
      </Card>
      {c && (
        <Card title={t('cfg.orqTitulo')} description={t('cfg.orqDescricao')}>
          <Stack gap="sm">
            <Slider label={t('cfg.maxParalelo')} min={1} max={12} step={1} showValue value={c.maxParalelo} onChange={(v) => salvarConfigOrq({ maxParalelo: v })} />
            <Slider label={t('cfg.maxFrentes')} min={1} max={8} step={1} showValue value={c.maxFrentes} onChange={(v) => salvarConfigOrq({ maxFrentes: v })} />
            <Slider label={t('cfg.rodadas')} min={0} max={3} step={1} showValue value={c.rodadasRevisao} onChange={(v) => salvarConfigOrq({ rodadasRevisao: v })} />
            <Slider label={t('cfg.limiteAgente')} min={5} max={240} step={5} showValue value={Math.min(240, c.limiteAgenteMin)} onChange={(v) => salvarConfigOrq({ limiteAgenteMin: v })} />
            {(ctx?.agentes.length ?? 0) > 0 && (
              <Select
                label={t('cfg.agentePadrao')}
                value={c.agentePadrao}
                options={(ctx?.agentes ?? []).map((a) => ({ value: a.id, label: a.nome }))}
                onChange={(v) => salvarConfigOrq({ agentePadrao: v })}
              />
            )}
            <Select label={t('cfg.planejador')} value={paraSelect(c.modeloPlanejador)} options={opcoesRota(t('cfg.usarPadrao'))} onChange={(v) => salvarConfigOrq({ modeloPlanejador: deSelect(v) })} />
            <Select label={t('cfg.revisor')} value={paraSelect(c.modeloRevisor)} options={opcoesRota(t('cfg.revisorAuto'))} onChange={(v) => salvarConfigOrq({ modeloRevisor: deSelect(v) })} />
            <Select label={t('cfg.sintese')} value={paraSelect(c.modeloSintese)} options={opcoesRota(t('cfg.usarPlanejador'))} onChange={(v) => salvarConfigOrq({ modeloSintese: deSelect(v) })} />
            <Textarea label={t('cfg.pool')} placeholder={t('cfg.poolExemplo')} rows={3} value={read(poolTexto)} onChange={(v) => set(poolTexto, v)} />
            <Row gap="sm" wrap>
              {rotas.length > 0 && (
                <Select
                  label={t('cfg.poolAdicionar')}
                  labelHidden
                  value=""
                  placeholder={t('cfg.poolAdicionar')}
                  options={rotas.map((r) => ({ value: r.valor, label: r.rotulo }))}
                  onChange={(v) => update(poolTexto, (x) => (x.split('\n').includes(v) ? x : `${x.trim() ? `${x.trim()}\n` : ''}${v}`))}
                />
              )}
              <Button
                size="sm"
                icon="check"
                onPress={() =>
                  salvarConfigOrq({
                    poolSubagentes: read(poolTexto)
                      .split('\n')
                      .map((x) => x.trim())
                      .filter(Boolean)
                  })
                }
              >
                {t('cfg.poolSalvar')}
              </Button>
            </Row>
          </Stack>
        </Card>
      )}
      {cg && (
        <Card title={t('cfg.geralTitulo')}>
          <Stack gap="sm">
            <Slider label={t('cfg.keepalive')} min={5} max={120} step={5} showValue value={cg.keepaliveSegundos} onChange={(v) => salvarConfigGeral({ keepaliveSegundos: v })} />
            <Switch label={t('cfg.ferramentasHosts')} checked={cg.ferramentasDeHosts} onChange={(v) => salvarConfigGeral({ ferramentasDeHosts: v })} />
            <Input label={t('cfg.cliOrca')} placeholder={t('cfg.cliOrcaAuto')} defaultValue={cg.cliOrca} onSubmit={(v) => salvarConfigGeral({ cliOrca: v })} />
          </Stack>
        </Card>
      )}
      {g && (
        <Text size="xs" muted>
          ARGUS {g.versao}
        </Text>
      )}
    </Stack>
  )
}

export default function Panel() {
  return (
    <Stack gap="md">
      <ErroGlobal />
      <Avisos />
      <Tabs label={t('aba.rotulo')} value={read(aba)} onChange={(v) => set(aba, v)}>
        <Tab value="missoes" label={t('aba.missoes')} icon="rocket">
          <AbaMissoes />
        </Tab>
        <Tab value="provedores" label={t('aba.provedores')} icon="plug">
          <AbaProvedores />
        </Tab>
        <Tab value="contas" label={t('aba.contas')} icon="agent">
          <AbaContas />
        </Tab>
        <Tab value="ferramentas" label={t('aba.ferramentas')} icon="wrench">
          <AbaFerramentas />
        </Tab>
      </Tabs>
    </Stack>
  )
}
