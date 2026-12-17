import { t } from '../i18n.ts'
import { useState, type ReactNode } from 'react'

// Just enough markdown for chat: ``` code blocks ```, `inline code`, **bold**, links. Built as React nodes, never HTML.
export function RichText({ text }: { text: string }) {
  const parts = text.split(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g)
  const out: ReactNode[] = []
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) out.push(<Inline key={i} text={parts[i]} />)
    if (i + 2 < parts.length) out.push(<CodeBlock key={i + 'c'} lang={parts[i + 1].trim()} code={parts[i + 2].replace(/\n$/, '')} />)
  }
  return <>{out}</>
}

const URL_RE = /(https?:\/\/[^\s<>"'，。！？、）)\]]+)/

function Inline({ text }: { text: string }) {
  const nodes: ReactNode[] = []
  const tokens = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g)
  tokens.forEach((t, i) => {
    if (!t) return
    if (t.startsWith('`') && t.endsWith('`') && t.length > 2) nodes.push(<code key={i}>{t.slice(1, -1)}</code>)
    else if (t.startsWith('**') && t.endsWith('**') && t.length > 4) nodes.push(<strong key={i}>{t.slice(2, -2)}</strong>)
    else if (/^\[[^\]]+\]\(https?:/.test(t)) {
      const m = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!
      nodes.push(<a key={i} href={m[2]} target="_blank" rel="noopener noreferrer">{m[1]}</a>)
    } else {
      t.split(URL_RE).forEach((s, j) => {
        if (!s) return
        if (j % 2) nodes.push(<a key={i + '-' + j} href={s} target="_blank" rel="noopener noreferrer">{s.replace(/^https?:\/\//, '')}</a>)
        else nodes.push(s)
      })
    }
  })
  return <>{nodes}</>
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch { /* http on phones */ }
  }
  return (
    <div className="code">
      <div className="code-bar">
        <span>{lang || t('代码')}</span>
        {window.isSecureContext && <button type="button" className="link-btn" onClick={copy}>{copied ? t('复制好了') : t('复制')}</button>}
      </div>
      <pre><code>{code}</code></pre>
    </div>
  )
}
