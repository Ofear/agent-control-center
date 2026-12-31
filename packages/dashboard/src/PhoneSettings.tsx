import { useEffect, useMemo, useState } from 'react'
import { encode } from 'uqr'
import { isPhone } from './device'
import { canHaveNews, turnOffNews, turnOnNews, type PhonesInfo } from './phone'
import { get, post } from './store'
import { Age, Problem, Section } from './ui'

type Code = { code: string; link: string }
const download = 'https://tailscale.com/download'

export function PhoneSettings() {
  const [info, setInfo] = useState<PhonesInfo | null>(null)
  const [code, setCode] = useState<Code | null>(null)
  const [problem, setProblem] = useState('')
  const [isBusy, setBusy] = useState(false)
  const run = async (job: () => Promise<PhonesInfo>) => {
    setBusy(true)
    setProblem('')
    try { setInfo(await job()) } catch (error) { setProblem((error as Error).message) }
    setBusy(false)
  }
  useEffect(() => { void run(() => get('/api/phones')) }, [])
  /** While the code is on the screen, the page waits for the new phone. */
  useEffect(() => {
    if (!code || !info) return
    const known = info.phones.length
    const timer = setInterval(() => void get<PhonesInfo>('/api/phones').then(next => { if (next.phones.length > known) { setInfo(next); setCode(null) } }, () => {}), 2000)
    return () => clearInterval(timer)
  }, [code, info])

  const showCode = () => run(async () => { setCode(await post<Code>('/api/phones/code')); return info! })
  const connect = () => run(() => post<PhonesInfo>('/api/phones/connect'))
  const disconnect = () => { setCode(null); void run(() => post<PhonesInfo>('/api/phones/disconnect')) }
  const remove = (id: string) => run(() => post<PhonesInfo>('/api/phones/remove', { id }))
  const setupLink = /https:\/\/login\.tailscale\.com\/\S+/.exec(problem)?.[0]
  const own = info?.phones.find(phone => phone.id === info.ownId)

  return (
    <Section title="Phone">
      {!info && !problem && <p className="hint">Loading…</p>}
      {own && canHaveNews() && <label className="field">Tell me on this phone when a chat waits<input type="checkbox" checked={own.hasNews} disabled={isBusy} onChange={event => run(event.target.checked ? turnOnNews : turnOffNews)} /></label>}
      {info && !isPhone && info.step !== 'on' && <Start step={info.step} isBusy={isBusy} onConnect={connect} onCheck={() => run(() => get('/api/phones'))} />}
      {info?.step === 'on' && !isPhone && <>
        <p>Phone access is <b>on</b>. The phone needs the Tailscale app, with the same account. This computer must be on.</p>
        {code ? <PhoneCode {...code} /> : <button className="button strong" disabled={isBusy} onClick={showCode}>Add a phone</button>}
      </>}
      {info && info.phones.length > 0 && <ul className="phones">{info.phones.map(phone => <li key={phone.id} className="line"><span><b>{phone.name}</b>{phone.id === info.ownId && ' (this one)'} <small>added <Age at={phone.addedAt} /></small></span><button className="button" disabled={isBusy} onClick={() => remove(phone.id)}>Remove</button></li>)}</ul>}
      {info?.step === 'on' && !isPhone && <p><button className="link" disabled={isBusy} onClick={disconnect}>Turn off phone access</button></p>}
      <Problem text={problem} />
      {setupLink && <p><a href={setupLink} target="_blank" rel="noreferrer">Open this page of Tailscale</a>, turn it on there, and press the button again.</p>}
    </Section>
  )
}

function Start({ step, isBusy, onConnect, onCheck }: { step: PhonesInfo['step']; isBusy: boolean; onConnect: () => void; onCheck: () => void }) {
  const isMissing = step === 'missing'
  const mustUserAct = isMissing || step === 'signed-out' || step === 'no-answer'
  return (
    <>
      <p>Use this page as an app on your phone. The phone reaches this computer through <b>Tailscale</b>, a free private network for your own devices. Nobody else can open the page.</p>
      {isMissing && <p>Install Tailscale on this computer and on the phone, with the same account: <a href={download} target="_blank" rel="noreferrer">{download}</a></p>}
      {step === 'no-answer' && <p>Tailscale is installed here, but it does not answer. Open Tailscale.</p>}
      {step === 'signed-out' && <p>Tailscale is installed here, but it is not signed in. Open Tailscale and sign in.</p>}
      {step === 'off' && <p>Tailscale is turned off on this computer. The button turns it on.</p>}
      {mustUserAct ? <button className="button" disabled={isBusy} onClick={onCheck}>Check again</button> : <button className="button strong" disabled={isBusy} onClick={onConnect}>{isBusy ? 'One moment…' : step === 'off' ? 'Turn on Tailscale and phone access' : 'Turn on phone access'}</button>}
    </>
  )
}

function PhoneCode({ code, link }: Code) {
  const picture = useMemo(() => encode(link, { border: 2 }), [link])
  const squares = picture.data.flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return (
    <div className="phone-code">
      <svg viewBox={`0 0 ${picture.size} ${picture.size}`} role="img" aria-label="Code for the camera of the phone" shapeRendering="crispEdges"><path d={`M0 0h${picture.size}v${picture.size}H0z`} fill="#fff" /><path d={squares} fill="#000" /></svg>
      <ol>
        <li>Turn on Tailscale on the phone.</li>
        <li>Point the camera of the phone at this picture, and open the link.</li>
        <li>Press <b>Install the app</b> on the phone.</li>
      </ol>
      <p>Or type it on the phone. Address: <code>{new URL(link).origin}</code> Code: <b className="code">{code.slice(0, 4)}-{code.slice(4)}</b></p>
      <p className="hint">The code works one time, for 5 minutes. The first opening can take half a minute.</p>
    </div>
  )
}
