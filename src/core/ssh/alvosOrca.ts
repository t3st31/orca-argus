// Lê, só para leitura, os hosts SSH que você cadastrou no Orca (documento `sshTargets` do
// profile-state.db do perfil ativo). Nada é gravado no banco do Orca. Quando o Node do worker não
// tem node:sqlite, o painel cai nos hosts do ~/.ssh/config e nos que você adicionar à mão.
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { t } from '../../i18n'

export type AlvoOrca = {
  id: string
  label: string
  host: string
  port: number
  username: string
  configHost?: string
  identityFile?: string
  lastRequiredPassphrase?: boolean
  /** "Reconectar ao iniciar" do Orca (ligado quando o campo falta). */
  reconnectOnLaunch: boolean
}

export function pastaDadosOrca(): string {
  const env = process.env.ORCA_USER_DATA_PATH
  if (env && existsSync(env)) return env
  const home = os.homedir()
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming')
    return [path.join(roaming, 'orca'), path.join(roaming, 'Orca')].find((p) => existsSync(p)) ?? path.join(roaming, 'orca')
  }
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'orca')
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'orca')
}

export function bancoDoPerfil(pasta = pastaDadosOrca()): string | null {
  let perfil = 'local-default'
  try {
    const indice = JSON.parse(readFileSync(path.join(pasta, 'orca-profile-index.json'), 'utf8')) as { activeProfileId?: string }
    if (indice.activeProfileId && /^[\w.-]+$/.test(indice.activeProfileId)) perfil = indice.activeProfileId
  } catch {
    // sem índice: perfil padrão
  }
  const arquivo = path.join(pasta, 'profiles', perfil, 'profile-state.db')
  return existsSync(arquivo) ? arquivo : null
}

type Linha = { payload?: unknown }

function normalizar(lista: unknown): AlvoOrca[] {
  if (!Array.isArray(lista)) return []
  const alvos: AlvoOrca[] = []
  for (const item of lista) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    // Alvos internos (criados para runtimes sob demanda) ficam fora da gestão normal.
    if (a.owner) continue
    if (typeof a.id !== 'string' || typeof a.host !== 'string') continue
    alvos.push({
      id: a.id,
      label: typeof a.label === 'string' && a.label ? a.label : a.host,
      host: a.host,
      port: typeof a.port === 'number' ? a.port : 22,
      username: typeof a.username === 'string' ? a.username : '',
      configHost: typeof a.configHost === 'string' && a.configHost ? a.configHost : undefined,
      identityFile: typeof a.identityFile === 'string' && a.identityFile ? a.identityFile : undefined,
      lastRequiredPassphrase: a.lastRequiredPassphrase === true,
      reconnectOnLaunch: a.reconnectOnLaunch !== false
    })
  }
  return alvos
}

export type LeituraAlvos = { alvos: AlvoOrca[]; fonte: 'orca' | 'indisponivel'; motivo?: string }

export async function lerAlvosOrca(): Promise<LeituraAlvos> {
  const arquivo = bancoDoPerfil()
  if (!arquivo) return { alvos: [], fonte: 'indisponivel', motivo: t('alvos.semBanco') }
  let sqlite: typeof import('node:sqlite')
  try {
    sqlite = await import('node:sqlite')
  } catch {
    return { alvos: [], fonte: 'indisponivel', motivo: t('alvos.semSqlite') }
  }
  let db: InstanceType<typeof sqlite.DatabaseSync> | null = null
  try {
    db = new sqlite.DatabaseSync(arquivo, { readOnly: true })
    const linha = db.prepare("select payload from profile_state_documents where domain = 'sshTargets'").get() as Linha | undefined
    let texto = typeof linha?.payload === 'string' ? linha.payload : ''
    if (!texto) {
      const partes = db
        .prepare("select payload from profile_state_document_parts where domain = 'sshTargets' order by ordinal")
        .all() as Linha[]
      texto = partes.map((p) => (typeof p.payload === 'string' ? p.payload : '')).join('')
    }
    return { alvos: texto ? normalizar(JSON.parse(texto)) : [], fonte: 'orca' }
  } catch (erro) {
    return { alvos: [], fonte: 'indisponivel', motivo: erro instanceof Error ? erro.message : String(erro) }
  } finally {
    try {
      db?.close()
    } catch {
      // já fechado
    }
  }
}
