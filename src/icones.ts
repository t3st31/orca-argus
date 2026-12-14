// Ícones dos provedores, usados pelo worker e pelo painel (sem nada do Node: o painel importa).
// Um provedor conhecido mostra o logotipo da marca (assets/provedores/marcas); um personalizado
// ganha a inicial colorida (assets/provedores/gerados/<letra>-<cor>.webp), escolhida para que
// cada provedor tenha um ícone diferente dos outros. scripts/build-icons.mjs gera os arquivos.

/** Variações de cor por letra (scripts/build-icons.mjs, CORES). */
export const CORES_GERADAS = 8

/** As marcas que têm arquivo em assets/provedores/marcas. */
export const MARCAS: readonly string[] = [
  'ai21', 'alibaba', 'anthropic', 'antigravity', 'arli', 'aws', 'azure', 'baichuan', 'baidu', 'bailian', 'bedrock', 'cerebras', 'chatglm',
  'chutes', 'cline', 'cloudflare', 'codeall', 'cohere', 'copilot', 'cursor', 'deepinfra', 'deepseek', 'devin', 'doubao', 'fireworks', 'flatt',
  'gemini', 'github', 'google', 'groq', 'huggingface', 'hunyuan', 'hyperbolic', 'internlm', 'kilo', 'kimi', 'kiro', 'lmstudio', 'longcat',
  'meta', 'minimax', 'mistral', 'modelscope', 'moonshot', 'nano', 'novita', 'nvidia', 'ollama', 'openai', 'opencode', 'openrouter',
  'perplexity', 'poe', 'profundo', 'qoder', 'qwen', 'requesty', 'sambanova', 'siliconcloud', 'spark', 'stepfun', 'together', 'trae',
  'upstage', 'vercel', 'verdent', 'vertexai', 'vllm', 'volcengine', 'wenxin', 'xai', 'xiaomimimo', 'yi', 'zai', 'zhipu'
]

/** Os presets do plugin que têm logotipo próprio. */
const MARCA_DO_PRESET: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  gemini: 'gemini',
  groq: 'groq',
  xai: 'xai',
  mistral: 'mistral',
  moonshot: 'moonshot',
  zai: 'zai',
  minimax: 'minimax',
  qwen: 'qwen',
  together: 'together',
  fireworks: 'fireworks',
  cerebras: 'cerebras',
  nvidia: 'nvidia',
  perplexity: 'perplexity',
  cline: 'cline',
  'kilo-code': 'kilo',
  requesty: 'requesty',
  'opencode-go': 'opencode',
  'opencode-zen': 'opencode',
  'nano-gpt': 'nano',
  'profundo-ai': 'profundo',
  'flatt-ai': 'flatt',
  'arli-ai': 'arli',
  'codeall-ai': 'codeall',
  vllm: 'vllm',
  ollama: 'ollama',
  lmstudio: 'lmstudio'
}

/**
 * A marca pelo nome e pelo endereço (a mesma ordem de testes do ARGUS Desktop, provider-brands.ts);
 * `null` quando nenhuma combina.
 */
