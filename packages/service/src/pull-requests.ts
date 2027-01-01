import { execFile } from 'node:child_process'
import type { ChatPullRequest } from '@acc/core'

type Answer = { title: string; state: string; isDraft: boolean; viewerDidAuthor: boolean; mergeable: string; reviewDecision: string | null; commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] } }
export type AskGitHub = (query: string) => Promise<string>

const fields = 'title state isDraft viewerDidAuthor mergeable reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }'
/** GitHub needs about one second for this many. With all of them in one question it needs much longer. */
const inOneQuestion = 10
const keepFor = 60_000
/** `seen`: what Claude Desktop said until GitHub answered. Another state of Desktop is newer than the answer. */
type Known = { at: number; seen: Set<ChatPullRequest['state']>; pr: ChatPullRequest }
const known = new Map<string, Known>()

/** Uses the "gh" program with the login of the user. When one repository is closed for that login, "gh" ends with an error but still gives the other answers. */
const askGitHub: AskGitHub = query => new Promise((resolve, reject) => {
  execFile('gh', ['api', 'graphql', '-f', `query=${query}`], { timeout: 12_000, windowsHide: true }, (error, stdout) => (stdout ? resolve(stdout) : reject(error ?? new Error('No answer'))))
})

/** Adds the title and the state of today. Without an answer from GitHub, the last known state stays. `isForced`: the user wants to know it now. */
export async function addStates(prs: ChatPullRequest[], ask: AskGitHub = askGitHub, now = Date.now(), isForced = false): Promise<ChatPullRequest[]> {
  const isMissing = ({ url, state }: ChatPullRequest) => { const old = known.get(url); return !old || !old.seen.has(state) || (old.pr.state !== 'merged' && (isForced || now - old.at >= keepFor)) }
  const missing = [...new Map(prs.filter(isMissing).map(pr => [pr.url, pr])).values()]
  const groups = Array.from({ length: Math.ceil(missing.length / inOneQuestion) }, (_, index) => missing.slice(index * inOneQuestion, (index + 1) * inOneQuestion))
  await Promise.all(groups.map(group => readStates(group, prs, ask, now)))
  const states = prs.map(withKnownState)
  return states.sort((a, b) => Number(b.isOwn) - Number(a.isOwn) || Number(isOpen(b)) - Number(isOpen(a)))
}

/** The last answer of GitHub, without a new question. */
export function withKnownState(pr: ChatPullRequest): ChatPullRequest {
  const found = known.get(pr.url)
  return found?.seen.has(pr.state) ? { ...found.pr, isOwn: pr.isOwn, from: pr.from } : pr
}

export const isAnswered = (url: string, now = Date.now()) => now - (known.get(url)?.at ?? 0) < keepFor

export const isOpen = ({ state }: ChatPullRequest) => state === 'open' || state === 'draft'

async function readStates(prs: ChatPullRequest[], all: ChatPullRequest[], ask: AskGitHub, now: number) {
  const answers = await ask(questionFor(prs)).then(text => JSON.parse(text).data ?? {}).catch(() => ({})) as Record<string, { pullRequest: Answer | null } | null>
  prs.forEach((pr, index) => {
    const answer = answers[`p${index}`]?.pullRequest
    if (!answer) return
    const seen = new Set([...(known.get(pr.url)?.seen ?? []), ...all.filter(({ url }) => url === pr.url).map(({ state }) => state)])
    known.set(pr.url, { at: now, seen, pr: { ...pr, title: answer.title, isMine: answer.viewerDidAuthor, ...stateOf(answer) } })
  })
}

const questionFor = (prs: ChatPullRequest[]) => `query { ${prs.map(({ repo, number }, index) => { const [owner, name] = repo.split('/'); return `p${index}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { ${fields} } }` }).join(' ')} }`

function stateOf({ state, isDraft, mergeable, reviewDecision, commits }: Answer): Pick<ChatPullRequest, 'state' | 'note' | 'step'> {
  if (state !== 'OPEN') return { state: state === 'MERGED' ? 'merged' : 'closed', note: '' }
  const checks = commits.nodes[0]?.commit.statusCheckRollup?.state
  const notes = [
    checks === 'SUCCESS' ? 'checks passed' : checks === 'FAILURE' || checks === 'ERROR' ? 'checks failed' : checks ? 'checks run' : '',
    mergeable === 'CONFLICTING' ? 'has a conflict' : '',
    reviewDecision === 'APPROVED' ? 'approved' : reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : reviewDecision === 'REVIEW_REQUIRED' && !isDraft ? 'needs a review' : '',
  ]
  const needsFix = ['FAILURE', 'ERROR'].includes(checks ?? '') || mergeable === 'CONFLICTING' || reviewDecision === 'CHANGES_REQUESTED'
  const isWaiting = ['PENDING', 'EXPECTED'].includes(checks ?? '') || reviewDecision === 'REVIEW_REQUIRED' || mergeable === 'UNKNOWN'
  return { state: isDraft ? 'draft' : 'open', note: notes.filter(Boolean).join(', '), step: needsFix ? 'fix' : isDraft ? 'draft' : isWaiting ? 'wait' : 'merge' }
}
