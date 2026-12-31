import type { ChatLink } from './types'

const urlPattern = /https:\/\/[^\s<>"'`\\|)\]}]+/g
const cleanEnd = (url: string) => url.replace(/[.,;:!?*_~]+$/, '')

/** All web addresses in a text. */
export const findUrls = (text: string): string[] => [...text.matchAll(urlPattern)].map(match => cleanEnd(match[0]))

export function readPullRequestUrl(url: string): { repo: string; number: number; url: string } | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?=$|[/?#])/.exec(url)
  return match ? { repo: match[1]!, number: Number(match[2]), url: match[0] } : null
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** The address of a Slack message holds its time. It tells more than ten times the same name. */
function slackLabel(path: string): string {
  const seconds = /\/p(\d{10})\d{6}/.exec(path)?.[1]
  if (!seconds) return 'Channel or page'
  const time = new Date(Number(seconds) * 1000)
  return `Message of ${time.getDate()} ${months[time.getMonth()]} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

type Kind = { kind: string; host: RegExp; path?: RegExp; label: (match: RegExpExecArray | null) => string }
/** Only pages where people talk about the work. Other addresses in a chat are mostly noise. */
const kinds: Kind[] = [
  { kind: 'Slack', host: /(^|\.)slack\.com$/, path: /^\/(?:archives|client|docs|canvas)\/\S+/, label: match => slackLabel(match![0]) },
  { kind: 'Issue', host: /\.atlassian\.net$/, path: /\/browse\/([A-Z][A-Z0-9]+-\d+)|[?&]selectedIssue=([A-Z][A-Z0-9]+-\d+)/, label: match => match?.[1] ?? match?.[2] ?? 'Jira' },
  { kind: 'Document', host: /\.atlassian\.net$/, path: /^\/wiki\/\S+/, label: () => 'Confluence page' },
  { kind: 'Issue', host: /^linear\.app$/, path: /\/issue\/([A-Z][A-Z0-9]*-\d+)/, label: match => match![1]! },
  { kind: 'Issue', host: /^github\.com$/, path: /^\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/, label: match => `${match![1]!.split('/')[1]} #${match![2]}` },
  { kind: 'Issue', host: /(^|\.)monday\.com$/, path: /\/boards\/\d+/, label: () => 'monday.com item' },
  { kind: 'Issue', host: /^app\.asana\.com$/, label: () => 'Asana task' },
  { kind: 'Issue', host: /(^|\.)clickup\.com$/, path: /^\/t\//, label: () => 'ClickUp task' },
  { kind: 'Issue', host: /^trello\.com$/, path: /^\/c\//, label: () => 'Trello card' },
  { kind: 'Document', host: /(^|\.)notion\.(so|site)$/, label: () => 'Notion page' },
  { kind: 'Document', host: /^docs\.google\.com$/, path: /^\/(document|spreadsheets|presentation)\//, label: match => ({ document: 'Google Doc', spreadsheets: 'Google Sheet', presentation: 'Google Slides' })[match![1]!]! },
  { kind: 'Design', host: /(^|\.)figma\.com$/, path: /^\/(design|file|board|proto|make|slides)\//, label: () => 'Figma file' },
]

/** Null for an address that is not a talk, an issue, a document or a design. */
export function readLink(url: string): ChatLink | null {
  const address = URL.parse(url)
  if (!address) return null
  for (const { kind, host, path, label } of kinds) {
    if (!host.test(address.hostname)) continue
    const match = path?.exec(address.pathname + address.search) ?? null
    if (!path || match) return { url, kind, label: label(match) }
  }
  return null
}

/** The same page can have different endings in its address. */
export const linkKey = ({ url, kind, label }: ChatLink) => (kind === 'Issue' && /^[A-Z][A-Z0-9]*-\d+$/.test(label) ? label : url.replace(/[?#].*$/, ''))
