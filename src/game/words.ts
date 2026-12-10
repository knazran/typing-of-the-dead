import type { ZombieKind } from './types'

export const WORDS: Record<ZombieKind, string[]> = {
  walker: [
    'segfault', 'rollback', 'deadlock', 'nullptr', 'hotfix', 'yolo', 'regex', 'cronjob',
    'mutex', 'kernel', 'daemon', 'zombie', 'orphan', 'leakage', 'overflow', 'undefined',
    'refactor', 'monolith', 'legacy', 'deprecate', 'flaky', 'timeout', 'retry', 'backlog',
    'standup', 'sprint', 'deploy', 'outage', 'pager', 'oncall', 'incident', 'postmortem',
    'rebase', 'cherry', 'stash', 'detached', 'conflict', 'linter', 'webpack', 'polyfill',
    'callback', 'promise', 'closure', 'hoisting', 'coercion', 'lambda', 'coldstart', 'latency',
    'jitter', 'quorum', 'shard', 'replica', 'vacuum', 'migrate', 'schema', 'cursor',
    'garbage', 'heisenbug', 'kludge', 'spaghetti', 'blocker', 'wontfix', 'tabs', 'spaces',
  ],
  sprinter: [
    'sudo', 'grep', 'fork', 'panic', 'kill', 'exit', 'null', 'void', 'bash', 'curl',
    'chmod', 'halt', 'oops', 'bug', 'nan', 'eof', 'ping', 'wget', 'vim', 'emacs',
    'race', 'lock', 'hang', 'crash', 'yank',
  ],
  brute: [
    'works on my machine', 'force push to main', 'drop table users', 'it is always dns',
    'merge conflict hell', 'rm rf slash', 'friday deploy', 'cache invalidation',
    'off by one error', 'null pointer exception', 'stack overflow', 'out of memory',
    'infinite loop', 'kernel panic', 'blue screen of death', 'missing semicolon',
    'undefined is not a function', 'cannot read property', 'segmentation fault',
    'technical debt', 'quick fix', 'just one more feature', 'legacy code', 'git blame',
    'production is down', 'who wrote this', 'it compiled though', 'temporary workaround',
    'node modules', 'callback hell',
  ],
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)]
}

/** Prefer a word whose first letter is not shared with any live word, so lock-on stays unambiguous. */
export function pickWord(kind: ZombieKind, taken: Set<string>, extra: string[]): string {
  const pool = kind === 'sprinter' ? WORDS.sprinter : [...WORDS[kind], ...extra]
  const takenLetters = new Set([...taken].map((w) => w[0]))
  const clean = pool.filter((w) => !taken.has(w) && !takenLetters.has(w[0]))
  if (clean.length > 0) return pick(clean)
  const unused = pool.filter((w) => !taken.has(w))
  return pick(unused.length > 0 ? unused : pool)
}
