// Ambiente do Claude Code quando o Orca o lança: aponta para o provedor escolhido no ARGUS. Quem
// fala a API da Anthropic (Anthropic, DeepSeek, Kimi, GLM, MiniMax, personalizados) recebe o
// endereço direto; os compatíveis com OpenAI passam pela ponte local.
import type { RegistroProvedores } from './provedores'

export type ConfigClaudeCode = { provedorId: string; modelo: string; modeloRapido?: string; remotos?: boolean }

export type PonteInfo = { ouvindo: boolean; token: string; baseUrl: (provedorId: string) => string }

export type EnvClaude = { env: Record<string, string>; via: 'direto' | 'ponte' }

export function envDoClaudeCode(cfg: ConfigClaudeCode | null, provedores: RegistroProvedores, ponte: PonteInfo, remoto: boolean): EnvClaude | null {
  if (!cfg?.provedorId) return null
  const p = provedores.obter(cfg.provedorId)
  if (!p || !p.ativo) return null
  const modelo = cfg.modelo || p.modeloPadrao || p.modelos[0]
  if (!modelo) return null
  const rapido = cfg.modeloRapido || modelo
  const modelos: Record<string, string> = {
    ANTHROPIC_MODEL: modelo,
    ANTHROPIC_DEFAULT_OPUS_MODEL: modelo,
    ANTHROPIC_DEFAULT_SONNET_MODEL: modelo,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: rapido,
    ANTHROPIC_SMALL_FAST_MODEL: rapido,
    CLAUDE_CODE_SUBAGENT_MODEL: modelo,
    API_TIMEOUT_MS: '600000',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  }
  const chave = provedores.chaveEmMemoria(p.id)
  if (p.anthropicBaseUrl) {
    if (remoto && !cfg.remotos) return null
    if (p.presetId === 'anthropic') {
      // API oficial: a chave vai como x-api-key.
      return { via: 'direto', env: { ...modelos, ANTHROPIC_BASE_URL: p.anthropicBaseUrl, ANTHROPIC_API_KEY: chave, ANTHROPIC_AUTH_TOKEN: '' } }
    }
    return { via: 'direto', env: { ...modelos, ANTHROPIC_BASE_URL: p.anthropicBaseUrl, ANTHROPIC_AUTH_TOKEN: chave, ANTHROPIC_API_KEY: '' } }
  }
  // A ponte só existe neste computador: workspaces remotos não a alcançam.
  if (remoto || !ponte.ouvindo || !ponte.token) return null
  return { via: 'ponte', env: { ...modelos, ANTHROPIC_BASE_URL: ponte.baseUrl(p.id), ANTHROPIC_AUTH_TOKEN: ponte.token, ANTHROPIC_API_KEY: '' } }
}
