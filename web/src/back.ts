// The phone's back button (or gesture) closes what is open on top, and from another tab goes back to the chat,
// instead of leaving the app. Each open thing owns one history entry; closing it another way drops that entry again.
//
// history.back() is asynchronous and pushState() is not, so the two must never be mixed in one go: when one thing
// closes and another opens in the same click (the 新建 menu closing while the new egg's hatch screen opens), a
// pushState() would land before the pending back() and the back() would then step off the wrong entry. The page
// would end up one entry lower than it thinks, and the next close would leave the app (in the desktop app: back to
// its loading page, a window with nothing but the background). So nothing here touches history directly: open and
// close only change the stack, and sync() brings history to the stack's depth one step at a time, waiting for each
// back() to arrive before doing anything else.
const stack: (() => void)[] = []
let going = false // a history.go() of ours is on its way; its popstate has not come yet
// entries pushed by an earlier load of the page (before a reload) are not ours: they count as the page itself
const page = Math.random().toString(36).slice(2)

/** How many of our entries lie under the current one, counting it: 0 on the page's own entry. */
const depth = (s: unknown = history.state) => {
  const o = s as { openfish?: unknown; page?: unknown } | null
  return o && o.page === page && typeof o.openfish === 'number' && o.openfish > 0 ? o.openfish : 0
}

function sync() {
  if (going) return
  let d = depth()
  while (d < stack.length) history.pushState({ openfish: ++d, page }, '')
  // only ever back over our own entries: d counts the ones under us, so this never leaves the page
  if (d > stack.length) { going = true; history.go(stack.length - d) }
}

addEventListener('popstate', e => {
  if (going) { going = false; sync(); return }
  // the owner went back (or forward): close everything above where history is now, top first
  const d = depth(e.state)
  while (stack.length > d) stack.pop()!()
  sync()
})

/** Call when something opens; returns the function to call when it closes by other means (button, Escape…). */
export function onBack(close: () => void): () => void {
  stack.push(close)
  sync()
  return () => {
    const i = stack.lastIndexOf(close)
    if (i < 0) return // already closed by the back button
    stack.splice(i, 1)
    // after the current click, so whatever opens in the same click is counted first (no back-and-forth)
    queueMicrotask(sync)
  }
}
