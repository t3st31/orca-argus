// O contrato entre os painéis (src/panel.tsx, src/hosts.tsx) e o worker (src/worker.ts), declarado
// uma vez só: os dois lados leem daqui. Só tipos (nada roda).
export {}

export type IdiomaUi = 'pt-BR' | 'en' | 'es'

export type PresetPublico = {
  id: string
  nome: string
  protocolo: 'openai' | 'anthropic'
  baseUrl: string
  precisaChave: boolean
  site?: string
  local?: boolean
  anthropic: boolean
  /** Arquivo do ícone (assets/provedores/…); vazio nos personalizados (o painel gera pelo nome). */
  icone: string
}

export type DetalheModeloPublico = { contexto?: number; saidaMax?: number; imagem?: boolean; raciocinio?: boolean }

export type ProvedorPublico = {
  id: string
  presetId: string
  nome: string
  protocolo: 'openai' | 'anthropic'
  baseUrl: string
  anthropicBaseUrl?: string
  /** Todos os modelos (até 3000). */
  modelos: string[]
  totalModelos: number
  /** Os que aparecem no Orca, nas missões e no Claude Code (o padrão primeiro). */
  modelosAtivos: string[]
  /** Adicionados pelo nome (dá para tirar). */
  modelosManuais: string[]
  detalhes: Record<string, DetalheModeloPublico>
  modeloPadrao?: string
  ativo: boolean
  temChave: boolean
  padrao: boolean
  /** Arquivo do ícone dentro do plugin. */
  icone: string
  /** Aparece na lista de modelos do Orca (pelo Pi). */
  noOrca: boolean
  teste?: { ok: boolean; em: number; detalhe?: string; latenciaMs?: number }
}

/** A lista de modelos do Orca: os provedores do ARGUS entram pelo agente Pi (~/.pi/agent/models.json). */
export type EstadoPiPublico = {
  arquivo: string
  existe: boolean
  provedores: number
  modelos: number
  mudou: boolean
  erro?: string
  em: number
  /** O Pi está entre os agentes do Orca (null: ainda não se sabe). */
  instalado: boolean | null
  /** O botão "Instalar o Pi": rodando, ou como terminou da última vez. */
  instalacao?: InstalacaoPiPublica
}

export type InstalacaoPiPublica = {
  rodando: boolean
  etapa?: 'baixar' | 'instalar' | 'conferir' | 'orca'
  /** As últimas linhas do instalador oficial, sem cores. */
  linhas: string[]
  ok?: boolean
  /** Por que parou (o painel explica no idioma de agora). */
  falha?: 'baixar' | 'formato' | 'cancelado' | 'tempo' | 'saida' | 'fora-do-path'
  /** A mensagem do instalador ou do download, como veio. */
  detalhe?: string
  versao?: string
  comando?: string
  /** Depois de instalar: o Orca já lista o Pi entre os agentes. */
  orcaVe?: boolean
  inicio: number
  fim?: number
}

/**
 * O Pi num servidor SSH do Orca: um workspace SSH roda os agentes no próprio servidor, então o Pi e
 * os provedores do ARGUS precisam estar lá (os provedores chegam pela ponte deste computador, por um
 * túnel da conexão SSH do plugin).
 */
