/** True when this page is open on another device than the one with the chats. */
export const isPhone = !['127.0.0.1', 'localhost'].includes(location.hostname)
export const isTouch = matchMedia('(pointer: coarse)').matches
export const openWord = isPhone ? 'Open on the computer' : 'Open in Claude'
/** An iPad says that it is a Mac, but a Mac has no touch screen. */
const appleName = /iPhone|iPad/.exec(navigator.userAgent)?.[0] ?? (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' : '')
export const isIPhone = appleName !== ''
export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

export const phoneName = () => appleName || (/Android/.test(navigator.userAgent) ? 'Android phone' : 'Other device')
