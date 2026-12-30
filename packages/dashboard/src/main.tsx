import { createRoot } from 'react-dom/client'
import '@xyflow/react/dist/style.css'
import '@fontsource-variable/figtree'
import './style.css'
import { App } from './App'
import { connect, logIn } from './store'

createRoot(document.getElementById('root')!).render(<App />)
void logIn().then(connect)