export type PiRemotoPublico = {
  hostId: string
  nome: string
  origem: 'local' | 'orca' | 'ssh-config' | 'manual'
  /** A conexão SSH do plugin com o servidor. */
  acesso: 'desconectado' | 'conectando' | 'conectado' | 'reconectando' | 'sem-acesso' | 'erro'
  erroAcesso?: string
  /** O Orca está conectado ao servidor (null: o Orca não respondeu). */
  orcaConectado?: boolean | null
  verificando: boolean
  verificadoEm?: number
  /** Servidor sem shell POSIX (Windows): o Pi lá fica de fora. */
  semShell?: boolean
  /** O Pi lá: null quando não está instalado; ausente enquanto não se sabe. */
  pi?: { versao?: string; caminho?: string } | null
  /** O Orca de lá já lista o Pi entre os agentes (null: não deu para saber). */
  orcaVe?: boolean | null
  /** O Orca ainda não abriu um workspace neste servidor. */
  semServidorOrca?: boolean
  /** Os provedores vão para este servidor (ligado por padrão). */
  levar: boolean
  /** As ferramentas do ARGUS (MCP) para os agentes deste servidor (ligadas por padrão): eles enxergam os outros servidores. */
  ferramentas: boolean
  /** Em quais agentes de lá as ferramentas foram registradas. */
  mcp?: { agentes: { agente: string; ok: boolean; erro?: string }[]; em: number }
  sincronizado?: { provedores: number; modelos: number; em: number; arquivo: string }
  erroSincronizar?: string
  tunel?: { ativo: boolean; porta?: number; erro?: string }
  /** O link `pi` que o ARGUS pôs numa pasta onde o Orca de lá procura. */
  link?: string
  instalacao?: InstalacaoPiPublica
  erro?: string
}

export type JanelaPublica = { usado: number; reiniciaEm?: number }
export type UsoContaPublico = { status: string; contaLida?: string; sessao?: JanelaPublica; semanal?: JanelaPublica; mensal?: JanelaPublica; plano?: string; erro?: string; atualizadoEm?: number }
export type ContaPublica = { id: string; rotulo: string; email: string; emUso: boolean; limitadaAte?: number; motivo?: string }
export type AgenteContasPublico = { agente: 'claude' | 'codex'; contas: ContaPublica[]; sistema: boolean; uso?: UsoContaPublico }
export type EstadoContasPublico = {
  ligado: boolean
  retomar: boolean
  agentes: AgenteContasPublico[]
  historico: { em: number; texto: string }[]
  verificadoEm?: number
  erro?: string
  verificando: boolean
}

export type ConfigClaudeCode = { provedorId: string; modelo: string; modeloRapido?: string; remotos?: boolean }

export type EstadoServidor = { ouvindo: boolean; porta: number; erro?: string; chamadas?: number; pedidos?: number; ultimaChamada?: number; ultimoPedido?: number; ultimoErro?: string; ultimaFerramenta?: string }

export type ConfigGeral = { keepaliveSegundos: number; ferramentasDeHosts: boolean; cliOrca: string }

export type EstadoGeral = {
  versao: string
  config: ConfigGeral
  mcp: EstadoServidor & { url: string }
  ponte: EstadoServidor
  provedores: number
  hosts: number
  missoesRodando: number
  claudeCode: ConfigClaudeCode | null
  pi: EstadoPiPublico
  avisos: string[]
}

export type FrentePublica = {
  id: string
  indice: number
  papel: string
  titulo: string
  objetivo: string
  estado: 'fila' | 'rodando' | 'esperando' | 'concluida' | 'falhou' | 'cancelada'
  saida?: string
  erro?: string
  rota?: string
  inicio?: number
  fim?: number
  terminalId?: string
  workspaceId?: string
}

export type ParecerPublico = { rodada: number; revisor: string; aprovado: boolean; resumo: string; falhas: { criterio: string; motivo: string; onde: string; correcao: string; frente: number }[] }

export type MissaoPublica = {
  id: string
  titulo: string
  pedido: string
  modo: 'api' | 'orca'
  estado: 'planejando' | 'executando' | 'revisando' | 'sintetizando' | 'concluida' | 'falhou' | 'cancelada'
  criadaEm: number
  terminadaEm?: number
  planejador?: string
  rodada: number
  rodadasMax: number
  frentes: FrentePublica[]
  pareceres: ParecerPublico[]
  sintese?: string
  erro?: string
  agente?: string
  eventos: { em: number; texto: string }[]
  uso: { entrada: number; saida: number }
}

export type ConfigOrq = {
  maxParalelo: number
  maxFrentes: number
  rodadasRevisao: number
  modeloPlanejador: string
  modeloRevisor: string
  modeloSintese: string
  poolSubagentes: string[]
  agentePadrao: string
  limiteAgenteMin: number
}

