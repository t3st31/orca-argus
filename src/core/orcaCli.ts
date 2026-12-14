// Executa o CLI `orca` a partir do worker. O worker recebe um ambiente mínimo, então o CLI é
// procurado nos lugares onde o instalador do Orca o põe, e APPDATA/LOCALAPPDATA são refeitos para
// ele achar o app em execução. Sempre chamamos o executável nativo (orca.exe), nunca orca.cmd,
// para não passar argumentos pelo cmd.exe.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { t } from '../i18n'

function candidatos(): string[] {
  const home = os.homedir()
  const lista: string[] = []
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    for (const pasta of ['Orca', 'orca']) {
      lista.push(path.join(local, 'Programs', pasta, 'resources', 'bin', 'orca.exe'))
    }
  } else if (process.platform === 'darwin') {
    lista.push('/Applications/Orca.app/Contents/Resources/bin/orca')
    lista.push(path.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'))
  } else {
    lista.push(path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'orca', 'cli', 'bin', 'orca'))
    lista.push(path.join(home, '.orca', 'cli', 'bin', 'orca'), '/usr/local/bin/orca', '/usr/bin/orca', '/usr/bin/orca-ide')
  }
  const nomes = process.platform === 'win32' ? ['orca.exe'] : ['orca', 'orca-ide']
  for (const dir of String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    if (dir) for (const nome of nomes) lista.push(path.join(dir, nome))
  }
  return lista
}

export function ambienteDoCli(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (process.platform === 'win32') {
    const home = env.USERPROFILE ?? os.homedir()
    env.USERPROFILE ??= home
    env.APPDATA ??= path.join(home, 'AppData', 'Roaming')
    env.LOCALAPPDATA ??= path.join(home, 'AppData', 'Local')
    env.SystemRoot ??= env.SYSTEMROOT ?? 'C:\\Windows'
  }
  return env
}

let cache: { caminho: string | null; em: number; preferido: string } | null = null

export function acharCliOrca(preferido = ''): string | null {
  if (cache && cache.preferido === preferido && Date.now() - cache.em < 60_000) return cache.caminho
  const escolhido =
    (preferido && existsSync(preferido) ? preferido : null) ??
    candidatos().find((p) => {
      try {
        return existsSync(p)
      } catch {
        return false
      }
    }) ??
    null
  cache = { caminho: escolhido, em: Date.now(), preferido }
  return escolhido
}

export type ResultadoCli = { ok: true; result: unknown } | { ok: false; error: { code?: string; message: string } }

/** Roda `orca <args> --json` e devolve `result` (ou lança com a mensagem do CLI). */
export function rodarOrca(args: string[], opcoes: { timeoutMs?: number; preferido?: string; signal?: AbortSignal } = {}): Promise<unknown> {
  const cli = acharCliOrca(opcoes.preferido ?? '')
  if (!cli) return Promise.reject(new Error(t('cli.naoEncontrado')))
  return new Promise((resolve, reject) => {
    const filho = execFile(
      cli,
      [...args, '--json'],
      { timeout: opcoes.timeoutMs ?? 15_000, maxBuffer: 16 << 20, windowsHide: true, env: ambienteDoCli(), signal: opcoes.signal },
      (erro, stdout, stderr) => {
        let json: ResultadoCli | null = null
        try {
          json = JSON.parse(String(stdout)) as ResultadoCli
        } catch {
          // sem JSON: cai no erro abaixo
        }
        if (json && json.ok) return resolve(json.result)
        if (json && !json.ok) return reject(Object.assign(new Error(json.error?.message ?? t('cli.falhou')), { code: json.error?.code }))
        const detalhe = String(stderr || '').trim().split(/\r?\n/).slice(-3).join(' ')
        reject(new Error(erro ? `${erro.message}${detalhe ? ` — ${detalhe}` : ''}` : t('cli.semJson')))
      }
    )
    filho.stdin?.end()
  })
}

export type HostOrca = {
  kind: 'local' | 'ssh' | 'environment'
  name: string
  id: string
  selector?: string
  connected?: boolean
  platform?: string
  machineName?: string
}

/** Um servidor Orca salvo; `sshTargetId` quando o Orca o pôs num host SSH (o orcad). */
export type AmbienteOrca = { id: string; nome: string; sshTargetId?: string }

export async function listarAmbientesOrca(preferido = ''): Promise<AmbienteOrca[]> {
  const r = (await rodarOrca(['environment', 'list'], { preferido, timeoutMs: 15_000 })) as { environments?: unknown[] }
  const lista: AmbienteOrca[] = []
  for (const item of Array.isArray(r?.environments) ? r.environments : []) {
    if (!item || typeof item !== 'object') continue
    const e = item as { id?: unknown; name?: unknown; orcadDeployment?: { sshTargetId?: unknown } }
    if (typeof e.id !== 'string' || !e.id) continue
    const alvo = e.orcadDeployment?.sshTargetId
    lista.push({ id: e.id, nome: typeof e.name === 'string' ? e.name : e.id, ...(typeof alvo === 'string' && alvo ? { sshTargetId: alvo } : {}) })
  }
  return lista
}

export async function listarHostsOrca(preferido = ''): Promise<HostOrca[]> {
  const r = (await rodarOrca(['host', 'list'], { preferido, timeoutMs: 10_000 })) as { hosts?: HostOrca[] }
  return Array.isArray(r?.hosts) ? r.hosts : []
}
