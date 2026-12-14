// O contrato entre os painéis (src/panel.tsx, src/hosts.tsx) e o worker (src/worker.ts), declarado
// uma vez só: os dois lados leem daqui. Só tipos (nada roda).
export {}

export type IdiomaUi = 'pt-BR' | 'en' | 'es'

export type PresetPublico = { id: string; nome: string; protocolo: 'openai' | 'anthropic'; baseUrl: string; precisaChave: boolean; site?: string; local?: boolean; anthropic: boolean }

export type ProvedorPublico = {
  id: string
  presetId: string
  nome: string
  protocolo: 'openai' | 'anthropic'
  baseUrl: string
  anthropicBaseUrl?: string
  modelos: string[]
  modeloPadrao?: string
  ativo: boolean
  temChave: boolean
  padrao: boolean
  teste?: { ok: boolean; em: number; detalhe?: string; latenciaMs?: number }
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
      input: { id: string; nome?: string; baseUrl?: string; chave?: string; modeloPadrao?: string; ativo?: boolean; anthropicBaseUrl?: string }
      output: ProvedorPublico
    }
    'provedores.remover': { input: { id: string }; output: null }
    'provedores.padrao': { input: { id: string }; output: null }
    'provedores.modelos': { input: { id: string }; output: { modelos: string[] } }
    'provedores.testar': { input: { id: string; modelo?: string }; output: { ok: boolean; detalhe: string; latenciaMs?: number; modeloUsado?: string } }
    'provedores.claudeCode': { input: ConfigClaudeCode; output: ConfigClaudeCode | null }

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
    'hosts.conectar': { input: { id: string }; output: HostPublico }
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
  }
}