export type WorkspacePublico = { id: string; nome: string; caminho: string; hostId: string | null; tipo: 'worktree' | 'folder'; projectId?: string | null; branch?: string | null }

export type ContextoOrq = {
  workspaces: WorkspacePublico[]
  focado?: string
  agentes: { id: string; nome: string; padrao: boolean }[]
  papeis: { id: string; nome: string }[]
  config: ConfigOrq
  rotas: { valor: string; rotulo: string }[]
  erroOrca?: string
}

export type HostPublico = {
  id: string
  nome: string
  origem: 'local' | 'orca' | 'ssh-config' | 'manual'
  host?: string
  porta?: number
  usuario?: string
  alias?: string
  orcaId?: string
  orcaConectado?: boolean | null
  orcaPedeSenha?: boolean
  orcaReconectaAoIniciar?: boolean
  estado: 'local' | 'desconectado' | 'conectando' | 'conectado' | 'reconectando' | 'sem-acesso' | 'erro'
  erro?: string
  manter: boolean
  conectadoDesde?: number
  semSenhaEm?: number
  /** O plugin entrou com a senha digitada (só na memória, até desconectar). */
  comSenha?: boolean
  plataforma?: string
  impressaoHost?: string
}

export type PassoPublico = { passo: string; ok: boolean; detalhe?: string }

export type EntradaPublica = { nome: string; caminho: string; tipo: 'pasta' | 'arquivo' | 'link' | 'outro'; tamanho: number; modificado: number }

export type TrabalhoPublico = { id: string; tipo: string; estado: 'rodando' | 'ok' | 'erro'; inicio: number; fim?: number; progresso?: string; resultado?: string; erro?: string; titulo?: string }

declare module 'orca' {
  interface PluginRequests {
    'geral.estado': { output: EstadoGeral }
    'geral.idioma': { input: { idioma: string }; output: null }
    'geral.config': { input: Partial<ConfigGeral>; output: ConfigGeral }

    'provedores.listar': { output: { presets: PresetPublico[]; provedores: ProvedorPublico[]; claudeCode: ConfigClaudeCode | null } }
    'provedores.adicionar': {
      input: { presetId: string; nome?: string; baseUrl?: string; chave?: string; modeloPadrao?: string; protocolo?: 'openai' | 'anthropic'; anthropicBaseUrl?: string }
      output: { provedor: ProvedorPublico; teste?: { ok: boolean; detalhe: string; latenciaMs?: number } }
    }
    'provedores.atualizar': {
      input: { id: string; nome?: string; baseUrl?: string; chave?: string; modeloPadrao?: string; ativo?: boolean; anthropicBaseUrl?: string; noOrca?: boolean }
      output: ProvedorPublico
    }
    'provedores.remover': { input: { id: string }; output: null }
    'provedores.padrao': { input: { id: string }; output: null }
    'provedores.modelos': { input: { id: string }; output: { modelos: string[] } }
    'provedores.testar': { input: { id: string; modelo?: string }; output: { ok: boolean; detalhe: string; latenciaMs?: number; modeloUsado?: string } }
    'provedores.claudeCode': { input: ConfigClaudeCode; output: ConfigClaudeCode | null }
    'provedores.ativos': { input: { id: string; ativos: string[] }; output: ProvedorPublico }
    'provedores.adicionarModelo': { input: { id: string; modelo: string }; output: ProvedorPublico }
    'provedores.removerModelo': { input: { id: string; modelo: string }; output: ProvedorPublico }
    'provedores.icone': { input: { id: string }; output: ProvedorPublico }
    'pi.sincronizar': { output: EstadoPiPublico }
    'pi.instalar': { output: EstadoPiPublico }
    'pi.cancelarInstalacao': { output: EstadoPiPublico }
    /** Os servidores SSH; `verificar`: entra (por chave) nos que o Orca tem conectados e olha o Pi. */
    'piRemoto.listar': { input: { verificar?: boolean }; output: PiRemotoPublico[] }
    'piRemoto.verificar': { input: { hostId: string }; output: PiRemotoPublico }
    'piRemoto.instalar': { input: { hostId: string }; output: PiRemotoPublico }
    'piRemoto.cancelar': { input: { hostId: string }; output: PiRemotoPublico }
    'piRemoto.levar': { input: { hostId: string; levar: boolean }; output: PiRemotoPublico }
    'piRemoto.ferramentas': { input: { hostId: string; ligadas: boolean }; output: PiRemotoPublico }

