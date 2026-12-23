// Runs before the stylesheet paints: picks the theme and text size this device chose last time, so nothing flashes.
(function () {
  var d = document.documentElement, ls = {}
  try { ls = localStorage } catch (e) { /* private mode */ }
  var pref = ls['openfish:theme'] || 'system'
  var dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches
  var theme = pref === 'system' ? (dark ? 'dark' : 'light') : pref
  if (theme !== 'light' && theme !== 'dark' && theme !== 'navy') theme = 'light'
  d.setAttribute('data-theme', theme)
  if (/Windows/i.test(navigator.userAgent || '')) d.setAttribute('data-os', 'win')
  var fs = parseFloat(ls['openfish:fs'])
  if (fs >= 0.8 && fs <= 1.6) d.style.setProperty('--fs', String(fs))
  var bg = { light: '#ffffff', dark: '#171717', navy: '#071330' }[theme]
  var m = document.querySelector('meta[name="theme-color"]')
  if (m) m.setAttribute('content', bg)
  // language: the last choice on this device, else the browser's (the page fixes it once config.ui.language is known)
  var lang = ls['openfish:lang'], nav = ((navigator.languages && navigator.languages[0]) || navigator.language || '').toLowerCase()
  if (lang !== 'zh-CN' && lang !== 'zh-TW' && lang !== 'en') lang = nav.indexOf('zh') === 0 ? (/hant|-tw|-hk|-mo/.test(nav) ? 'zh-TW' : 'zh-CN') : 'en'
  d.setAttribute('lang', lang)
  if (window.openfishShell || /[?&]shell=desktop/.test(location.search)) d.setAttribute('data-shell', 'desktop')
})()
