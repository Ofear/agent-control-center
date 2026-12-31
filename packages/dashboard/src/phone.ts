import { useSyncExternalStore } from 'react'
import { isPhone } from './device'
import { get, post } from './store'

export type PhonesInfo = { step: 'missing' | 'no-answer' | 'signed-out' | 'off' | 'ready' | 'on'; address: string; phones: { id: string; name: string; addedAt: number; hasNews: boolean }[]; ownId: string | null; pushKey: string }

/** The browser offers the install one time, soon after the page opens. It is kept here until the user presses the button. */
type InstallOffer = Event & { prompt: () => Promise<{ outcome: string }> }
let offer: InstallOffer | null = null
const listeners = new Set<() => void>()
const setOffer = (next: InstallOffer | null) => { offer = next; listeners.forEach(listener => listener()) }
export const useInstallOffer = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => offer)
export async function install() { await offer?.prompt(); setOffer(null) }

export function startPhone(openCard: (id: string) => void) {
  if (!isPhone || !('serviceWorker' in navigator)) return
  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); setOffer(event as InstallOffer) })
  window.addEventListener('appinstalled', () => setOffer(null))
  navigator.serviceWorker.addEventListener('message', event => openCard(event.data.cardId))
  void navigator.serviceWorker.register('/worker.js')
}

export const canHaveNews = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** Asks the phone for its OK, and tells the computer where to send the messages. */
export async function turnOnNews(): Promise<PhonesInfo> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('This phone does not allow messages from the page. Change it in the settings of the browser.')
  const { pushKey } = await get<PhonesInfo>('/api/phones')
  const worker = await navigator.serviceWorker.ready
  await (await worker.pushManager.getSubscription())?.unsubscribe()
  const target = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey })
  return post<PhonesInfo>('/api/phones/news', { target: target.toJSON() })
}
export async function turnOffNews(): Promise<PhonesInfo> {
  const worker = await navigator.serviceWorker.ready
  await (await worker.pushManager.getSubscription())?.unsubscribe()
  hideTip('news')
  return post<PhonesInfo>('/api/phones/news', { target: null })
}

const hiddenKey = 'control-center-hidden-tips'
export const hiddenTips = (): string[] => JSON.parse(localStorage.getItem(hiddenKey) ?? '[]')
export const hideTip = (name: string) => localStorage.setItem(hiddenKey, JSON.stringify([...new Set([...hiddenTips(), name])]))
