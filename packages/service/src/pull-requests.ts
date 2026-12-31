import { execFile } from 'node:child_process'
import type { ChatPullRequest } from '@acc/core'

type Answer = { title: string; state: string; isDraft: boolean; mergeable: string; reviewDecision: string | null; commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] } }
export type AskGitHub = (query: string) => Promise<string>

const fields = 'title state isDraft mergeable reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }'
/** GitHub needs about one second for this many. With all of them in one question it needs much longer. */
const inOneQuestion = 10
const keepFor = 60_000
const known = new Map<string, { at: number; pr: ChatPullRequest }>()

/** Uses the "gh" program with the login of the user. When one repository is closed for that login, "gh" ends with an error but still gives the other answers. */
const askGitHub: AskGitHub = query => new Promise((resolve, reject) => {
  execFile('gh', ['api', 'graphql', '-f', `query=${query}`], { timeout: 12_000, windowsHide: true }, (error, stdout) => (stdout ? resolve(stdout) : reject(error ?? new Error('No answer'))))
})

/** Adds the title and the state of today. Without an answer from GitHub, the last known state stays. */
export async function addStates(prs: ChatPullRequest[], ask: AskGitHub = askGitHub, now = Date.now()): Promise<ChatPullRequest[]> {
  const missing = prs.filter(({ url }) => { const old = known.get(url); return !old || (old.pr.state !== 'merged' && now - old.at >= keepFor) })
  const groups = Array.from({ length: Math.ceil(missing.length / inOneQuestion) }, (_, index) => missing.slice(index * inOneQuestion, (index + 1) * inOneQuestion))
  await Promise.all(groups.map(group => readStates(group, ask, now)))
  const states = prs.map(pr => { const found = known.get(pr.url)?.pr; return found ? { ...found, isOwn: pr.isOwn } : pr })
  return states.sort((a, b) => Number(b.isOwn) - Number(a.isOwn) || Number(isOpen(b)) - Number(isOpen(a)))
}

const isOpen = ({ state }: ChatPullRequest) => state === 'open' || state === 'draft'

async function readStates(prs: ChatPullRequest[], ask: AskGitHub, now: number) {
  const answers = await ask(questionFor(prs)).then(text => JSON.parse(text).data ?? {}).catch(() => ({})) as Record<string, { pullRequest: Answer | null } | null>
  prs.forEach((pr, index) => {
    const answer = answers[`p${index}`]?.pullRequest
    if (answer) known.set(pr.url, { at: now, pr: { ...pr, title: answer.title, ...stateOf(answer) } })
  })
}

const questionFor = (prs: ChatPullRequest[]) => `query { ${prs.map(({ repo, number }, index) => { const [owner, name] = repo.split('/'); return `p${index}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { ${fields} } }` }).join(' ')} }`

function stateOf({ state, isDraft, mergeable, reviewDecision, commits }: Answer): Pick<ChatPullRequest, 'state' | 'note'> {
  if (state !== 'OPEN') return { state: state === 'MERGED' ? 'merged' : 'closed', note: '' }
  const checks = commits.nodes[0]?.commit.statusCheckRollup?.state
  const notes = [
    checks === 'SUCCESS' ? 'checks passed' : checks === 'FAILURE' || checks === 'ERROR' ? 'checks failed' : checks ? 'checks run' : '',
    mergeable === 'CONFLICTING' ? 'has a conflict' : '',
    reviewDecision === 'APPROVED' ? 'approved' : reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : reviewDecision === 'REVIEW_REQUIRED' && !isDraft ? 'needs a review' : '',
  ]
  return { state: isDraft ? 'draft' : 'open', note: notes.filter(Boolean).join(', ') }
}
