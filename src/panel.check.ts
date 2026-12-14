// `orca plugin check .` desenha o painel ARGUS com o worker de verdade num host falso, uma vez por
// cenário: sem nada configurado e com um provedor (sem chave: a chave mora no cofre) e workspaces.
import { defineCheck } from 'orca/testing'

const WORKSPACES = {
  workspaces: [
    { id: 'w-local', kind: 'worktree', name: 'main', project: 'loja', projectId: 'p1', path: 'C:/projetos/loja', branch: 'main', hostId: 'local' },
    { id: 'w-ssh', kind: 'worktree', name: 'api', project: 'api', projectId: 'p2', path: '/srv/api', branch: 'main', hostId: 'ssh:vps' }
  ],
  truncated: false
}

export default defineCheck({
  vazio: {
    results: { 'workspace.list': { workspaces: [], truncated: false }, 'workspace.readContext': null }
  },
  comProvedor: {
    results: { 'workspace.list': WORKSPACES, 'workspace.readContext': null },
    storage: {
      'provedores.padrao': 'deepseek-1',
      provedores: [
        {
          id: 'deepseek-1',
          presetId: 'deepseek',
          nome: 'DeepSeek',
          protocolo: 'openai',
          baseUrl: 'https://api.deepseek.com/v1',
          anthropicBaseUrl: 'https://api.deepseek.com/anthropic',
          modelos: ['deepseek-chat', 'deepseek-reasoner'],
          modeloPadrao: 'deepseek-chat',
          ativo: true
        }
      ]
    }
  }
})
