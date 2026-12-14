// Carrega o ssh2 empacotado em vendor/ssh2.cjs (o mesmo ssh2 1.17 que o Orca usa, sem módulos
// nativos: cai no caminho em JavaScript puro). Ver vendor/README.md para refazer o pacote.
import { createRequire } from 'node:module'
import type * as Ssh2 from 'ssh2'

const exigir = createRequire(import.meta.url)
let modulo: typeof Ssh2 | null = null

export function ssh2(): typeof Ssh2 {
  modulo ??= exigir('../../../vendor/ssh2.cjs') as typeof Ssh2
  return modulo
}

export type { Client, ClientChannel, ConnectConfig, SFTPWrapper, FileEntryWithStats, Stats } from 'ssh2'
