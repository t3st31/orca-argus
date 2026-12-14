// Isola os testes do worker: a pasta pessoal (~/.ssh incluída) e a pasta de dados do Orca vão
// para uma pasta temporária, e o MCP e a ponte ouvem em portas livres. Importe ANTES do worker.
import { mkdirSync, mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RAIZ_TESTE = mkdtempSync(path.join(os.tmpdir(), 'argus-orca-teste-'))
export const CASA_TESTE = path.join(RAIZ_TESTE, 'casa')
mkdirSync(path.join(CASA_TESTE, '.ssh'), { recursive: true })
mkdirSync(path.join(RAIZ_TESTE, 'orca'), { recursive: true })

process.env.HOME = CASA_TESTE
process.env.USERPROFILE = CASA_TESTE
process.env.ORCA_USER_DATA_PATH = path.join(RAIZ_TESTE, 'orca')
process.env.ARGUS_PORTA_MCP = '0'
process.env.ARGUS_PORTA_PONTE = '0'
// O models.json do Pi também: nunca o de verdade, mesmo com PI_CODING_AGENT_DIR definido no PC.
process.env.PI_CODING_AGENT_DIR = path.join(CASA_TESTE, '.pi', 'agent')
