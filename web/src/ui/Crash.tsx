import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t } from '../i18n.ts'

/**
 * The top of the tree: a render error anywhere below shows this small card instead of an empty window.
 * One sentence, a button that reloads the page, and the error itself folded away for a bug report.
 */
export class Crash extends Component<{ children: ReactNode }, { error: Error | null; where: string }> {
  state = { error: null as Error | null, where: '' }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('OpenFish: render error', error, info.componentStack)
    this.setState({ where: info.componentStack ?? '' })
  }

  render() {
    const { error, where } = this.state
    if (!error) return this.props.children
    const head = `${error.name}: ${error.message}`
    const stack = error.stack?.includes(error.message) ? error.stack : [head, error.stack].filter(Boolean).join('\n') // Chrome's stack starts with the message, Safari's does not
    const details = [stack, where.trim() && 'Components:\n' + where.trim(), `${location.href}\n${navigator.userAgent}`].filter(Boolean).join('\n\n')
    return (
      <main className="onb center crash" role="alert">
        <div className="onb-card narrow">
          <img className="pair-avatar" src="/art/stickers/sleepy.webp" alt="" width={150} height={150} />
          <h1>{t('这一页出了点问题')}</h1>
          <p className="onb-lead">{t('页面画到一半出错了，她和你们的聊天都没事，重新加载一下就好。')}</p>
          <button type="button" className="btn primary big" onClick={() => location.reload()}>{t('重新加载')}</button>
          <details className="adv crash-details">
            <summary>{t('出错的详细信息（报告问题时用）')}</summary>
            <pre>{details}</pre>
          </details>
        </div>
      </main>
    )
  }
}
