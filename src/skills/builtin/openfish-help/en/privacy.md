---
keywords: privacy, data, where stored, safe, security, upload, who sees, leak, folder, delete data, backup, move, new computer, location, locate, IP
---
# Privacy
Where: chats, memories, settings and keys all sit in the data folder on this computer (.openfish in the home folder on a Mac or Linux, C:\Users\<name>\.openfish on Windows). The little whale menu has "{{ui:打开数据文件夹}}". For a new computer, copy that whole folder over.

What leaves this computer:
- What you read before every reply (persona, memories, recent chat, pictures) goes to the model provider they picked, so it can come up with the reply.
- "{{ui:记忆向量检索}}" is off by default. When enabled, the selected provider receives long-term memory passages, conversation summaries, search terms and chat messages that trigger recall for all pets.
- Search words go to the search service; pages you open are seen by that website.
- With "{{ui:让她用你真正的屏幕}}" on, screenshots go to the model provider too.
- While scrolling Douyin, Douyin sees your own separate browser window.
- Once a weather place is set, its rough position (latitude and longitude to two decimals) goes to the weather service open-meteo (wttr.in if that fails), about once an hour; what's typed in the city search goes to open-meteo's place search.
- When "{{ui:定位我}}" is tapped, this computer's internet address (IP) goes to ipwho.is (ip-api.com if that fails) to guess the city; only then, once, never on its own.
What doesn't: OpenFish collects nothing and sends nothing to the people who made it. A key only goes to its own provider, and the interface only ever shows its first few characters.
Your tools can't touch passwords, keys, browser data or your own data folder.
