// As traduções: as três línguas têm as mesmas chaves e os mesmos {parâmetros}, e nada em
// português vaza para o inglês ou o espanhol.
import { assert, test } from 'orca/testing'
import { _dicionarios, normalizarIdioma, t, type Chave } from './i18n'

const parametros = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

test('as três línguas têm as mesmas chaves e parâmetros', () => {
  const pt = _dicionarios['pt-BR']
  for (const idioma of ['en', 'es'] as const) {
    const d = _dicionarios[idioma]
    assert.deepEqual(Object.keys(d).sort(), Object.keys(pt).sort(), `chaves de ${idioma}`)
    for (const chave of Object.keys(pt) as Chave[]) {
      assert.deepEqual(parametros(d[chave]), parametros(pt[chave]), `parâmetros de ${idioma}:${chave}`)
      assert.ok(d[chave].trim(), `texto vazio em ${idioma}:${chave}`)
    }
  }
})

test('nenhum texto em português no inglês ou no espanhol', () => {
  // Palavras que só existem em português (o espanhol tem "no", "de", "está" etc., então a lista é estrita).
  const portugues = /(?<!\p{L})(não|você|missão|missões|senha|configuração|conexão|pasta|arquivo|arquivos|também|então|são|já|agora|fechar)(?!\p{L})/iu
  for (const idioma of ['en', 'es'] as const) {
    for (const [chave, bruto] of Object.entries(_dicionarios[idioma])) {
      // Os nomes dos {parâmetros} são do código (iguais nas três línguas), não texto que a pessoa lê.
      const texto = bruto.replace(/\{\w+\}/g, '')
      assert.ok(!portugues.test(texto), `${idioma}:${chave} parece português: ${bruto}`)
      if (idioma === 'en') assert.ok(!/frente/i.test(texto), `en:${chave} tem "frente": ${bruto}`)
    }
  }
})

test('t troca os parâmetros e cai no inglês com idioma desconhecido', () => {
  assert.equal(t('barra.hosts', { conectados: 2, total: 3 }, 'pt-BR'), 'Hosts 2/3')
  assert.equal(t('missao.evPlano', { n: 4 }, 'en'), 'Plan ready: 4 workstream(s).')
  assert.equal(t('missao.evPlano', { n: 4 }, 'es'), 'Plan listo: 4 frente(s).')
  assert.equal(normalizarIdioma('pt-PT'), 'pt-BR')
  assert.equal(normalizarIdioma('es-419'), 'es')
  assert.equal(normalizarIdioma('fr'), 'en')
  assert.equal(normalizarIdioma(undefined), 'en')
})
