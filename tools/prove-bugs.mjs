#!/usr/bin/env node
// Proves each fixed bug's property test catches that bug. For every bug in tests/bugs/bugs.json:
//   1. its test passes --runs times on the code as it is,
//   2. tests/bugs/<id>.patch puts the bug back (the fix reversed, ported to today's code),
//   3. its test fails --runs times on that code, in a test whose title holds the id,
//   4. the patch comes out again, even on Ctrl-C.
// fast-check draws a new seed every run, so N runs are N independent searches for the bug.
//   node tools/prove-bugs.mjs [id ...] [--runs N] [--coverage]
// --coverage only checks that every `fix` commit is a bug or an exclusion with a reason.
// Prints a Markdown table on stdout and progress on stderr. Exit code 1 when any bug is not
// proven, a patch no longer applies, or a fix commit is missing from bugs.json.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BUGS = join(ROOT, 'tests/bugs')
const args = process.argv.slice(2)
const runsAt = args.indexOf('--runs')
const RUNS = runsAt === -1 ? 3 : Number(args[runsAt + 1])
const only = args.filter((a, i) => !a.startsWith('--') && i !== runsAt + 1)
const log = (line) => process.stderr.write(`${line}\n`)
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' })

const { bugs, excluded } = JSON.parse(readFileSync(join(BUGS, 'bugs.json'), 'utf8'))
const fixOf = (id) => id.split('-')[0]

// Whether the test file, or a module it imports, names the bug. The workspace property tests
// keep their ids in workspace.check.ts, which the thin test files call.
function testMentions(file, id, seen = new Set()) {
  if (seen.has(file) || !existsSync(file)) return false
  seen.add(file)
  const text = readFileSync(file, 'utf8')
  if (text.includes(id)) return true
  for (const match of text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const base = join(dirname(file), match[1])
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
      if (testMentions(candidate, id, seen)) return true
    }
  }
  return false
}

// Every commit whose subject starts with fix is a bug with a property test or an exclusion.
function coverage() {
  const known = new Set([...bugs.map((b) => fixOf(b.id)), ...excluded.map((e) => e.fix)])
  const problems = []
  for (const line of git('log', '--no-merges', '--format=%h %s').trim().split('\n')) {
    const [hash, ...subject] = line.split(' ')
    if (/^fix\b/i.test(subject.join(' ')) && ![...known].some((k) => hash.startsWith(k)))
      problems.push(`${hash} ${subject.join(' ')}: add it to bugs or excluded in bugs.json`)
  }
  for (const fix of known)
    if (spawnSync('git', ['cat-file', '-e', `${fix}^{commit}`], { cwd: ROOT }).status !== 0)
      problems.push(`${fix}: bugs.json names a commit that does not exist`)
  const ids = bugs.map((b) => b.id)
  for (const id of ids.filter((id, i) => ids.indexOf(id) !== i))
    problems.push(`${id}: appears twice in bugs.json`)
  for (const bug of bugs) {
    if (bug.runner !== 'vitest' && bug.runner !== 'playwright')
      problems.push(`${bug.id}: runner must be vitest or playwright, not ${bug.runner}`)
    const test = join(ROOT, bug.test)
    if (!existsSync(test)) problems.push(`${bug.id}: test file ${bug.test} does not exist`)
    else if (!testMentions(test, bug.id))
      problems.push(`${bug.id}: ${bug.test} has no test title holding ${bug.id}`)
    if (!existsSync(join(BUGS, `${bug.id}.patch`)))
      problems.push(`${bug.id}: tests/bugs/${bug.id}.patch does not exist`)
  }
  return problems
}

