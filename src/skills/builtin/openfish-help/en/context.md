---
keywords: context, context length, context window, brain, brain size, remember how much, tokens, 128k, 256k, 512k, max, 1m, forget, forgetful, slow, expensive, cost
---
# Brain size (context length)
Change it in "{{ui:设置}} → {{ui:脑容量}}", the setting called "{{ui:最多记住多少}}". Or they can just ask you: "make your context 512k". You use change_setting, they click allow on the card, and it applies from the next message.

What it is: before every reply you read your persona, your memories and the recent chat all over again. Brain size is the most you can read at once. It's counted in tokens (roughly one token per Chinese character or per short English word), and k means thousand.

Steps: 128k (cheap), 256k (default), 512k, and "max", the most the current model can take (a different model may allow more or less). They can also drag the slider or type a number.

Bigger: you forget earlier stuff less, but every reply reads a lot more, so it's a bit slower and pricier. The part that gets re-read is cached, which is much cheaper.
Smaller: faster and cheaper; in a long chat, older details get tidied away sooner.
Full is fine: old chat gets turned into notes and long-term memories, nothing important is lost and the exact words can still be searched. Further down that page they can see how much is used, plus a "{{ui:现在整理一次}}" button.

Each pet has its own brain size.
