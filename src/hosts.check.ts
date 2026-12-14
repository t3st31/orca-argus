// `orca plugin check .` desenha o painel Hosts com o worker de verdade num host falso.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  inicial: {},
  comServidor: {
    storage: { 'hosts.manuais': [{ id: 'man-teste', nome: 'Servidor de teste', host: '198.51.100.20', porta: 22, usuario: 'deploy' }] }
  }
})
