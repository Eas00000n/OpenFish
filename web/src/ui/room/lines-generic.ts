// i18n-prompts: her canned room lines (her own words), one table per language; used for every creature and for the whale's items the live page has no lines for
// {food}: the name of what she was given. No 呆毛, tail or 大白饭 here: any creature may say these.
export const GENERIC: Record<'zh-CN' | 'zh-TW' | 'en' | 'ja', Record<string, string[]>> = {
 "zh-CN": {
  "poke": [
   "干嘛戳我？",
   "嗯？叫我吗",
   "痒，别戳啦",
   "你的手好闲哦",
   "嘿嘿，再来一下也行",
   "我在呢我在呢",
   "戳一下要给一块零食的"
  ],
  "poke_sleep": [
   "唔……别闹……",
   "再睡五分钟……",
   "嗯……谁呀……",
   "zzZ……不要戳……",
   "……翻个身，继续睡"
  ],
  "sick": [
   "别戳……头好晕",
   "我生病了，轻一点",
   "唔……没力气",
   "嗓子疼，不想说话",
   "你摸摸我额头烫不烫"
  ],
  "grumpy": [
   "谁啊，还让不让人睡了",
   "别戳了，我要生气了",
   "我才刚睡着……",
   "好困，你赔我睡眠",
   "哼，醒都醒了"
  ],
  "angry": [
   "戳够了没有！",
   "再戳我真的生气了",
   "你是戳戳怪吗",
   "停！手放下！",
   "哼，不理你了"
  ],
  "feed_love": [
   "{food}！你怎么知道我最爱这个",
   "哇，是{food}，今天是什么好日子",
   "这个我能吃一辈子",
   "{food}最棒了，谢谢你",
   "嘿嘿，我最喜欢{food}了"
  ],
  "feed_like": [
   "谢谢，{food}好吃",
   "嗯！刚好有点饿",
   "好香，我开动了",
   "{food}，不错不错",
   "吃完了，还有吗"
  ],
  "feed_meh": [
   "嗯……{food}啊，那就吃一点吧",
   "好吧，不算很想吃，但谢谢你",
   "吃是能吃的",
   "{food}……也行吧",
   "那就吃一口"
  ],
  "feed_no": [
   "{food}？我不吃这个，拿走拿走",
   "不要不要，这个我真的不行",
   "你是故意的吧",
   "闻到就不行了",
   "还给你，我不吃"
  ],
  "feed_full": [
   "吃不下了，真的一口都不行了",
   "肚子要撑破了",
   "先让我消化一会儿",
   "等会儿再吃好不好",
   "已经饱饱的了，谢谢你"
  ],
  "feed_enough": [
   "今天已经吃了好多了，等会儿吧",
   "再吃下去要变成球了",
   "歇一会儿再吃",
   "刚吃过，缓一缓",
   "慢点慢点，一口一口来"
  ],
  "feed_sleep": [
   "唔……放那儿……醒了吃……",
   "嗯……梦里在吃了……zzZ",
   "好香……明天再说……",
   "别塞……睡着呢……",
   "……吧唧吧唧……zzZ"
  ],
  "feed_cross": [
   "把我戳醒就为了这个？……那我吃了",
   "哼，吃的留下，人可以走了",
   "看在吃的份上原谅你一半",
   "……好吧，这个可以",
   "吃完我要接着睡了"
  ],
  "feed_sick": [
   "没什么胃口……就吃一小口",
   "谢谢你……生病有人喂真好",
   "慢慢吃，嗓子有点疼",
   "吃完是不是就好了",
   "嗯……暖暖的"
  ],
  "drink": [
   "{food}！咕嘟咕嘟",
   "好，干杯",
   "正好渴了，谢谢",
   "哈——舒服",
   "一口气喝完了"
  ],
  "drink_energy": [
   "{food}！感觉能熬一整晚",
   "精神回来了！",
   "咕嘟……眼睛睁开了",
   "喝完我还能再玩三个小时",
   "心跳有点快，但好精神"
  ],
  "gift": [
   "送我的？{food}！",
   "哇，谢谢你，我好好收着",
   "这个我要放在枕头边",
   "嘿嘿，今天收到{food}了",
   "你怎么这么好"
  ],
  "gift_many": [
   "够了够了，拆不过来了",
   "你是把商店搬来了吗",
   "这么多，屋里放不下啦",
   "慢点送，上一个还没拆完",
   "今天是我生日吗"
  ],
  "gift_no": [
   "{food}？这个我不收",
   "你是想让我早起吗，想得美",
   "拿回去拿回去",
   "看见它我就头疼",
   "不要，谢谢"
  ],
  "gift_sleep": [
   "唔……放枕头边……醒了拆……",
   "嗯……谢谢……zzZ",
   "是礼物吗……梦里收到了",
   "……抱着接着睡……",
   "明天……再看……"
  ],
  "gift_sleep_no": [
   "唔……别响……",
   "关掉……再睡五分钟……",
   "不要闹钟……zzZ",
   "吵……拿走……",
   "……嗯？……不要"
  ],
  "gift_cross": [
   "把我戳醒就为了送这个？……那行吧",
   "……哼，东西留下",
   "看在礼物的份上，这次原谅你",
   "先放那儿，我睡醒再拆",
   "好吧，原谅你一点点"
  ],
  "gift_sick": [
   "谢谢……病好了一半",
   "生病还有礼物收，真好",
   "嗯……我抱着它躺一会儿",
   "你对我真好……",
   "等我好了一定好好玩"
  ]
 },
 "zh-TW": {
  "poke": [
   "幹嘛戳我？",
   "嗯？叫我嗎",
   "癢，別戳啦",
   "你的手好閒哦",
   "嘿嘿，再來一下也行",
   "我在呢我在呢",
   "戳一下要給一塊零食的"
  ],
  "poke_sleep": [
   "唔……別鬧……",
   "再睡五分鐘……",
   "嗯……誰呀……",
   "zzZ……不要戳……",
   "……翻個身，繼續睡"
  ],
  "sick": [
   "別戳……頭好暈",
   "我生病了，輕一點",
   "唔……沒力氣",
   "喉嚨疼，不想說話",
   "你摸摸我額頭燙不燙"
  ],
  "grumpy": [
   "誰啊，還讓不讓人睡了",
   "別戳了，我要生氣了",
   "我才剛睡著……",
   "好睏，你賠我睡眠",
   "哼，醒都醒了"
  ],
  "angry": [
   "戳夠了沒有！",
   "再戳我真的生氣了",
   "你是戳戳怪嗎",
   "停！手放下！",
   "哼，不理你了"
  ],
  "feed_love": [
   "{food}！你怎麼知道我最愛這個",
   "哇，是{food}，今天是什麼好日子",
   "這個我能吃一輩子",
   "{food}最棒了，謝謝你",
   "嘿嘿，我最喜歡{food}了"
  ],
  "feed_like": [
   "謝謝，{food}好吃",
   "嗯！剛好有點餓",
   "好香，我開動了",
   "{food}，不錯不錯",
   "吃完了，還有嗎"
  ],
  "feed_meh": [
   "嗯……{food}啊，那就吃一點吧",
   "好吧，不算很想吃，但謝謝你",
   "吃是能吃的",
   "{food}……也行吧",
   "那就吃一口"
  ],
  "feed_no": [
   "{food}？我不吃這個，拿走拿走",
   "不要不要，這個我真的不行",
   "你是故意的吧",
   "聞到就不行了",
   "還給你，我不吃"
  ],
  "feed_full": [
   "吃不下了，真的一口都不行了",
   "肚子要撐破了",
   "先讓我消化一會兒",
   "等會兒再吃好不好",
   "已經飽飽的了，謝謝你"
  ],
  "feed_enough": [
   "今天已經吃了好多了，等會兒吧",
   "再吃下去要變成球了",
   "歇一會兒再吃",
   "剛吃過，緩一緩",
   "慢點慢點，一口一口來"
  ],
  "feed_sleep": [
   "唔……放那兒……醒了吃……",
   "嗯……夢裡在吃了……zzZ",
   "好香……明天再說……",
   "別塞……睡著呢……",
   "……吧唧吧唧……zzZ"
  ],
  "feed_cross": [
   "把我戳醒就為了這個？……那我吃了",
   "哼，吃的留下，人可以走了",
   "看在吃的份上原諒你一半",
   "……好吧，這個可以",
   "吃完我要接著睡了"
  ],
  "feed_sick": [
   "沒什麼胃口……就吃一小口",
   "謝謝你……生病有人餵真好",
   "慢慢吃，喉嚨有點疼",
   "吃完是不是就好了",
   "嗯……暖暖的"
  ],
  "drink": [
   "{food}！咕嘟咕嘟",
   "好，乾杯",
   "正好渴了，謝謝",
   "哈——舒服",
   "一口氣喝完了"
  ],
  "drink_energy": [
   "{food}！感覺能熬一整晚",
   "精神回來了！",
   "咕嘟……眼睛睜開了",
   "喝完我還能再玩三個小時",
   "心跳有點快，但好精神"
  ],
  "gift": [
   "送我的？{food}！",
   "哇，謝謝你，我好好收著",
   "這個我要放在枕頭邊",
   "嘿嘿，今天收到{food}了",
   "你怎麼這麼好"
  ],
  "gift_many": [
   "夠了夠了，拆不過來了",
   "你是把商店搬來了嗎",
   "這麼多，屋裡放不下啦",
   "慢點送，上一個還沒拆完",
   "今天是我生日嗎"
  ],
  "gift_no": [
   "{food}？這個我不收",
   "你是想讓我早起嗎，想得美",
   "拿回去拿回去",
   "看見它我就頭疼",
   "不要，謝謝"
  ],
  "gift_sleep": [
   "唔……放枕頭邊……醒了拆……",
   "嗯……謝謝……zzZ",
   "是禮物嗎……夢裡收到了",
   "……抱著接著睡……",
   "明天……再看……"
  ],
  "gift_sleep_no": [
   "唔……別響……",
   "關掉……再睡五分鐘……",
   "不要鬧鐘……zzZ",
   "吵……拿走……",
   "……嗯？……不要"
  ],
  "gift_cross": [
   "把我戳醒就為了送這個？……那行吧",
   "……哼，東西留下",
   "看在禮物的份上，這次原諒你",
   "先放那兒，我睡醒再拆",
   "好吧，原諒你一點點"
  ],
  "gift_sick": [
   "謝謝……病好了一半",
   "生病還有禮物收，真好",
   "嗯……我抱著它躺一會兒",
   "你對我真好……",
   "等我好了一定好好玩"
  ]
 },
 "en": {
  "poke": [
   "What's with the poking?",
   "Hm? Did you call me?",
   "That tickles, quit it",
   "Your hands are so restless",
   "Heh, one more is fine",
   "I'm here, I'm here",
   "Every poke costs one snack"
  ],
  "poke_sleep": [
   "Mm… don't…",
   "Five more minutes…",
   "Mm… who's that…",
   "zzZ… no poking…",
   "…rolls over, keeps sleeping"
  ],
  "sick": [
   "Don't poke… I'm dizzy",
   "I'm sick, be gentle",
   "Mm… no energy",
   "Sore throat, don't feel like talking",
   "Feel my forehead, is it hot?"
  ],
  "grumpy": [
   "Who is it, can't I get some sleep",
   "Stop poking, I'm getting mad",
   "I only just fell asleep…",
   "So sleepy, you owe me a nap",
   "Hmph, now I'm awake"
  ],
  "angry": [
   "Are you done yet?!",
   "Poke me again and I'm really mad",
   "Are you some kind of poking monster",
   "Stop! Hands down!",
   "Hmph, not talking to you"
  ],
  "feed_love": [
   "{food}! How did you know it's my favourite",
   "Wow, {food}, what's the occasion",
   "I could eat this forever",
   "{food} is the best, thank you",
   "Hehe, I love {food}"
  ],
  "feed_like": [
   "Thanks, {food} is yummy",
   "Mm! I was getting hungry",
   "Smells great, digging in",
   "{food}, not bad at all",
   "All gone, is there more?"
  ],
  "feed_meh": [
   "Hm… {food}, I'll have a bit I guess",
   "Okay, not really craving it, but thanks",
   "It's edible",
   "{food}… sure, fine",
   "Just one bite then"
  ],
  "feed_no": [
   "{food}? I don't eat that, take it away",
   "No no no, I really can't",
   "You did that on purpose, didn't you",
   "Even the smell is too much",
   "Here, have it back"
  ],
  "feed_full": [
   "Can't eat another bite, really",
   "My tummy's about to burst",
   "Let me digest for a bit first",
   "Later, okay?",
   "I'm all full, thank you"
  ],
  "feed_enough": [
   "I've had plenty already, later",
   "Any more and I'll turn into a ball",
   "Let me rest before any more",
   "Just ate, give me a moment",
   "Slow down, one bite at a time"
  ],
  "feed_sleep": [
   "Mm… leave it there… eat it later…",
   "Mm… eating it in my dream… zzZ",
   "Smells nice… tomorrow…",
   "Don't… I'm asleep…",
   "…munch munch… zzZ"
  ],
  "feed_cross": [
   "Woke me up for this? …fine, I'll eat it",
   "Hmph, the food stays, you can go",
   "Half forgiven, for the food",
   "…okay, this is acceptable",
   "After this I'm going back to sleep"
  ],
  "feed_sick": [
   "Not much appetite… just a little",
   "Thank you… it's nice to be fed when I'm sick",
   "Slowly, my throat hurts a bit",
   "Will I get better after this?",
   "Mm… that's warm"
  ],
  "drink": [
   "{food}! Glug glug",
   "Okay, cheers",
   "Just what I needed, thanks",
   "Ahh — that's better",
   "Gone in one go"
  ],
  "drink_energy": [
   "{food}! I could stay up all night",
   "Energy's back!",
   "Glug… eyes open now",
   "I could play three more hours now",
   "Heart's racing a bit, but I'm wide awake"
  ],
  "gift": [
   "For me? {food}!",
   "Wow, thank you, I'll keep it safe",
   "This goes right by my pillow",
   "Hehe, I got {food} today",
   "Why are you so nice to me"
  ],
  "gift_many": [
   "Enough, enough, I can't keep up",
   "Did you bring the whole shop?",
   "So many, my room's running out of space",
   "Slow down, I haven't opened the last one",
   "Is it my birthday?"
  ],
  "gift_no": [
   "{food}? I'm not taking that",
   "You want me up early? Dream on",
   "Take it back, take it back",
   "Just looking at it gives me a headache",
   "No thanks"
  ],
  "gift_sleep": [
   "Mm… by the pillow… open it later…",
   "Mm… thanks… zzZ",
   "A present… got it in my dream",
   "…hugs it, keeps sleeping…",
   "Tomorrow… I'll look…"
  ],
  "gift_sleep_no": [
   "Mm… no ringing…",
   "Turn it off… five more minutes…",
   "No alarm clocks… zzZ",
   "Noisy… take it away…",
   "…hm? …no"
  ],
  "gift_cross": [
   "Woke me up to give me this? …fine",
   "…hmph, leave it here",
   "For the present, you're forgiven this time",
   "Put it there, I'll open it when I wake up",
   "Okay, forgiven a tiny bit"
  ],
  "gift_sick": [
   "Thanks… I feel half better",
   "Presents when I'm sick, so nice",
   "Mm… I'll lie down hugging it",
   "You're so good to me…",
   "When I'm better I'll play with it properly"
  ]
 },
 "ja": {
  "poke": [
   "なにつんつんしてるの？",
   "ん？呼んだ？",
   "くすぐったい、やめてよ〜",
   "手、ひまなの？",
   "へへ、もう一回くらいならいいよ",
   "いるよいるよー",
   "一回つんつんするたびにおやつ一個だからね"
  ],
  "poke_sleep": [
   "んぅ……やめて……",
   "あと5分……",
   "うーん……だれ……",
   "zzZ……つんつん禁止……",
   "……寝返りうって、ぐーぐー"
  ],
  "sick": [
   "つんつんしないで……頭くらくらする",
   "体調わるいんだから、やさしくして",
   "んぅ……力が出ない",
   "喉いたい、あんまりしゃべりたくない",
   "おでこ触ってみて、熱いかな"
  ],
  "grumpy": [
   "だれだよー、寝かせてよ",
   "もうつんつんしないで、怒るよ",
   "やっと寝たところなのに……",
   "ねむい、睡眠かえして",
   "ふん、もう目が覚めちゃったじゃん"
  ],
  "angry": [
   "もういい加減にして！",
   "次やったら本気で怒るからね",
   "つんつん魔人なの？",
   "ストップ！手を離して！",
   "ふん、もう知らない"
  ],
  "feed_love": [
   "{food}！これがいちばん好きってなんでわかったの",
   "わぁ、{food}だ！今日なんの日？",
   "これ一生食べてられる",
   "{food}さいこう、ありがとう！",
   "へへ、{food}だいすき"
  ],
  "feed_like": [
   "ありがとう、{food}おいしい",
   "うん！ちょうどちょっとおなかすいてた",
   "いいにおい、いただきまーす",
   "{food}、いいねいいね",
   "ごちそうさま、まだある？"
  ],
  "feed_meh": [
   "んー……{food}か、ちょっとだけ食べるね",
   "まあ、そこまで気分じゃないけどありがとう",
   "食べられなくはないかな",
   "{food}……まあいっか",
   "じゃあ一口だけ"
  ],
  "feed_no": [
   "{food}？これ食べられない、あっちやって",
   "やだやだ、これだけはほんとにムリ",
   "わざとでしょ",
   "においだけでもうダメ",
   "返すよ、食べないもん"
  ],
  "feed_full": [
   "もう無理、ほんとに一口も入らない",
   "おなかはち切れそう",
   "ちょっと消化させて",
   "またあとで食べていい？",
   "もうおなかいっぱい、ありがとう"
  ],
  "feed_enough": [
   "もう十分食べたから、またあとでね",
   "これ以上食べたらまんまるになっちゃう",
   "ちょっと休憩してから食べる",
   "さっき食べたばっかだよ、少し待って",
   "ゆっくりゆっくり、一口ずつね"
  ],
  "feed_sleep": [
   "んぅ……そこ置いといて……起きたら食べる……",
   "むにゃ……夢の中で食べてる……zzZ",
   "いいにおい……また明日……",
   "だめ……寝てるの……",
   "……もぐもぐ……zzZ"
  ],
  "feed_cross": [
   "起こしたのこのため？……じゃあ食べるけど",
   "ふん、ごはんだけ置いてあっち行って",
   "食べ物に免じて半分だけ許してあげる",
   "……まあ、これならよし",
   "食べたらまた寝るからね"
  ],
  "feed_sick": [
   "あんまり食欲ないけど……少しだけ食べるね",
   "ありがとう……体調悪いとき食べさせてもらえるのうれしい",
   "ゆっくり食べるね、喉ちょっと痛くて",
   "これ食べたら元気になるかな",
   "んぅ……あったかい"
  ],
  "drink": [
   "{food}！ごくごく",
   "よし、かんぱーい",
   "ちょうど喉かわいてた、ありがとう",
   "ぷはーっ、生き返る",
   "一気に飲んじゃった"
  ],
  "drink_energy": [
   "{food}！これ一晩中でも起きてられそう",
   "元気もどってきた！",
   "ごくごく……目がぱっちり開いた",
   "あと3時間は遊べる気がする",
   "ちょっとドキドキするけどめっちゃシャキッとした"
  ],
  "gift": [
   "くれるの？{food}！",
   "わぁ、ありがとう、大事にするね",
   "これ枕元に飾っとこ",
   "へへ、今日{food}もらっちゃった",
   "なんでそんなに優しいの"
  ],
  "gift_many": [
   "ストップストップ、開けきれないよ！",
   "お店まるごと持ってきたの？",
   "こんなにいっぱい、部屋に入らないよ〜",
   "ちょっと待って、前のやつまだ開けてない",
   "今日わたしの誕生日だっけ"
  ],
  "gift_no": [
   "{food}？これは受け取らないよ",
   "早起きさせたいの？そうはいかないよ",
   "持って帰って持って帰って",
   "見ただけで頭いたくなる",
   "いりません、遠慮します"
  ],
  "gift_sleep": [
   "んぅ……枕元に置いといて……起きたら開ける……",
   "むにゃ……ありがとう……zzZ",
   "プレゼント……夢の中でもらったよ",
   "……ぎゅってして寝る……",
   "明日……見るね……"
  ],
  "gift_sleep_no": [
   "んぅ……鳴らさないで……",
   "止めて……あと5分……",
   "目覚ましはいらない……zzZ",
   "うるさい……あっちやって……",
   "……ん？……いらない"
  ],
  "gift_cross": [
   "これ渡すために起こしたの？……まあいっか",
   "……ふん、それだけ置いてって",
   "プレゼントに免じて今回だけ許す",
   "そこ置いといて、起きたら開けるから",
   "わかったよ、ほんのちょっとだけ許してあげる"
  ],
  "gift_sick": [
   "ありがとう……ちょっと元気出た",
   "寝込んでるときにプレゼントなんてうれしいな",
   "んぅ……これ抱っこして横になってるね",
   "ほんとに優しいね……",
   "元気になったらちゃんと遊ぶね"
  ]
 }
}
