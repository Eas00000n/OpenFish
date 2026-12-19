// The questions a user most likely asks about each feature land on the right help page (the keyword lookup she
// uses when she passes a question instead of a file name), in all three languages.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createSkills } from '../../src/skills/index.ts'
import type { Lang } from '../../src/types.ts'
import { makeApp } from './helpers.ts'

let t: ReturnType<typeof makeApp>
before(() => (t = makeApp()))
after(() => { t.state.lang = 'zh-CN'; t.cleanup() })

const ASK: Record<Lang, Record<string, string[]>> = {
  'zh-CN': {
    'pets.md': ['怎么新建一个大肥鱼', '我想再养一条', '怎么添加一条新的鱼', '怎么拉一个群聊', '能不能养只猫'],
    'body.md': ['饱食度是什么意思', '怎么喂她吃东西', '怎么给她送礼物', '精力怎么恢复', '点她会怎样', '亲密度怎么涨'],
    'daily.md': ['怎么改她几点睡觉', '我想让她晚点睡', '怎么设置起床时间', '让她别熬夜'],
    'weather.md': ['她的衣服怎么换', '天气在哪里设置', '衣柜在哪', '怎么让她穿夏天的裙子', '她为什么穿这件衣服'],
    'stats.md': ['怎么看用了多少 token', '缓存命中是什么意思', '统计页在哪里', '每天花了多少'],
    'channels.md': ['怎么在 Telegram 上跟她聊', '能不能用微信跟她聊天', 'QQ 怎么连', '配对码是什么'],
    'contact.md': ['怎么联系作者', '去哪里反馈问题', '有 bug 怎么报'],
  },
  'zh-TW': {
    'pets.md': ['怎麼新建一個大肥魚', '我想再養一條', '怎麼新增一條新的魚', '怎麼拉一個群聊'],
    'body.md': ['飽食度是什麼意思', '怎麼餵她吃東西', '怎麼給她送禮物', '精力怎麼恢復', '點她會怎樣', '親密度怎麼漲'],
    'daily.md': ['怎麼改她幾點睡覺', '我想讓她晚點睡', '怎麼設定起床時間'],
    'weather.md': ['她的衣服怎麼換', '天氣在哪裡設定', '衣櫃在哪', '她為什麼穿這件衣服'],
    'stats.md': ['怎麼看用了多少 token', '快取命中是什麼意思', '統計頁在哪裡'],
    'channels.md': ['怎麼在 Telegram 上跟她聊', '能不能用微信跟她聊天', 'QQ 怎麼連'],
    'contact.md': ['怎麼聯絡作者', '去哪裡回報問題', '有 bug 怎麼回報'],
  },
  en: {
    'pets.md': ['how do I make a new fish', 'how do I add another pet', 'can I raise a second one', 'how do I start a group chat'],
    'body.md': ['what does fullness mean', 'how do I feed her', 'how do I give her a gift', 'how does she get her energy back', 'what happens when I click her', 'how does closeness go up'],
    'daily.md': ['how do I change her bedtime', 'I want her to go to sleep later', 'how do I set when she wakes up'],
    'weather.md': ['how do I change her clothes', 'where do I set the weather', 'where is the wardrobe', 'why is she wearing that outfit'],
    'stats.md': ['how many tokens did I use', 'what is a cache hit', 'where are the statistics'],
    'channels.md': ['how do I chat with her on Telegram', 'can I talk to her on WeChat', 'how do I connect QQ'],
    'contact.md': ['how do I contact the author', 'where can I report a bug', 'I want to send feedback'],
  },
  ja: {
    'pets.md': ['新しいペットを追加するには', 'グループチャットを作りたい'],
    'body.md': ['満腹度ってなに', 'ごはんのあげ方', 'プレゼントを渡したい'],
    'daily.md': ['寝る時間を変えたい', '起床時間の設定'],
    'weather.md': ['服の変え方', '天気の設定はどこ', 'クローゼット'],
    'stats.md': ['トークン使用量を見たい', '統計ページはどこ'],
    'channels.md': ['Telegramとつなぐ方法', 'WeChatでチャットできる', 'QQの接続方法'],
    'contact.md': ['作者に連絡したい', 'バグ報告はどこ'],
  },
}

for (const lang of ['zh-CN', 'zh-TW', 'en'] as const) {
  test(`${lang}: likely questions open the right help page`, () => {
    t.state.lang = lang
    const s = createSkills(t.app)
    const wrong: string[] = []
    for (const [file, qs] of Object.entries(ASK[lang])) {
      for (const q of qs) {
        const got = s.read('openfish-help', q).match(/^\[openfish-help\/([^\]]+)\]/)?.[1] ?? '(index)'
        if (got !== file) wrong.push(`${q} -> ${got} (want ${file})`)
      }
    }
    assert.deepEqual(wrong, [])
  })
}