export function marcaPeloTexto(...partes: readonly (string | undefined)[]): string | null {
  const t = partes.filter(Boolean).join(' ').toLowerCase()
  const testes: [RegExp, string][] = [
    [/antigravity/, 'antigravity'],
    [/groq/, 'groq'],
    [/ollama/, 'ollama'],
    [/(?:^|[^a-z])(?:xai|x\.ai|grok)(?:[^a-z]|$)/, 'xai'],
    [/together/, 'together'],
    [/fireworks/, 'fireworks'],
    [/cerebras/, 'cerebras'],
    [/nvidia/, 'nvidia'],
    [/perplexity/, 'perplexity'],
    [/lm-?studio/, 'lmstudio'],
    [/vllm/, 'vllm'],
    [/requesty/, 'requesty'],
    [/opencode/, 'opencode'],
    [/profundo/, 'profundo'],
    [/flatt/, 'flatt'],
    [/(?:^|[^a-z])arli(?:ai)?(?:[^a-z]|$)/, 'arli'],
    [/codeall|tn1\.top/, 'codeall'],
    [/nano-?gpt/, 'nano'],
    [/copilot/, 'copilot'],
    [/(?:^|[^a-z])devin(?:[^a-z]|$)/, 'devin'],
    [/(?:^|[^a-z])kiro(?:[^a-z]|$)/, 'kiro'],
    [/(?:^|[^a-z])qoder(?:[^a-z]|$)/, 'qoder'],
    [/(?:^|[^a-z])verdent(?:[^a-z]|$)/, 'verdent'],
    [/(?:^|[^a-z])trae(?:[^a-z]|$)/, 'trae'],
    [/(?:^|[^a-z])cline(?:[^a-z]|$)|api\.cline\.bot/, 'cline'],
    [/kilo-?code|(?:^|[^a-z])kilo(?:[^a-z]|$)|api\.kilo\.ai/, 'kilo'],
    [/kimi/, 'kimi'],
    [/moonshot/, 'moonshot'],
    [/qwen|dashscope|tongyi/, 'qwen'],
    [/bailian/, 'bailian'],
    [/alibaba|aliyun/, 'alibaba'],
    [/(?:^|[^a-z])z\.ai(?:[^a-z]|$)|(?:^|[^a-z])zai(?:[^a-z]|$)/, 'zai'],
    [/zhipu|bigmodel/, 'zhipu'],
    [/chatglm|(?:^|[^a-z])glm(?:[^a-z]|$)/, 'chatglm'],
    [/minimax/, 'minimax'],
    [/silicon/, 'siliconcloud'],
    [/hugging ?face|hf\.co/, 'huggingface'],
    [/cohere/, 'cohere'],
    [/bedrock/, 'bedrock'],
    [/(?:^|[^a-z])aws(?:[^a-z]|$)|amazon/, 'aws'],
    [/vertex/, 'vertexai'],
    [/azure/, 'azure'],
    [/doubao|volces|ark\.cn/, 'doubao'],
    [/volcengine/, 'volcengine'],
    [/hunyuan|tencent/, 'hunyuan'],
    [/ernie|wenxin|qianfan/, 'wenxin'],
    [/baidu/, 'baidu'],
    [/stepfun/, 'stepfun'],
    [/lingyi|01\.ai|01-ai|(?:^|[^a-z])yi-/, 'yi'],
    [/sambanova/, 'sambanova'],
    [/hyperbolic/, 'hyperbolic'],
    [/novita/, 'novita'],
    [/deepinfra/, 'deepinfra'],
    [/ai21|jamba/, 'ai21'],
    [/chutes/, 'chutes'],
    [/(?:^|[^a-z])poe(?:[^a-z]|$)/, 'poe'],
    [/github models|models\.github|models\.inference\.ai/, 'github'],
    [/baichuan/, 'baichuan'],
    [/internlm|intern-s/, 'internlm'],
    [/upstage|(?:^|[^a-z])solar(?:[^a-z]|$)/, 'upstage'],
    [/vercel/, 'vercel'],
    [/cloudflare|workers ai/, 'cloudflare'],
    [/xunfei|iflytek|(?:^|[^a-z])spark(?:[^a-z]|$)/, 'spark'],
    [/xiaomi|(?:^|[^a-z])mimo(?:[^a-z]|$)/, 'xiaomimimo'],
    [/longcat|meituan/, 'longcat'],
    [/modelscope/, 'modelscope'],
    [/(?:^|[^a-z])meta(?:[^a-z]|$)|llama/, 'meta'],
    [/cursor/, 'cursor'],
    [/anthropic|claude/, 'anthropic'],
    [/openrouter/, 'openrouter'],
    [/deepseek/, 'deepseek'],
    [/gemini|generativelanguage|(?:^|[^a-z])google(?:[^a-z]|$)/, 'gemini'],
    [/mistral/, 'mistral'],
    [/openai|chatgpt|codex/, 'openai']
  ]
  for (const [re, chave] of testes) if (re.test(t)) return chave
  return null
}

