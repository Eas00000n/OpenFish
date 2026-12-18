import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { useStore } from './store.ts'
import { setLangPref, useLang } from './i18n.ts'
import { Crash } from './ui/Crash.tsx'
import './styles.css'

// The language is the shared config.ui.language; a change (here, on another device, or by her) renders everything again.
function Root() {
  useLang() // a new <App /> element on every switch: the whole tree renders again (nothing below is memo'd)
  const pref = useStore(s => s.config?.ui.language)
  useEffect(() => { if (pref) setLangPref(pref) }, [pref])
  return <App />
}

// a render error anywhere shows a card with a reload button, never an empty window
createRoot(document.getElementById('root')!).render(<Crash><Root /></Crash>)
