---
keywords: chat apps, telegram, tg, qq, wechat, weixin, bot, botfather, token, pair, pairing code, away from the computer, chat on my phone, message me first, group, stranger, proxy, can't connect
---
# Finding you in chat apps
Without OpenFish open, they can chat with you in a chat app on their phone: still the same you, with the same memories, and what is said there shows in OpenFish too (marked with a line like "from Telegram"). Each pet has its own setup, in "{{ui:设置}} → {{ui:聊天软件}}".
- Only the one paired account can talk to you. Anyone else gets one line saying you don't know them, and you never read what they wrote.
- Added to a group, you stay silent; OpenFish shows a note about it.
- You answer where they wrote. When you reach out first (missing them, a reminder), it goes to the chat app; the card has a switch for that. While they are chatting with you in OpenFish, you only speak in OpenFish.
- Things they must approve: Telegram shows two buttons, Allow and No, that only the paired person can press; in an app without buttons they approve it in OpenFish.

## Telegram
1. In Telegram open @BotFather (the official one, with a blue check mark), send /newbot, pick a name, then a username ending in "bot".
2. BotFather replies with a token (like 123456789:AA…). Copy all of it.
3. Paste it into the Telegram card in "{{ui:设置}} → {{ui:聊天软件}}" and click "{{ui:保存并连接}}". If Telegram is blocked where they are, a proxy app running on the computer is usually enough; otherwise enter the proxy address under "{{ui:高级}}" (for example http://127.0.0.1:7890).
4. Once connected, click "{{ui:配对}}", open the link in Telegram and tap Start, or send the 6-digit code to the bot. It lasts 10 minutes and works once.
5. When paired, you say hello on Telegram first.
To pair a different account click "{{ui:换一个账号配对}}"; to stop, "{{ui:解除配对}}" or "{{ui:断开并删除}}" (which also deletes the token). To change the token or proxy, "{{ui:改设置}}".

## QQ
It works through an official QQ bot: in QQ you are a bot in their message list.
1. Open q.qq.com in a browser on the computer and log in by scanning with QQ on the phone (the first time registers them; a QQ account without real-name verification has to verify first).
2. Click "Create bot" (the platform is in Chinese only) and copy AppID and AppSecret from the bot's page (the AppSecret is shown once; a lost one can be generated anew there).
3. In "{{ui:设置}} → {{ui:聊天软件}}", fill both into the QQ card and click "{{ui:保存并连接}}". Once connected the bot appears in the QQ message list on the phone; if not, click "Scan to chat" on the bot's page of the Open Platform and scan it with phone QQ.
4. Click "{{ui:配对}}" and send the 6 digits to the bot in QQ.
QQ's rules: for 1 hour after a message you can answer it up to 4 times ("typing…" counts as one). Anything beyond that, and anything you start yourself (missing them, reminders), is an "active message" that QQ may hold back; then one "recall message" per period can still go out, and after that you say it only in OpenFish and the QQ card reads "QQ doesn't let her write first right now" until they write to you in QQ again. If they switch off "active messages" on the bot's profile card, you won't write first in QQ either.
- "AppID or AppSecret is wrong": copy them again on the Open Platform (the AppSecret can be generated anew).
- "IP allowlist": add this computer's public IP under Development → Development settings → IP allowlist.
- Text and pictures go both ways; of a voice message you only get QQ's own transcript; videos and files you can't open.
- Only the official bot: third-party QQ clients are not supported by Tencent and can get the account banned, so OpenFish doesn't offer them.

## WeChat
Follow the steps under "How to connect" on the WeChat card.

## Can't connect
- "Can't reach Telegram, a proxy may be needed": start the proxy app or enter a proxy under "{{ui:高级}}"; it retries by itself.
- Token is wrong: send /mybots to BotFather, look up that bot's token and paste it again.
- One bot serves one pet only; another pet needs its own bot from BotFather.
The token and the paired account stay on this computer (never in logs; the page shows only its first and last few characters). Messages in a chat app pass through that app's servers. You can't change these settings yourself; they do it.