    'contas.estado': { input: { atualizar?: boolean }; output: EstadoContasPublico }
    'contas.config': { input: { ligado?: boolean; retomar?: boolean }; output: EstadoContasPublico }
    'contas.usar': { input: { agente: 'claude' | 'codex'; conta: string }; output: EstadoContasPublico }
    'contas.liberar': { input: { agente: 'claude' | 'codex'; conta: string }; output: EstadoContasPublico }

    'orq.contexto': { output: ContextoOrq }
    'orq.config': { input: Partial<ConfigOrq>; output: ConfigOrq }
    'orq.iniciar': {
      input: { pedido: string; modo: 'api' | 'orca'; contexto?: string; podeEscrever?: boolean; workspaceId?: string; agente?: string; isolar?: boolean; tarefas?: string[]; revisar?: boolean }
      output: { id: string }
    }
    'orq.listar': { output: MissaoPublica[] }
    'orq.obter': { input: { id: string }; output: MissaoPublica | null }
    'orq.cancelar': { input: { id: string }; output: null }
    'orq.remover': { input: { id: string }; output: null }
    'orq.abrirTerminal': { input: { terminalId: string }; output: { ok: boolean } }

    'hosts.listar': { input: { atualizar?: boolean }; output: { hosts: HostPublico[]; orcaLido: boolean; motivoOrca?: string } }
    /** Com `senha`: entra com ela (só nesta sessão do plugin, nunca gravada) e mantém a conexão. */
    'hosts.conectar': { input: { id: string; senha?: string }; output: HostPublico }
    'hosts.desconectar': { input: { id: string }; output: null }
    'hosts.manter': { input: { id: string; manter: boolean }; output: null }
    'hosts.adicionar': { input: { nome?: string; host: string; porta?: number; usuario: string }; output: HostPublico }
    'hosts.remover': { input: { id: string }; output: null }
    'hosts.semSenha': {
      input: { id: string; senha: string; keepaliveServidor?: boolean; senhaSudo?: string }
      output: { ok: boolean; passos: PassoPublico[]; chave?: string; reconectarNoOrca: boolean; erro?: string }
    }
    'hosts.ligar': { input: { origem: string; destino: string }; output: { ok: boolean; passos: PassoPublico[]; alias?: string; erro?: string } }

    'arquivos.listar': { input: { host: string; caminho: string }; output: { caminho: string; entradas: EntradaPublica[]; truncado: boolean } }
    'arquivos.ler': { input: { host: string; caminho: string }; output: { caminho: string; tamanho: number; truncado: boolean; binario: boolean; texto?: string } }
    'arquivos.criarPasta': { input: { host: string; caminho: string }; output: null }
    'arquivos.copiar': {
      input: { origem: { host: string; caminho: string }[]; destino: { host: string; caminho: string }; ignorar?: string[] }
      output: { trabalhos: string[] }
    }
    'arquivos.trabalhos': { output: TrabalhoPublico[] }
    'arquivos.cancelar': { input: { id: string }; output: null }
  }

  interface PluginPanelEvents {
    'missao.mudou': { missao: MissaoPublica }
    'missao.lista': { missoes: MissaoPublica[] }
    'missao.parcial': { missaoId: string; partes: Record<string, string> }
    'hosts.mudou': { hosts: HostPublico[] }
    'semSenha.passo': { id: string; passo: PassoPublico }
    'trabalho.mudou': { trabalho: TrabalhoPublico }
    'geral.mudou': { estado: EstadoGeral }
    'contas.mudou': { estado: EstadoContasPublico }
    'provedores.mudou': { provedores: ProvedorPublico[] }
    'piRemoto.mudou': { hosts: PiRemotoPublico[] }
  }
}
