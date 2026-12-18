// The shot list of the film. Durations are in beats of the music (90 bpm: one beat = 20 frames = 0.667 s, a bar = 4
// beats), so cuts and chapter changes fall on the beat and every act begins on a bar line.
// A shot: { clip, from: seconds | [mark, nth, offset, text], beats, line (the words on screen), cam: [[beat, {z, fx, fy}]] }
//   z = zoom over the wide framing, fx/fy = the point of the screen brought to the centre (0..1).
//   layout: bottom (desktop window, words under it) | full (window, no words) | side (phone right, words left)
//   enter/exit: rise | sink | x (crossfade) | fade; default is a straight cut.
// docs/showcase/video-shots.md is written from this list (node web/scripts/video.mjs shots).
export const FPS = 30
export const BEAT_FRAMES = 20

const A = (act, actName, energy, list) => list.map((s) => ({ act, actName, energy, ...s }))
const room = { el: 'room', w: 860 } // her room picture, 860 px wide, centred where the phone stands
const roomGrid = { el: 'room', w: 600, oy: 0.15 } // her and the food tray together

export const FILM = [
  ...A(0, null, 0, [
    { id: 'open', type: 'open', beats: 12, tag: '一条住在你电脑里的 AI 小鱼' },
  ]),
  ...A(1, '遇见她', 1, [
    { id: 't1', type: 'title', num: '01', title: '遇见她', beats: 4 },
    { id: 'look', clip: 'first', from: ['theme-深色', 0, -0.6], beats: 6, line: '先挑语言和颜色', enter: 'rise', cam: [[0, { z: 1.05 }], [7, { z: 1.32, fx: 0.5, fy: 0.42 }]] },
    { id: 'model', clip: 'first', from: ['model', 0, -0.9], beats: 3, line: '接上模型，回答几个小问题', cam: [[0, { z: 1.4, fx: 0.5, fy: 0.3 }], [3, { z: 1.45, fx: 0.5, fy: 0.32 }]] },
    { id: 'species', clip: 'first', from: ['species', 0, 0.2], beats: 3, line: '接上模型，回答几个小问题', cam: [[0, { z: 1.4, fx: 0.55, fy: 0.3 }]] },
    { id: 'personality', clip: 'first', from: ['personality', 0, 0.4], beats: 4, line: '性格、口味，都由你定', cam: [[0, { z: 1.38, fx: 0.55, fy: 0.42 }]] },
    { id: 'food', clip: 'first', from: ['food', 0, 0.3], beats: 2, line: '性格、口味，都由你定', cam: [[0, { z: 1.3, fx: 0.55, fy: 0.5 }]] },
    { id: 'hatch', clip: 'first', from: ['hatch', 0, 0.55], beats: 6, line: '然后，她就孵出来了', cam: [[0, { z: 1.05 }], [5, { z: 1.4, fx: 0.5, fy: 0.42 }], [10, { z: 1.48, fx: 0.5, fy: 0.45 }]], exit: 'sink' },
  ]),
  ...A(2, '和她聊天', 1, [
    { id: 't2', type: 'title', num: '02', title: '和她聊天', beats: 4 },
    { id: 'bubbles', clip: 'chat', from: ['send', 0, -1.1], beats: 7, line: '她一句一句地回你', enter: 'rise', cam: [[0, { z: 1 }], [2, { z: 1 }], [5.5, { z: 1.55, fx: 0.3, fy: 0.28 }], [7, { z: 1.6, fx: 0.3, fy: 0.29 }]] },
    { id: 'photo', clip: 'chat', from: ['photo-attached', 0, -0.2], beats: 6, line: '发张照片，她看得懂', cam: [[0, { z: 1.45, fx: 0.55, fy: 0.62 }], [3, { z: 1.45, fx: 0.55, fy: 0.62 }], [6, { z: 1.5, fx: 0.4, fy: 0.62 }]] },
    { id: 'thought', clip: 'chat', from: ['think-open', 0, 0.1], beats: 5, line: '点开，看她在想什么', cam: [[0, { z: 1.5, fx: 0.33, fy: 0.55 }], [5, { z: 1.85, fx: 0.33, fy: 0.5 }]] },
    { id: 'approval', clip: 'chat', from: ['approval', 0, -0.25], beats: 8, line: '想改设置？她会先问你', cam: [[0, { z: 1.2, fx: 0.42, fy: 0.75 }], [3, { z: 1.6, fx: 0.38, fy: 0.78 }], [9, { z: 1.6, fx: 0.38, fy: 0.75 }]] },
    { id: 'proactive', clip: 'chat2', from: ['proactive', 0, -0.2], beats: 6, line: '你不说话，她也会来找你', cam: [[0, { z: 1 }], [5, { z: 1.35, fx: 0.33, fy: 0.7 }]], exit: 'sink' },
  ]),
  ...A(3, '照顾她', 2, [
    { id: 't3', type: 'title', num: '03', title: '照顾她', beats: 4 },
    { id: 'room', clip: 'room-desk', from: 0.2, beats: 7, line: '她的房间，一直在动', enter: 'rise', cursor: false, cam: [[0, { z: 1 }], [1.5, { z: 1 }], [6.6, { el: 'room', w: 860, dx: 330, dy: 62 }]] },
    { id: 'poke1', clip: 'room', from: ['poke-head', 0, -1.0], beats: 4, line: '点她一下', enter: 'x', cam: [[0, room]] },
    { id: 'poke2', clip: 'room', from: ['poke-head', 0, 2.33], beats: 8, line: '点不同的地方，反应都不一样', cam: [[0, room], [8, { ...room, w: 920 }]] },
    { id: 'feed', clip: 'room', from: ['feed-rice', 0, -0.2], beats: 6, line: '喂她，吃的会飞到嘴边', cam: [[0, roomGrid], [6, { ...roomGrid, w: 620 }]] },
    { id: 'nope', clip: 'room', from: ['feed-coriander', 0, 0.0], beats: 4, line: '香菜？她才不吃', cam: [[0, { ...roomGrid, w: 620 }], [4, { ...roomGrid, w: 700, oy: 0.1 }]] },
    { id: 'gift', clip: 'room', from: ['gift-flower', 0, 0.0], beats: 4, line: '送她礼物，她有自己的喜好', cam: [[0, roomGrid]] },
    { id: 'clock', clip: 'room', from: ['gift-clock', 0, 0.0], beats: 4, line: '送她礼物，她有自己的喜好', cam: [[0, { ...roomGrid, w: 620 }], [4, { ...roomGrid, w: 680, oy: 0.1 }]] },
    { id: 'monster', clip: 'chat2', from: ['feed-monster', 0, -1.35], beats: 7, line: '困了？给她来罐魔爪', enter: 'x', cam: [[0, { z: 1.2, fx: 0.55, fy: 0.78 }], [3, { z: 1.2, fx: 0.55, fy: 0.78 }], [5.5, { el: 'meters', w: 860 }], [7, { el: 'meters', w: 880 }]], exit: 'sink' },
  ]),
  ...A(4, '她的日子', 2, [
    { id: 't4', type: 'title', num: '04', title: '她的日子', beats: 4 },
    { id: 'weather', clip: 'weather', from: ['search', 0, -0.2], beats: 4, line: '她知道你那儿的天气', enter: 'rise', cam: [[0, { z: 1.45, fx: 0.55, fy: 0.42 }], [6, { z: 1.55, fx: 0.55, fy: 0.45 }]] },
    { id: 'wardrobe', clip: 'wardrobe', from: ['open', 0, 0.3], beats: 3, line: '她的衣柜', enter: 'x', cam: [[0, { z: 1.0 }], [3, { z: 1.08, fx: 0.5, fy: 0.55 }]] },
    { id: 'o1', clip: 'wardrobe', from: ['on-snowcape', 0, -0.5], beats: 3, line: '冷了穿斗篷，热了换裙子', cam: [[0, room]] },
    { id: 'o2', clip: 'wardrobe', from: ['on-summer', 0, -0.5], beats: 3, line: '冷了穿斗篷，热了换裙子', cam: [[0, room]] },
    { id: 'o3', clip: 'wardrobe', from: ['on-tophat', 0, -0.5], beats: 3, line: '每天跟着天气，自己挑', cam: [[0, room]] },
    { id: 'o5', clip: 'wardrobe', from: ['on-cardigan', 0, -0.5], beats: 3, line: '每天跟着天气，自己挑', cam: [[0, room]] },
    { id: 'outfit-chat', clip: 'chat2', from: ['send', 0, -0.9, '降温'], beats: 5, line: '说一声降温了，她自己换上大衣', enter: 'x', cam: [[0, { z: 1.15, fx: 0.6, fy: 0.45 }], [6, { z: 1.25, fx: 0.62, fy: 0.42 }]] },
    { id: 'asleep', clip: 'asleep', from: 0.6, beats: 5, line: '到点了，她会自己去睡', enter: 'x', cursor: false, cam: [[0, { ...room, w: 760 }], [5, room]] },
    { id: 'grumpy', clip: 'asleep', from: ['pokes', 0, 0.0], beats: 6, line: '戳醒她？会有起床气', cam: [[0, room], [6, { ...room, w: 940 }]] },
    { id: 'memory', clip: 'memory', from: ['open', 0, 1.2], beats: 5, line: '你说过的话，她都记着', enter: 'x', cam: [[0, { z: 1.1, fx: 0.5, fy: 0.4 }], [6, { z: 1.35, fx: 0.48, fy: 0.36 }]], exit: 'sink' },
  ]),
  ...A(5, '不止一条', 3, [
    { id: 't5', type: 'title', num: '05', title: '不止一条', beats: 4 },
    { id: 'hatch2', clip: 'hatch', from: ['species', 0, 0.2], beats: 3, line: '再养一条，企鹅也行', enter: 'rise', cam: [[0, { z: 1.55, fx: 0.33, fy: 0.2 }]] },
    { id: 'born2', clip: 'hatch', from: ['born', 0, 0.55], beats: 3, line: '再养一条，企鹅也行', cam: [[0, { z: 1.4, fx: 0.5, fy: 0.45 }], [3, { z: 1.5, fx: 0.5, fy: 0.45 }]] },
    { id: 'g1', clip: 'group', from: ['send1', 0, -1.6], beats: 3, line: '拉个群，@ 谁谁就回你', cam: [[0, { z: 1.3, fx: 0.45, fy: 0.75 }]] },
    { id: 'g2', clip: 'group', from: ['bubble', 0, -0.5], beats: 4, line: '拉个群，@ 谁谁就回你', cam: [[0, { z: 1.4, fx: 0.42, fy: 0.62 }]] },
    { id: 'g3', clip: 'group', from: ['bubble', 2, -0.6], beats: 4, line: '她们还会互相拆台', cam: [[0, { z: 1.4, fx: 0.42, fy: 0.62 }]] },
    { id: 'g4', clip: 'group', from: ['bubble', 4, -0.5], beats: 3, line: '她们还会互相拆台', cam: [[0, { z: 1.4, fx: 0.42, fy: 0.62 }]] },
    { id: 'act1', clip: 'activity', from: ['menu', 0, 0.0], beats: 4, line: '让她自己去刷抖音', cam: [[0, { z: 1.25, fx: 0.4, fy: 0.75 }], [5, { z: 1.0 }]] },
    { id: 'act2', clip: 'activity', from: ['bubble', 0, -0.6], beats: 4, line: '边刷边跟你吐槽', cam: [[0, { z: 1.0 }], [4, { z: 1.15, fx: 0.55, fy: 0.5 }]] },
    { id: 'act3', clip: 'activity', from: ['bubble', 4, -0.6], beats: 4, line: '边刷边跟你吐槽', cam: [[0, { z: 1.15, fx: 0.55, fy: 0.55 }], [5, { z: 1.3, fx: 0.5, fy: 0.62 }]], exit: 'sink' },
  ]),
  ...A(6, '随时随地', 3, [
    { id: 't6', type: 'title', num: '06', title: '随时随地', beats: 4 },
    { id: 'tg1', clip: 'channels', from: ['pair', 0, 0.3], beats: 4, line: '连上 Telegram', enter: 'rise', cam: [[0, { z: 1.35, fx: 0.55, fy: 0.45 }]] },
    { id: 'tg2', clip: 'channels', from: ['tg-msg', 0, 0.0], beats: 4, line: '在外面，也能找到她', cam: [[0, { z: 1.35, fx: 0.35, fy: 0.72 }]] },
    { id: 'phone', clip: 'phone', from: ['tab-直播', 0, -0.5], beats: 6, line: '手机上也一样', enter: 'x', cam: [[0, { z: 1 }]] },
    { id: 'themes', clip: 'looks', from: ['theme-深色', 0, 0.75], beats: 4, line: '三种颜色，三种语言', enter: 'x', cam: [[0, { z: 1.0 }]] },
    { id: 'langs', clip: 'looks', from: ['lang-繁體中文', 0, 0.3], beats: 4, line: '三种颜色，三种语言', cam: [[0, { z: 1.0 }]] },
    { id: 'stats', clip: 'stats', from: ['range-30 天', 0, 0.2], beats: 4, line: '每天用了多少，一目了然', cam: [[0, { el: 'stats', w: 1250 }], [4, { el: 'stats', w: 1400 }]] },
    { id: 'desk', type: 'dock', window: 'contact', from: 0.2, beats: 5, line: '桌面版，双击就能用' },
    { id: 'contact', clip: 'contact', from: ['open', 0, 1.3], beats: 5, line: '有想法，直接找作者', cam: [[0, { z: 1.0 }], [3, { z: 1.12, fx: 0.55, fy: 0.45 }]], exit: 'sink' },
  ]),
  ...A(7, null, 0, [
    { id: 'end', type: 'end', beats: 12, tag: '一条住在你电脑里的 AI 小鱼', fine: '片中对话由模拟模型按剧本生成，仅作演示　·　<b>github.com/Eas00000n/OpenFish</b>', toWhite: 1.2 },
  ]),
]

