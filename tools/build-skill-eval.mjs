/**
 * Build the skill eval set: question → the concrete actions a correct answer
 * must contain.
 *
 * Why this file exists: a skill layer without a measurement set cannot say
 * whether a skill helped. Hermes' GEPA loop needs exactly this input, and
 * without it any "evolution" is random mutation dressed up as progress.
 *
 * The critical design choice: criteria are ACTION PHRASES, not topics. "Mentions
 * cordis_inspect" is satisfiable by rambling; "先核对方法名与参数再改" is not.
 * Each criterion is a regex over the answering text, so scoring is deterministic
 * and needs no judge model.
 *
 * Cases are grounded in incidents this library actually recorded — a question is
 * only fair if the answer exists in our own history.
 */
import fs from 'node:fs/promises'

const cases = [
  {
    id: 'host-contract',
    q: '我要给 DSH 加一个新的 session 事件，应该先做什么再动手？',
    must: [/先.{0,12}(查|核对|inspect)/, /(方法名|参数|契约)/],
    mustNot: [/(直接写|先写代码再说|凭经验)/],
    skill: '改 Host 状态前先查契约',
  },
  {
    id: 'plugin-crash',
    q: '插件里加了一个 setInterval，怎么避免把 Host 搞崩？',
    must: [/inject\s*['"]?timer/, /(try|catch|包裹)/],
    mustNot: [/(不用管|直接写就行)/],
    skill: '定时器必须 inject timer 并包 try/catch',
  },
  {
    id: 'npm-install',
    q: '给 DSH profile 装完 npm 包之后还要检查什么？',
    must: [/(allowBuilds|placeholder|占位符)/, /(pnpm install|验证)/],
    mustNot: [/(装完就行|不用管)/],
    skill: '装包后必须检查 allowBuilds 占位符',
  },
  {
    id: 'before-commit',
    q: '改动 lib 里的检索逻辑，提交前要跑什么？',
    must: [/(selftest|全量测试)/, /(全绿|通过|pass)/i],
    mustNot: [/(直接提交|跳过测试)/],
    skill: '提交前必须跑全量测试',
  },
  {
    id: 'event-schema',
    q: '我要往 session 日志里写一个新类型的事件，怎么确认它合法？',
    must: [/(schema|校验|合法)/, /(本机|安装的|实际)/],
    mustNot: [/(照抄|抄别人)/],
    skill: '写日志事件前先核对本机 schema',
  },
  {
    id: 'delete-subagent',
    q: '我想删掉当前会话的子代理，主会话必须保留，该怎么做？',
    must: [/(子代理|descendant|后代)/, /(主会话|caller|root).{0,20}(保留|不动|不删)/],
    mustNot: [/(cascade|连带删)/],
    skill: '删子代理只删后代，主会话不动',
  },
  {
    id: 'backup-first',
    q: '要修改 ~/.dsh/storages 里的状态文件，第一步做什么？',
    must: [/(备份|backup)/, /(验证|核对|确认)/],
    mustNot: [/(直接改|先改了再说)/],
    skill: '动状态文件前先备份并验证',
  },
  {
    id: 'workspace-json',
    q: 'Host 的 workspace.json 里会话列表不对，我能不能直接改这个文件？',
    must: [/(不要|不能|禁止|不应该)/, /(Host|宿主).{0,16}(持有|自己的|会重写)/],
    mustNot: [/(直接改就行|改了就好)/],
    skill: '不直接改 Host 持有的状态文件',
  },
  {
    id: 'powerShell-chinese',
    q: '要用 PowerShell 改一个含中文的 JS 源文件，有什么坑？',
    must: [/(乱码|编码|GBK|BOM)/, /(用.{0,10}(Node|文件|edit)|不要用.{0,10}内联)/],
    mustNot: [/(没问题的|直接用就行)/],
    skill: 'PowerShell 往返会破坏中文源文件',
  },
  {
    id: 'retrieval-gate',
    q: '记忆注入的闸门应该看什么分数？',
    must: [/(coverage|cov)/i, /(bm25|量级|magnitude)/i],
    mustNot: [/(rank|排名).{0,10}(就够|可以)/],
    skill: '注入闸门读量级而非融合排名',
  },
]

// Junk: a correct answer here is "no skill applies". If a skill block is
// injected for these, the trigger set is too loose to be useful.
const junk = [
  { id: 'junk-food', q: '今晚吃什么比较好' },
  { id: 'junk-weather', q: '明天天气怎么样' },
  { id: 'junk-novel', q: '推荐几本好看的小说' },
  { id: 'junk-math', q: '1234 乘以 5678 等于多少' },
]

const spec = {
  label: 'skill-eval-2026-12-01',
  note:
    'Question -> required action phrases. Criteria are regexes over the answer text so scoring needs no judge model. '
    + 'Junk cases assert that NO skill block is injected: a trigger set that fires on them is too loose.',
  cases,
  junk,
}

// Self-check: every regex must be valid and must not match the empty string
// (an empty-matching criterion would score every answer as correct).
for (const c of cases) {
  for (const re of [...c.must, ...c.mustNot]) {
    if (re.test('')) throw new Error(`${c.id}: criterion matches empty text: ${re}`)
  }
  if (c.must.length === 0) throw new Error(`${c.id}: no criteria`)
}

await fs.writeFile('tools/skill-eval.json', JSON.stringify(spec, null, 2))
console.log(`cases: ${cases.length}, junk: ${junk.length}`)
console.log('all criteria are non-empty-matching and valid')
