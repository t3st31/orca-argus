// Painel ARGUS: missões (orquestração e subagentes), provedores externos e o Claude Code, e as
// ferramentas MCP para os agentes. Sem build: o Orca transpila ao abrir.
import {
  atom,
  Badge,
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
  Tabs,
  Text,
  Textarea,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import type {
  ConfigClaudeCode,
  ConfigGeral,
  ConfigOrq,
  ContextoOrq,
  EstadoGeral,
  FrentePublica,
  MissaoPublica,
  PresetPublico,
  ProvedorPublico
} from './protocol'
import { normalizarIdioma, t as traduzir, type Chave, type Params } from './i18n'
import { pedir } from './pedir'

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

function CartaoProvedor({ p }: { p: ProvedorPublico }) {
  const teste = read(testes)[p.id] ?? (p.teste ? { ok: p.teste.ok, detalhe: p.teste.detalhe ?? '', latenciaMs: p.teste.latenciaMs } : undefined)
  const noClaude = read(claude)?.provedorId === p.id
  const emEdicao = read(editando) === p.id
  const e = read(edicao)
  return (
    <Card title={p.nome} description={p.baseUrl}>
      <Stack gap="sm">
        <Row gap="xs" wrap>
          {p.padrao && <Badge tone="accent">{t('prov.padrao')}</Badge>}
          <Badge tone={p.ativo ? 'success' : 'neutral'}>{p.ativo ? t('prov.ativo') : t('prov.inativo')}</Badge>
          <Badge tone="neutral">{p.protocolo === 'anthropic' ? 'Anthropic' : 'OpenAI'}</Badge>
          {!p.temChave && presetDe(p.presetId)?.precisaChave && <Badge tone="danger">{t('prov.semChave')}</Badge>}
          {noClaude && <Badge tone="accent">Claude Code</Badge>}
          {teste && <Badge tone={teste.ok ? 'success' : 'danger'}>{teste.ok ? `${t('prov.testeOk')}${teste.latenciaMs ? ` · ${(teste.latenciaMs / 1000).toFixed(1)} s` : ''}` : t('prov.testeFalhou')}</Badge>}
        </Row>
        {teste && !teste.ok && (
          <Text size="xs" tone="danger">
            {teste.detalhe.slice(0, 600)}
          </Text>
        )}
        {p.modelos.length > 0 ? (
          <Select
            label={t('prov.modeloPadrao')}
            value={p.modeloPadrao ?? ''}
            placeholder={t('prov.escolhaModelo')}
            options={p.modelos.slice(0, 500).map((x) => ({ value: x, label: x }))}
            onChange={(v) => void acao(`modelo:${p.id}`, async () => (await pedir('provedores.atualizar', { id: p.id, modeloPadrao: v }), await carregarProvedores()))}
          />
        ) : (
          <Input
            label={t('prov.modeloPadrao')}
            placeholder={t('prov.modeloExemplo')}
            defaultValue={p.modeloPadrao ?? ''}
            onSubmit={(v) => void acao(`modelo:${p.id}`, async () => (await pedir('provedores.atualizar', { id: p.id, modeloPadrao: v }), await carregarProvedores()))}
          />
        )}
        <Text size="xs" muted>
          {t('prov.modelosN', { n: p.modelos.length })}
        </Text>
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

function NovoProvedor() {
  const n = read(novo)
  const preset = presetDe(n.presetId)
  const personalizado = n.presetId.startsWith('custom-')
  return (
    <Card title={t('prov.adicionarTitulo')} description={t('prov.adicionarDescricao')}>
      <Stack gap="sm">
        <Select
          label={t('prov.tipo')}
          value={n.presetId}
          options={read(presets).map((p) => ({ value: p.id, label: p.id === 'custom-openai' ? t('prov.customOpenai') : p.id === 'custom-anthropic' ? t('prov.customAnthropic') : p.nome }))}
          onChange={(v) => update(novo, (x) => ({ ...x, presetId: v, baseUrl: '', protocolo: (v === 'custom-anthropic' ? 'anthropic' : 'openai') as 'openai' | 'anthropic' }))}
        />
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
  const modelos = p ? [...new Set([p.modeloPadrao, ...p.modelos].filter(Boolean) as string[])] : []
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

function AbaProvedores() {
  const lista = read(provedores)
  return (
    <Stack gap="md">
      <Text size="sm" muted>
        {t('prov.explica')}
      </Text>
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
        <Tab value="ferramentas" label={t('aba.ferramentas')} icon="wrench">
          <AbaFerramentas />
        </Tab>
      </Tabs>
    </Stack>
  )
}