/** The short cut: the best moments, same look, about 28 seconds. */
export const SHORT = [
  ...A(0, null, 0, [{ id: 'open', type: 'open', beats: 6 }]),
  ...A(1, null, 2, [
    { id: 'bubbles', clip: 'chat', from: ['send', 0, 0.7], beats: 5, line: '她一句一句地回你', enter: 'rise', cam: [[0, { z: 1.3, fx: 0.3, fy: 0.3 }], [5, { z: 1.6, fx: 0.3, fy: 0.29 }]] },
    { id: 'poke', clip: 'room', from: ['poke-head', 0, -0.6], beats: 5, line: '点她一下', enter: 'x', cam: [[0, room]] },
    { id: 'feed', clip: 'room', from: ['feed-rice', 0, 0.1], beats: 4, line: '喂她吃的', cam: [[0, roomGrid]] },
    { id: 'o1', clip: 'wardrobe', from: ['on-snowcape', 0, -0.5], beats: 3, line: '跟着天气换衣服', cam: [[0, room]] },
    { id: 'o2', clip: 'wardrobe', from: ['on-summer', 0, -0.5], beats: 3, line: '跟着天气换衣服', cam: [[0, room]] },
    { id: 'o3', clip: 'wardrobe', from: ['on-tophat', 0, -0.5], beats: 3, line: '跟着天气换衣服', cam: [[0, room]] },
    { id: 'grumpy', clip: 'asleep', from: ['pokes', 0, 0.0], beats: 5, line: '戳醒她？会有起床气', cam: [[0, room]] },
    { id: 'g', clip: 'group', from: ['bubble', 2, -0.6], beats: 4, line: '一群鱼，还会互相拆台', enter: 'x', cam: [[0, { z: 1.4, fx: 0.42, fy: 0.62 }]], exit: 'sink' },
  ]),
  ...A(2, null, 0, [
    { id: 'end', type: 'end', beats: 6, tag: '一条住在你电脑里的 AI 小鱼', fine: '片中对话由模拟模型按剧本生成，仅作演示', toWhite: 0.8 },
  ]),
]

