// Area "rooms", owned by the rooms builder. Keys are the exact zh-CN strings passed to t().
// English: casual and short; plural: { one: '{n} reply', other: '{n} replies' }. zh-TW: Taiwan wording (see ../glossary.md).
import type { AreaDict } from '../index.ts'

export default {
  en: {
    '{name} 加入了群聊': '{name} joined the group',
    '{name} 离开了群聊': '{name} left the group',
    '{name} 已经不在了，自动退出了群聊': "{name} isn't around any more and left the group",
    '{name} 没能回复：{reason}': "{name} couldn't reply: {reason}",
    '{name} 还没孵出来，不能进群': "{name} hasn't hatched yet and can't join a group",
    '、': ', ',
    '「闲聊」只能是关、少、正常': 'Chatter can only be off, low or normal',
    '一个群最多 {n} 条鱼': 'A group can have at most {n} pets',
    '图片': 'Picture',
    '没有这个群': "This group doesn't exist",
    '没有这条鱼：{id}': 'No such pet: {id}',
    '消息是空的': 'The message is empty',
    '群名不能是空的': "The group name can't be empty",
    '群聊建好了：{names}': 'Group created: {names}',
    '群里至少要有一条鱼': 'A group needs at least one pet',
    '表情包': 'Sticker',
    '主人': 'you',
  },
  'zh-TW': {
    '{name} 加入了群聊': '{name} 加入了群組',
    '{name} 离开了群聊': '{name} 離開了群組',
    '{name} 已经不在了，自动退出了群聊': '{name} 已經不在了，自動退出了群組',
    '{name} 没能回复：{reason}': '{name} 沒能回覆：{reason}',
    '{name} 还没孵出来，不能进群': '{name} 還沒孵出來，不能加入群組',
    '、': '、',
    '「闲聊」只能是关、少、正常': '「閒聊」只能是關、少、正常',
    '一个群最多 {n} 条鱼': '一個群組最多 {n} 條魚',
    '图片': '圖片',
    '没有这个群': '沒有這個群組',
    '没有这条鱼：{id}': '沒有這條魚：{id}',
    '消息是空的': '訊息是空的',
    '群名不能是空的': '群組名稱不能是空的',
    '群聊建好了：{names}': '群組建好了：{names}',
    '群里至少要有一条鱼': '群組裡至少要有一條魚',
    '表情包': '貼圖',
    '主人': '主人',
  },
} satisfies AreaDict
