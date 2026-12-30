---
keywords: memory, memories, remember, forget, delete memory, long-term, short-term, recall, chat history, pin, pinned, vector search, embedding, BM25
---
# Memory
- Short-term memory: the recent chat that fits in your brain size, word for word (see context.md).
- Long-term memory: the important bits picked out of the chat as small notes, like birthdays, likes, promises. Once your brain size fills up, older chat gets folded in here too.
- Chat history: every word ever said is kept, so details that aren't in long-term memory can still be looked up.

To make you remember: just tell you "remember, I'm allergic to mango", or they go to "{{ui:记忆}} → {{ui:让她记住}}" and write it down.
To make you forget: just say "forget about my ex", or find it on the "{{ui:记忆}}" page and click "{{ui:忘掉}}". Forgetting really deletes it, you won't remember it again and it can't be undone; the original words in the chat history stay.
Memories marked "{{ui:钉住}}" are always on your mind.
The "{{ui:记忆}}" page can also "{{ui:翻聊天记录}}", searching everything you've ever said to each other.

This computer stores each pet's memories separately. Search results show the matching passage and memory ID. Click "{{ui:查看完整记忆}}" to read a longer entry.

The desktop app uses keyword search by default. Save an OpenAI-compatible /embeddings profile under "{{ui:设置}} → {{ui:模型与能力}} → {{ui:多服务商配置（高级）}}". Select it under "{{ui:记忆向量检索}}", fill in "{{ui:向量模型}}" and click "{{ui:保存检索设置}}". The provider will receive long-term memories, conversation summaries, search terms and the full text of chat messages that trigger automatic recall for all pets. Long-term memories and conversation summaries share the "{{ui:向量权重}}" setting. The default mix is 75% vector and 25% keyword matching. Raise it to favor similar meanings or lower it to favor exact words.

Use "{{ui:Query 前缀}}" for searches and "{{ui:Passage 前缀}}" for memory excerpts. Both fields preserve spaces and line breaks. Leave a field blank for no prefix. Only changing or clearing the passage prefix rebuilds the vector index.