function hostDe(url: string): string {
  const m = /^[a-z]+:\/\/([^/:?#]+)/i.exec(url.trim())
  return m ? m[1].toLowerCase() : ''
}

/** A marca de um provedor: a do preset; num personalizado, a do nome ou do endereço. */
export function marcaDoProvedor(p: { presetId: string; nome: string; baseUrl: string }): string | null {
  const doPreset = MARCA_DO_PRESET[p.presetId]
  if (doPreset) return doPreset
  // "custom-openai" diria "openai": no personalizado só valem o nome e o servidor.
  return marcaPeloTexto(p.nome, hostDe(p.baseUrl))
}

/** A letra do ícone gerado: o primeiro caractere de a–z ou 0–9 do nome (sem acento). */
export function letraDe(...textos: string[]): string {
  for (const texto of textos) {
    const m = /[a-z0-9]/.exec(texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase())
    if (m) return m[0]
  }
  return 'a'
}

/** `marca:<chave>` ou `gerado:<letra>:<cor>`. */
export type Icone = string

type Lido = { tipo: 'marca'; chave: string } | { tipo: 'gerado'; letra: string; cor: number }

export function lerIcone(icone: string | undefined): Lido | null {
  if (!icone) return null
  let m = /^marca:([a-z0-9]+)$/.exec(icone)
  if (m && MARCAS.includes(m[1])) return { tipo: 'marca', chave: m[1] }
  m = /^gerado:([a-z0-9]):(\d)$/.exec(icone)
  if (m && Number(m[2]) < CORES_GERADAS) return { tipo: 'gerado', letra: m[1], cor: Number(m[2]) }
  return null
}

/** O arquivo do ícone, dentro do plugin (o `Image` do Orca só aceita arquivos do plugin). */
export function caminhoDoIcone(icone: string | undefined): string {
  const l = lerIcone(icone)
  if (!l) return 'assets/provedores/gerados/a-0.webp'
  return l.tipo === 'marca' ? `assets/provedores/marcas/${l.chave}.webp` : `assets/provedores/gerados/${l.letra}-${l.cor}.webp`
}

/** O contrário de caminhoDoIcone (o painel recebe caminhos e prevê o ícone do provedor novo). */
export function iconeDoCaminho(caminho: string): Icone | null {
  let m = /^assets\/provedores\/marcas\/([a-z0-9]+)\.webp$/.exec(caminho)
  if (m && MARCAS.includes(m[1])) return `marca:${m[1]}`
  m = /^assets\/provedores\/gerados\/([a-z0-9])-(\d)\.webp$/.exec(caminho)
  if (m && Number(m[2]) < CORES_GERADAS) return `gerado:${m[1]}:${m[2]}`
  return null
}

/**
 * Escolhe o ícone de um provedor: o logotipo da marca quando há; senão a inicial, numa cor que
 * nenhum outro provedor use (ou, se todas já estão em uso, que nenhum outro da mesma letra use).
 */
export function iconeAutomatico(p: { id: string; presetId: string; nome: string; baseUrl: string }, usados: readonly string[]): Icone {
  // (o id só desempata a letra quando o nome não tem nenhuma)
  const marca = marcaDoProvedor(p)
  if (marca && MARCAS.includes(marca)) return `marca:${marca}`
  return iconeGerado(p, usados)
}

function iconeGerado(p: { id: string; nome: string }, usados: readonly string[], ignorar?: Icone): Icone {
  const letra = letraDe(p.nome, p.id)
  const gerados = usados.map(lerIcone).filter((x): x is Extract<Lido, { tipo: 'gerado' }> => x?.tipo === 'gerado')
  const cores = new Set(gerados.map((x) => x.cor))
  const mesmaLetra = new Set(gerados.filter((x) => x.letra === letra).map((x) => x.cor))
  // Sempre na mesma ordem: o painel mostra antes o ícone que o provedor novo vai ganhar.
  const ordem = Array.from({ length: CORES_GERADAS }, (_, i) => i)
  const livre = (c: number): boolean => `gerado:${letra}:${c}` !== ignorar
  const cor = ordem.find((c) => !cores.has(c) && livre(c)) ?? ordem.find((c) => !mesmaLetra.has(c) && livre(c)) ?? 0
  return `gerado:${letra}:${cor}`
}

/**
 * O próximo ícone do botão "Trocar ícone": o logotipo (quando a marca existe) e as cores da inicial,
 * em ciclo, pulando as combinações que outro provedor já usa.
 */
export function proximoIcone(p: { id: string; presetId: string; nome: string; baseUrl: string }, atual: string | undefined, usados: readonly string[]): Icone {
  const letra = letraDe(p.nome, p.id)
  const marca = marcaDoProvedor(p)
  const ciclo: Icone[] = [...(marca && MARCAS.includes(marca) ? [`marca:${marca}`] : []), ...Array.from({ length: CORES_GERADAS }, (_, c) => `gerado:${letra}:${c}`)]
  const pos = atual ? ciclo.indexOf(atual) : -1
  for (let passo = 1; passo <= ciclo.length; passo++) {
    const candidato = ciclo[(Math.max(pos, -1) + passo + ciclo.length) % ciclo.length]
    if (candidato !== atual && !usados.includes(candidato)) return candidato
  }
  return ciclo[(pos + 1 + ciclo.length) % ciclo.length]
}
