import type { ReactNode } from 'react'
// Line icons drawn for OpenFish (24px grid, stroke = currentColor).
const P: Record<string, ReactNode> = {
  chat: <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A2.5 2.5 0 0 1 4 13.5z" />,
  whale: <><path d="M3 13.5c0-3.6 3.4-6 8-6 4.2 0 6.6 2 7.6 4.6l2.4-2.1c.3 2-.2 3.7-1.6 4.9.4 1.3.2 2.4-.5 3.1-1.6-.4-2.6-1.2-3-2.2-1.4.9-3.2 1.2-5 1.2-4.6 0-7.9-1.2-7.9-3.5z" /><path d="M10 7.5c-.6-1.6 0-3 1.4-3.6M10 7.5c.9-1.3 2.4-1.9 3.8-1.6" /><circle cx="7.4" cy="12" r=".9" fill="currentColor" stroke="none" /></>,
  shell: <><path d="M12 20c-4.4 0-8-2.2-8-5.6C4 9.2 7.6 4 12 4s8 5.2 8 10.4C20 17.8 16.4 20 12 20z" /><path d="M12 20V8M8.5 19.2 10 9M15.5 19.2 14 9M5.4 17 8 10.5M18.6 17 16 10.5" /></>,
  chart: <><path d="M4.5 19.5h15" /><path d="M7 16.5v-5M11 16.5V6.5M15 16.5v-7M19 16.5V12" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" /><circle cx="12" cy="12" r="6.6" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.7" /><path d="m4 17 4.6-4.2 3.6 3.2 3-2.6L20 17.6" /></>,
  camera: <><path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.4-2h5.2l1.4 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><circle cx="12" cy="13" r="3.6" /></>,
  smile: <><circle cx="12" cy="12" r="8.5" /><path d="M8.6 14.2c.9 1.3 2 1.9 3.4 1.9s2.5-.6 3.4-1.9" /><circle cx="9.2" cy="10" r=".9" fill="currentColor" stroke="none" /><circle cx="14.8" cy="10" r=".9" fill="currentColor" stroke="none" /></>,
  send: <path d="M12 19.5V5M6 10.5 12 4.5l6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  pin: <path d="M9 4h6l-1 5 3.5 3.5H6.5L10 9zM12 12.5V20" />,
  trash: <><path d="M5 7h14M10 4h4M7 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L17 7" /><path d="M10.2 10.5v6M13.8 10.5v6" /></>,
  edit: <path d="M5 19l1-4.2L15.6 5.2a1.8 1.8 0 0 1 2.6 0l.6.6a1.8 1.8 0 0 1 0 2.6L9.2 18zM13.6 7.2l3.2 3.2" />,
  search: <><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  retry: <><path d="M19 12a7 7 0 1 1-2.1-5" /><path d="M19.5 4.5v4h-4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  file: <><path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9.5A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z" /><path d="M13.5 3.5V8h4.5" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5z" /></>,
  terminal: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="m7.5 10 2.5 2.2-2.5 2.3M12.5 15h4" /></>,
  spark: <path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.6 6.6l2.2 2.2M15.2 15.2l2.2 2.2M17.4 6.6l-2.2 2.2M8.8 15.2l-2.2 2.2" />,
  moon: <path d="M18.5 14.6A7 7 0 0 1 9.4 5.5 7 7 0 1 0 18.5 14.6z" />,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 17.5h2" /></>,
  key: <><circle cx="8" cy="15" r="3.8" /><path d="m10.8 12.4 8.2-8.2M15.5 7.6l2.2 2.2M13.5 9.6l1.6 1.6" /></>,
  alert: <><path d="M12 4 21 19.5H3z" /><path d="M12 10v4.2M12 16.8v.2" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.8v2M12 19.2v2M21.2 12h-2M4.8 12h-2M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4M18.5 18.5l-1.4-1.4M6.9 6.9 5.5 5.5" /></>,
  monitor: <><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M9 20h6M12 16.5V20" /></>,
  play: <><rect x="4" y="3.5" width="16" height="17" rx="3.5" /><path d="m10 9 5 3-5 3z" fill="currentColor" /></>,
  panel: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>,
  upload: <><path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9" /><path d="M4.5 15v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V15" /></>,
  external: <><path d="M14 4.5h5.5V10M19.5 4.5 11 13" /><path d="M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  compass: <><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></>,
  tv: <><rect x="3.5" y="6" width="17" height="12" rx="2.5" /><path d="m8.5 3 3.5 3 3.5-3" /></>,
  list: <path d="M8 7h11M8 12h11M8 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  brain: <><path d="M12 5.5c-1-1.6-4.5-1.6-5 .8-2.4.2-3 3.3-1.4 4.4-1.6 1.2-.8 4.3 1.4 4.3.3 2.5 3.8 3.1 5 1" /><path d="M12 5.5c1-1.6 4.5-1.6 5 .8 2.4.2 3 3.3 1.4 4.4 1.6 1.2.8 4.3-1.4 4.3-.3 2.5-3.8 3.1-5 1zM12 5.5V16" /></>,
  reply: <path d="M9.5 6 4 11.5 9.5 17M4.5 11.5H14a6 6 0 0 1 6 6v1" />,
  people: <><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5" /><path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.6 14.4c1.7.7 2.7 2.3 3 4.6" /></>,
  egg: <path d="M12 3.5c3.6 0 6.5 5.2 6.5 9.6A6.4 6.4 0 0 1 12 20.5a6.4 6.4 0 0 1-6.5-7.4C5.5 8.7 8.4 3.5 12 3.5z" />,
  muted: <><path d="M6.5 9.5h-2v5h2l4.5 4V5.5z" /><path d="m15.5 9.5 5 5M20.5 9.5l-5 5" /></>,
  more: <><circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  back: <path d="m15 5-7 7 7 7" />,
  grip: <><circle cx="9" cy="6.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="6.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="9" cy="17.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="17.5" r="1.1" fill="currentColor" stroke="none" /></>,
  list2: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>,
  wave: <path d="M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0" />,
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="m4.5 7.5 7.5 5.6 7.5-5.6" /></>,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2.2" /><path d="M15.5 8.5V6.2a1.7 1.7 0 0 0-1.7-1.7H6.2a1.7 1.7 0 0 0-1.7 1.7v7.6a1.7 1.7 0 0 0 1.7 1.7h2.3" /></>,
  heart: <path d="M12 20s-7-4.4-8.8-8.6C1.9 8.2 4 5 7.3 5c1.9 0 3.5 1 4.7 2.5C13.2 6 14.8 5 16.7 5 20 5 22.1 8.2 20.8 11.4 19 15.6 12 20 12 20z" />,
  book: <><path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h11.5v16.5H7a2.5 2.5 0 0 0-2.5 2.5z" /><path d="M4.5 19.5A2.5 2.5 0 0 1 7 17h11.5" /></>,
  download: <><path d="M12 4.5v11M7.5 11.5 12 16l4.5-4.5" /><path d="M4.5 15.5V18a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5" /></>,
  bug: <><path d="M8.5 9.5a3.5 3.5 0 0 1 7 0v4.5a3.5 3.5 0 0 1-7 0z" /><path d="M9.5 6.8 8 5M14.5 6.8 16 5M8.5 11.5h-4M19.5 11.5h-4M8.6 15.2l-3.3 2M15.4 15.2l3.3 2M12 11v6" /></>,
  // brand marks (X, GitHub) for the 联系作者 page, filled and a little smaller so they sit with the line icons
  x: <path transform="translate(3.2 3.2) scale(.733)" fill="currentColor" stroke="none" d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />,
  github: <path transform="translate(2.4 2.4) scale(.8)" fill="currentColor" stroke="none" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />,
}

export type IconName = keyof typeof P

export function Icon({ name, size = 24, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      {P[name]}
    </svg>
  )
}