// One run of a bug's test. Returns { passed, failed, error } where failed lists the failure
// messages of tests whose title holds the id, and error says why the run proved nothing.
function runVitest(bug) {
  const dir = mkdtempSync(join(tmpdir(), 'prove-bugs-'))
  const out = join(dir, 'report.json')
  try {
    spawnSync(
      'npx',
      ['vitest', 'run', bug.test, '-t', bug.id, '--reporter=json', `--outputFile=${out}`],
      { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60_000 }
    )
    if (!existsSync(out)) return { error: 'vitest wrote no report' }
    const report = JSON.parse(readFileSync(out, 'utf8'))
    const loadError = report.testResults.find((f) => f.assertionResults.length === 0 && f.message)
    if (loadError) return { error: `suite did not load: ${loadError.message.split('\n')[0]}` }
    const results = report.testResults
      .flatMap((f) => f.assertionResults)
      .filter((t) => t.fullName.includes(bug.id))
    return {
      passed: results.filter((t) => t.status === 'passed').length,
      failed: results.filter((t) => t.status === 'failed').map((t) => t.failureMessages.join('\n'))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runPlaywright(bug) {
  const dir = mkdtempSync(join(tmpdir(), 'prove-bugs-'))
  const out = join(dir, 'report.json')
  try {
    spawnSync('npx', ['playwright', 'test', bug.test, '-g', bug.id, '--reporter=json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20 * 60_000,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: out }
    })
    if (!existsSync(out)) return { error: 'playwright wrote no report' }
    const report = JSON.parse(readFileSync(out, 'utf8'))
    if (report.errors?.length) return { error: report.errors[0].message.split('\n')[0] }
    const specs = []
    const walk = (suite, path) => {
      for (const spec of suite.specs ?? []) specs.push({ ...spec, path: [...path, spec.title] })
      for (const child of suite.suites ?? []) walk(child, [...path, child.title])
    }
    for (const suite of report.suites) walk(suite, [])
    const results = specs
      .filter((s) => s.path.join(' ').includes(bug.id))
      .flatMap((s) => s.tests.flatMap((t) => t.results))
    return {
      passed: results.filter((r) => r.status === 'passed').length,
      failed: results
        .filter((r) => r.status === 'failed' || r.status === 'timedOut')
        .map((r) => r.errors?.map((e) => e.message).join('\n') ?? r.status)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const build = () => execFileSync('npx', ['electron-vite', 'build'], { cwd: ROOT, stdio: 'ignore' })
const run = (bug) => (bug.runner === 'playwright' ? runPlaywright(bug) : runVitest(bug))

// fast-check's counterexample, cut to fit, and the seed that replays it, or the first line of
// the failure.
function evidence(message) {
  const plain = stripVTControlCharacters(message)
  const cut = (text) => (text.length > 160 ? `${text.slice(0, 157)}...` : text)
  const counter = /Counterexample: (.*)/.exec(plain)?.[1]
  if (!counter) return cut(plain.split('\n')[0])
  const seed = /seed: (-?\d+)/.exec(plain)?.[1]
  return `${cut(counter)}${seed ? ` (seed ${seed})` : ''}`
}

let patched
const unpatch = () => {
  if (!patched) return
  git('apply', '-R', patched)
  patched = undefined
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    unpatch()
    process.exit(130)
  })

function prove(bug) {
  const patch = join(BUGS, `${bug.id}.patch`)
  if (!existsSync(patch)) return { verdict: 'NOT VERIFIED', note: `no tests/bugs/${bug.id}.patch` }
  if (spawnSync('git', ['apply', '--check', patch], { cwd: ROOT }).status !== 0)
    return { verdict: 'NOT VERIFIED', note: 'the patch no longer applies; port it to the code' }
  let clean = 0
  for (let i = 0; i < RUNS; i++) {
    const r = run(bug)
    if (r.error) return { verdict: 'NOT VERIFIED', note: `fixed code: ${r.error}` }
    if (r.passed > 0 && r.failed.length === 0) clean++
    else if (r.passed === 0 && r.failed.length === 0)
      return { verdict: 'NOT VERIFIED', note: `no test title in ${bug.test} holds ${bug.id}` }
  }
  let caught = 0
  let example = ''
  git('apply', patch)
  patched = patch
  try {
    if (bug.runner === 'playwright') build()
    for (let i = 0; i < RUNS; i++) {
      const r = run(bug)
      if (r.error) return { clean, verdict: 'NOT VERIFIED', note: `with the bug: ${r.error}` }
      if (r.failed.length > 0) {
        caught++
        example ||= evidence(r.failed[0])
      }
    }
  } finally {
    unpatch()
    if (bug.runner === 'playwright') build()
  }
  const verdict =
    clean === RUNS && caught === RUNS
      ? 'VERIFIED'
      : clean === RUNS && caught > 0
        ? 'WEAK'
        : 'NOT VERIFIED'
  return { clean, caught, verdict, note: example }
}

const problems = coverage()
for (const problem of problems) log(problem)
if (args.includes('--coverage')) process.exit(problems.length ? 1 : 0)

const chosen = bugs.filter((b) => only.length === 0 || only.some((id) => b.id.startsWith(id)))
if (chosen.some((b) => b.runner === 'playwright')) build()
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const rows = []
for (const bug of chosen) {
  log(`${bug.id} (${bug.runner}) ...`)
  const result = prove(bug)
  log(`${bug.id}: ${result.verdict} ${result.note ?? ''}`)
  rows.push({ bug, ...result })
}

const head = git('rev-parse', '--short', 'HEAD').trim()
console.log(`Proof at ${head}, ${RUNS} runs each, ${new Date().toISOString().slice(0, 10)}.\n`)
console.log(
  '| Bug | What users saw | Fixed code passes | Bug put back, test fails | Verdict | Evidence |'
)
console.log('| --- | --- | --- | --- | --- | --- |')
for (const { bug, clean, caught, verdict, note } of rows)
  console.log(
    `| ${bug.id} | ${cell(bug.bug)} | ${clean ?? '-'}/${RUNS} | ${caught ?? '-'}/${RUNS} | ${verdict} | ${cell(note ?? '')} |`
  )
const proven = rows.filter((r) => r.verdict === 'VERIFIED').length
console.log(`\n${proven} of ${rows.length} verified. ${excluded.length} fix commits excluded.`)
process.exit(problems.length || proven < rows.length ? 1 : 0)
