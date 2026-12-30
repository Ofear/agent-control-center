import { useState } from 'react'

const drafts = new Map<string, unknown>()

/** Keeps what the user typed when the box goes away for a moment. It lives until the page loads again. */
export function useDraft<T>(id: string, start: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (drafts.get(id) as T | undefined) ?? start)
  return [value, next => { drafts.set(id, next); setValue(next) }]
}
