/** A chat can start other chats, and they can start more. Claude Desktop shows them below each other. */
type Linked = { id: string; parentId: string | null }
export type InFamily<T> = { item: T; level: number }

/** From the direct parent up to the first chat. A broken link, or a circle, ends the line. */
export function parentsOf<T extends Linked>(chat: Linked, all: Map<string, T>): T[] {
  const parents: T[] = []
  const seen = new Set([chat.id])
  for (let parent = all.get(chat.parentId ?? ''); parent && !seen.has(parent.id); parent = all.get(parent.parentId ?? '')) {
    seen.add(parent.id)
    parents.push(parent)
  }
  return parents
}

/** The chats that each chat started itself. */
export function childrenOf<T extends Linked>(all: Iterable<T>): Map<string, T[]> {
  const children = new Map<string, T[]>()
  for (const chat of all) if (chat.parentId) children.set(chat.parentId, [...(children.get(chat.parentId) ?? []), chat])
  return children
}

/** All chats below one chat, on every level. Each one comes directly after its parent. */
export function chatsBelow<T extends Linked>(id: string, children: Map<string, T[]>): InFamily<T>[] {
  const seen = new Set([id])
  const below = (parentId: string, level: number): InFamily<T>[] =>
    (children.get(parentId) ?? []).flatMap(item => {
      if (seen.has(item.id)) return []
      seen.add(item.id)
      return [{ item, level }, ...below(item.id, level + 1)]
    })
  return below(id, 1)
}

/** Puts each chat below its nearest parent in the same list. A family stands at the place of its first chat. */
export function inFamilies<T extends Linked>(list: T[], all: Map<string, T>): InFamily<T>[] {
  const inList = new Set(list.map(chat => chat.id))
  const nearest = new Map(list.map(chat => [chat.id, parentsOf(chat, all).find(parent => inList.has(parent.id))?.id ?? null]))
  const linked = list.map(chat => ({ id: chat.id, parentId: nearest.get(chat.id) ?? null, chat }))
  const byId = new Map(linked.map(item => [item.id, item]))
  const roots = new Set(linked.map(item => parentsOf(item, byId).at(-1) ?? item))
  const children = childrenOf(linked)
  const placed = new Set<string>()
  const isNew = (id: string) => !placed.has(id) && placed.add(id) !== undefined
  return [...roots].flatMap(root => [{ item: root.chat, level: 0 }, ...chatsBelow(root.id, children).map(({ item, level }) => ({ item: item.chat, level }))]).filter(({ item }) => isNew(item.id))
}
