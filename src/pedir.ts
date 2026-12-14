// Os painéis pedem ao worker por aqui. O Orca valida a entrada de cada pedido como JSON estrito:
// um campo `undefined` (um opcional não preenchido) faz o pedido inteiro voltar "Invalid input".
// Passar por JSON tira esses campos e mantém o resto igual.
import { plugin } from 'orca'

export const pedir = ((nome: string, entrada?: unknown, opcoes?: { timeoutMs?: number }) =>
  plugin.request(nome as never, (entrada === undefined ? undefined : JSON.parse(JSON.stringify(entrada))) as never, opcoes)) as typeof plugin.request
