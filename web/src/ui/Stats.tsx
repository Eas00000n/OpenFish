import { t } from '../i18n.ts'
// Token statistics (SPEC4 §9): built out in the next commits.
export function Stats() {
  return <section className="page" aria-labelledby="stats-title"><header className="page-head"><h1 id="stats-title">{t('统计')}</h1></header></section>
}
