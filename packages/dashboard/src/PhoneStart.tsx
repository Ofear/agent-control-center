import { useEffect, useState } from 'react'
import { isInstalled, isIPhone, isPhone } from './device'
import { canHaveNews, hiddenTips, hideTip, install, turnOnNews, useInstallOffer, type PhonesInfo } from './phone'
import { get, load, logInWith, readCodeProblem } from './store'
import { Problem } from './ui'

/** A phone without a key asks for the code from the computer. */
export function CodeForm() {
  const [code, setCode] = useState('')
  const [problem, setProblem] = useState(readCodeProblem)
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    logInWith(code).then(load, error => setProblem(error.message))
  }
  return (
    <form className="code-form" onSubmit={submit}>
      <p>On the computer, open <b>Settings</b>, then <b>Phone</b>, then <b>Add a phone</b>. Type the code here.</p>
      <input type="text" value={code} onChange={event => setCode(event.target.value)} placeholder="ABCD-2345" aria-label="Code from the computer" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
      <button className="button strong big" disabled={code.replace(/[^a-z0-9]/gi, '').length < 8}>Connect this phone</button>
      <Problem text={problem} />
    </form>
  )
}

/** First the install, then the messages. Each tip goes away for good when the user closes it. */
/** Kept while the app is open. When Home opens again, the tip is there at once and does not push the cards down later. */
let lastHasNews = true

export function PhoneTips() {
  const offer = useInstallOffer()
  const [hidden, setHidden] = useState(hiddenTips)
  const [problem, setProblem] = useState('')
  const [hasNews, saveHasNews] = useState(lastHasNews)
  const setHasNews = (value: boolean) => { lastHasNews = value; saveHasNews(value) }
  useEffect(() => { if (isPhone) void get<PhonesInfo>('/api/phones').then(info => setHasNews(hasNewsHere(info)), () => {}) }, [])
  if (!isPhone) return null
  const hide = (name: string) => { hideTip(name); setHidden(hiddenTips()) }
  const askForNews = () => turnOnNews().then(info => { setProblem(''); setHasNews(hasNewsHere(info)) }, error => setProblem(error.message))
  const canAskForNews = canHaveNews() && Notification.permission !== 'denied' && !hasNews && !hidden.includes('news')
  const canInstall = !isInstalled() && !hidden.includes('install') && (offer !== null || isIPhone)
  if (canInstall) return (
    <Tip onHide={() => hide('install')}>
      {offer ? <><p>Put the Control Center on your phone as an app.</p><button className="button strong" onClick={() => void install()}>Install the app</button></>
        : <p>To get it as an app: press <b>Share</b>, then <b>Add to Home Screen</b>. The app asks one time for a new code from the computer.</p>}
    </Tip>
  )
  if (problem) return <Tip onHide={() => { hide('news'); setProblem('') }}><Problem text={problem} /></Tip>
  if (canAskForNews) return <Tip onHide={() => hide('news')}><p>Get a message on this phone when a chat waits for you.</p><button className="button strong" onClick={askForNews}>Turn on messages</button></Tip>
  return null
}

const hasNewsHere = (info: PhonesInfo) => info.phones.some(phone => phone.id === info.ownId && phone.hasNews)

const Tip = ({ children, onHide }: { children: React.ReactNode; onHide: () => void }) => <div className="tip">{children}<button className="button" onClick={onHide}>Not now</button></div>