/** The 90-second cut (no music, a few soft interface sounds): every idea once, nothing that repeats, no chapter cards. */
export const CUT90 = [
  ...A(0, null, 0, [{ id: 'open', type: 'open', beats: 5, tag: '一条住在你电脑里的 AI 小鱼' }]),
  ...A(1, null, 1, [
    { id: 'personality', clip: 'first', from: ['personality', 0, 0.4], beats: 4, line: '回答几个问题', enter: 'rise', cam: [[0, { z: 1.38, fx: 0.55, fy: 0.42 }]] },
    { id: 'hatch', clip: 'first', from: ['hatch', 0, 0.55], beats: 5, line: '她就孵出来了', cam: [[0, { z: 1.2, fx: 0.5, fy: 0.42 }], [5, { z: 1.45, fx: 0.5, fy: 0.45 }]] },
    { id: 'bubbles', clip: 'chat', from: ['send', 0, -0.4], beats: 6, line: '她一句一句地回你', cam: [[0, { z: 1.3, fx: 0.32, fy: 0.3 }], [6, { z: 1.6, fx: 0.3, fy: 0.29 }]] },
    { id: 'photo', clip: 'chat', from: ['photo-attached', 0, -0.2], beats: 5, line: '发张照片，她看得懂', cam: [[0, { z: 1.45, fx: 0.55, fy: 0.62 }], [5, { z: 1.5, fx: 0.4, fy: 0.62 }]] },
    { id: 'stickers', clip: 'chat2', from: ['stickers', 0, -0.2], beats: 9, line: '还会发表情包', cam: [[0, { z: 1.25, fx: 0.4, fy: 0.68 }], [9, { z: 1.35, fx: 0.38, fy: 0.6 }]] },
    { id: 'thought', clip: 'chat', from: ['think-open', 0, 0.1], beats: 4, line: '点开，看她在想什么', cam: [[0, { z: 1.5, fx: 0.33, fy: 0.55 }], [4, { z: 1.8, fx: 0.33, fy: 0.5 }]] },
    { id: 'proactive', clip: 'chat2', from: ['proactive', 0, -0.2], beats: 5, line: '你不说话，她也会来找你', cam: [[0, { z: 1.2, fx: 0.33, fy: 0.6 }], [5, { z: 1.35, fx: 0.33, fy: 0.7 }]], exit: 'sink' },
  ]),
  ...A(2, null, 2, [
    { id: 'room', clip: 'room-desk', from: 0.2, beats: 6, line: '她的房间，一直在动', enter: 'rise', cursor: false, cam: [[0, { z: 1 }], [1, { z: 1 }], [5.6, { el: 'room', w: 860, dx: 330, dy: 62 }]] },
    { id: 'poke', clip: 'room', from: ['poke-head', 0, -0.6], beats: 5, line: '点她一下', enter: 'x', cam: [[0, room]] },
    { id: 'feed', clip: 'room', from: ['feed-rice', 0, -0.2], beats: 5, line: '喂她，吃的会飞到嘴边', cam: [[0, roomGrid], [5, { ...roomGrid, w: 620 }]] },
    { id: 'outfit', clip: 'wardrobe', from: ['on-snowcape', 0, -0.6], beats: 5, line: '跟着天气换衣服', cam: [[0, room]] },
    { id: 'asleep', clip: 'asleep', from: 0.6, beats: 4, line: '到点了，她会自己去睡', enter: 'x', cursor: false, cam: [[0, { ...room, w: 760 }], [4, room]] },
    { id: 'grumpy', clip: 'asleep', from: ['pokes', 0, 0.0], beats: 6, line: '戳醒她？会有起床气', cam: [[0, room], [6, { ...room, w: 940 }]], exit: 'sink' },
  ]),
  ...A(3, null, 3, [
    { id: 'group', clip: 'group', from: ['bubble', 2, -0.6], beats: 6, line: '好几条鱼，还会互相拆台', enter: 'rise', cam: [[0, { z: 1.4, fx: 0.42, fy: 0.62 }]] },
    { id: 'act1', clip: 'activity', from: ['menu', 0, 0.0], beats: 3, line: '让她自己去刷抖音', cam: [[0, { z: 1.25, fx: 0.4, fy: 0.75 }], [3, { z: 1.05 }]] },
    { id: 'act2', clip: 'activity', from: ['bubble', 0, -0.6], beats: 6, line: '边刷边跟你吐槽', cam: [[0, { z: 1.0 }], [6, { z: 1.15, fx: 0.55, fy: 0.5 }]] },
    { id: 'tg', clip: 'channels', from: ['tg-msg', 0, 0.0], beats: 4, line: '在 Telegram 上也能找到她', cam: [[0, { z: 1.35, fx: 0.35, fy: 0.72 }]] },
    { id: 'phone', clip: 'phone', from: ['tab-直播', 0, -0.5], beats: 4, line: '手机上也一样', enter: 'x', cam: [[0, { z: 1 }]], exit: 'sink' },
  ]),
  ...A(4, null, 0, [
    { id: 'end', type: 'end', beats: 7, tag: '一条住在你电脑里的 AI 小鱼', fine: '片中对话由模拟模型按剧本生成，仅作演示　·　<b>github.com/Eas00000n/OpenFish</b>', toWhite: 0.8 },
  ]),
]
