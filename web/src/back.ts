// The phone's back button (or gesture) closes what is open on top, and from another tab goes back to the chat,
// instead of leaving the app. Each open thing owns one history entry; closing it another way drops that entry again.
const stack: (() => void)[] = []
let skip = 0 // popstate events caused by our own history.back()

addEventListener('popstate', () => {
  if (skip) { skip--; return }
  stack.pop()?.()
})

/** Call when something opens; returns the function to call when it closes by other means (button, Escape…). */
export function onBack(close: () => void): () => void {
  history.pushState({ openfish: stack.length + 1 }, '')
  stack.push(close)
  return () => {
    const i = stack.lastIndexOf(close)
    if (i < 0) return // already closed by the back button
    stack.splice(i, 1)
    skip++
    history.back()
  }
}
