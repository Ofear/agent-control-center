import { chatsBelow, childrenOf, inGroups, type ChatFacts, type ChatPullRequest, type FamilyFacts, nameOf, type OpenPullRequest, type PullRequestList } from '@acc/core'
import type { Engine } from './engine'
import { addStates, isAnswered, isOpen, withKnownState, type AskGitHub } from './pull-requests'

const filesAtOnce = 4

/** The numbers and pull requests of a chat together with all chats below it. */
export async function familyFacts(engine: Engine, id: string, withStates: boolean): Promise<FamilyFacts> {
  const head = engine.sessions.get(id)!
  const chats = [head, ...chatsBelow(id, childrenOf(engine.sessions.values())).map(({ item }) => item)]
  const found = new Map<string, ChatFacts>()
  // A chat whose file is gone has no numbers. The others still count.
  await inGroups(chats, filesAtOnce, async chat => { const facts = await engine.adapter.facts(chat.nativeId).catch(() => null); if (facts) found.set(chat.id, facts) })
  const all = [...found.values()]
  const sum = (pick: (facts: ChatFacts) => number) => all.reduce((total, facts) => total + pick(facts), 0)
  const prs = joinPullRequests(chats.flatMap(chat => (found.get(chat.id)?.prs ?? []).map(pr => (chat === head ? pr : { ...pr, from: nameOf(chat) }))))
  return { chats: chats.length, cost: sum(facts => facts.cost), isCostPartial: all.length < chats.length || all.some(facts => facts.isCostPartial), tokens: { total: sum(facts => facts.tokens.total), written: sum(facts => facts.tokens.written) }, prs: withStates ? await addStates(prs) : prs.map(withKnownState) }
}

/** Parent and child often know the same pull request. It is listed one time, and the chat that owns it counts. */
function joinPullRequests(prs: ChatPullRequest[]): ChatPullRequest[] {
  const joined = new Map<string, ChatPullRequest>()
  for (const pr of prs) { const old = joined.get(pr.url); if (!old || (pr.isOwn && !old.isOwn)) joined.set(pr.url, pr) }
  return [...joined.values()].sort((a, b) => Number(b.isOwn) - Number(a.isOwn))
}

type Listed = { pr: ChatPullRequest; chats: OpenPullRequest['chats'] }

/** All pull requests of all chats, with the chats that work on them. Two chats can know another state of the same one. */
function allPullRequests(engine: Engine): { url: string; states: ChatPullRequest[]; chats: OpenPullRequest['chats'] }[] {
  const found = new Map<string, { url: string; states: ChatPullRequest[]; chats: OpenPullRequest['chats'] }>()
  for (const { nativeId, pr } of engine.adapter.pullRequests()) {
    const session = engine.sessions.get(engine.idOf(nativeId))
    if (!session) continue
    const item = found.get(pr.url) ?? { url: pr.url, states: [], chats: [] }
    item.states.push(pr)
    item.chats.push({ id: session.id, name: nameOf(session), at: session.lastEventAt })
    found.set(pr.url, item)
  }
  return [...found.values()]
}

/** A pull request that one chat knows as merged is merged, also when another chat does not know it yet. */
export function openPullRequests(engine: Engine): Listed[] {
  const open = allPullRequests(engine).flatMap(({ states, chats }): Listed[] => {
    const known = states.map(withKnownState)
    const pr = known.find(isOpen)
    return pr && !known.some(({ state }) => state === 'merged') ? [{ pr, chats: chats.sort((a, b) => b.at - a.at) }] : []
  })
  return open.sort((a, b) => b.chats[0]!.at - a.chats[0]!.at)
}

const isOther = (pr: ChatPullRequest) => pr.isMine === false
/** What the user can do now comes first. */
const groups: { title: string; fits: (pr: ChatPullRequest) => boolean }[] = [
  { title: 'Can be merged', fits: pr => !isOther(pr) && pr.step === 'merge' },
  { title: 'Needs a fix', fits: pr => !isOther(pr) && pr.step === 'fix' },
  { title: 'Waits for checks or a review', fits: pr => !isOther(pr) && pr.step === 'wait' },
  { title: 'Draft', fits: pr => !isOther(pr) && pr.step === 'draft' },
  { title: 'State not known', fits: pr => !isOther(pr) && !pr.step },
  { title: 'From other people', fits: isOther },
]

/** The open pull requests in groups. `isNow`: first asks GitHub for the states of this moment. */
export async function pullRequestList(engine: Engine, isNow: boolean, ask?: AskGitHub): Promise<PullRequestList> {
  const canAsk = isNow && engine.adapter.provider === 'claude'
  // One that was closed can be open again. So the question goes out for each one that is open for Claude Desktop or for the last answer.
  if (canAsk) await addStates(allPullRequests(engine).filter(({ states }) => [...states, ...states.map(withKnownState)].some(isOpen)).flatMap(({ states }) => states), ask, Date.now(), true)
  const items = openPullRequests(engine)
  return { count: items.length, unanswered: canAsk ? items.filter(({ pr }) => !isAnswered(pr.url)).length : 0, groups: groups.map(({ title, fits }) => ({ title, items: items.filter(({ pr }) => fits(pr)) })).filter(group => group.items.length) }
}
