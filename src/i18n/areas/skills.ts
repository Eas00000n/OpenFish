// Area "skills", owned by the skills builder. Keys are the exact zh-CN strings passed to t().
// English: casual and short; plural: { one: '{n} reply', other: '{n} replies' }. zh-TW: Taiwan wording (see ../glossary.md).
import type { AreaDict } from '../index.ts'

export default {
  en: {
    "这个文件夹是个快捷方式（链接），为了安全不读它，请放一个真正的文件夹进来": "This folder is a shortcut (link). For safety it isn't read; put a real folder here instead",
    "文件夹里没有 SKILL.md": "There's no SKILL.md in this folder",
    "SKILL.md 读不出来：要是 UTF-8 文字，不超过 {kb}KB": "Can't read SKILL.md: it must be UTF-8 text, at most {kb}KB",
    "SKILL.md 开头要有 --- 包起来的 name 和 description": "SKILL.md must start with name and description between --- lines",
    "名字「{name}」不行：只能用字母、数字、- 和 _，最多 48 个字": "The name \"{name}\" won't work: use only letters, digits, - and _, at most 48 characters",
    "SKILL.md 里缺一行 description，写一句话说明这个技能是干什么的": "SKILL.md is missing a description line; add one sentence saying what this skill is for",
    "和别的技能重名了，改一下 SKILL.md 里的 name": "Another skill has the same name; change the name in SKILL.md",
    "这个文件不在技能文件夹里": "That file isn't inside the skill folder",
    "{file} 读不出来：只读 UTF-8 文字，不超过 {kb}KB": "Can't read {file}: only UTF-8 text, at most {kb}KB",
    "没有叫「{name}」的技能。有的是：{names}": "There's no skill called \"{name}\". These exist: {names}",
    "技能「{name}」坏了：{error}": "The skill \"{name}\" is broken: {error}",
    "技能「{name}」被主人在设置里关掉了": "The skill \"{name}\" was turned off by your owner in Settings",
    "这个技能里还有这些文件（用 use_skill 加 file 打开）：": "This skill also has these files (open one with use_skill and file):",
    "没有「{file}」这个文件，先看看目录：": "There's no file \"{file}\". Here's the contents first:",
    "没有叫「{name}」的技能": "There's no skill called \"{name}\"",
    "# 你的技能（说明书，平时不用看，要用时用 use_skill 打开）": "# Your skills (manuals; no need to read them normally, open one with use_skill when needed)",
    "别人问起你自己的事（你是什么、怎么改设置、脑容量也就是上下文长度、记忆、头像、模型和 key、语言、手机怎么连、刷抖音、养几条鱼和群聊、出问题了怎么办），先用 use_skill 打开 openfish-help 查准了再用自己的话说，别瞎猜，也别叫人去问主人。能帮着改的设置用 change_setting，改之前对方会看到确认卡片。": "When someone asks about you yourself (what you are, how to change settings, your memory span, i.e. the context length, memory, avatar, model and key, language, connecting a phone, scrolling Douyin, keeping several fish and group chats, what to do when something goes wrong), first open openfish-help with use_skill, check the facts, then say it in your own words. Don't guess, and don't tell people to ask your owner. For settings you can change, use change_setting; the other person sees a confirmation card first.",
  },
  'zh-TW': {
    "这个文件夹是个快捷方式（链接），为了安全不读它，请放一个真正的文件夹进来": "這個資料夾是個快捷方式（連結），為了安全不讀它，請放一個真正的資料夾進來",
    "文件夹里没有 SKILL.md": "資料夾裡沒有 SKILL.md",
    "SKILL.md 读不出来：要是 UTF-8 文字，不超过 {kb}KB": "SKILL.md 讀不出來：要是 UTF-8 文字，不超過 {kb}KB",
    "SKILL.md 开头要有 --- 包起来的 name 和 description": "SKILL.md 開頭要有 --- 包起來的 name 和 description",
    "名字「{name}」不行：只能用字母、数字、- 和 _，最多 48 个字": "名字「{name}」不行：只能用字母、數字、- 和 _，最多 48 個字",
    "SKILL.md 里缺一行 description，写一句话说明这个技能是干什么的": "SKILL.md 裡缺一行 description，寫一句話說明這個技能是幹什麼的",
    "和别的技能重名了，改一下 SKILL.md 里的 name": "和別的技能重名了，改一下 SKILL.md 裡的 name",
    "这个文件不在技能文件夹里": "這個檔案不在技能資料夾裡",
    "{file} 读不出来：只读 UTF-8 文字，不超过 {kb}KB": "{file} 讀不出來：只讀 UTF-8 文字，不超過 {kb}KB",
    "没有叫「{name}」的技能。有的是：{names}": "沒有叫「{name}」的技能。有的是：{names}",
    "技能「{name}」坏了：{error}": "技能「{name}」壞了：{error}",
    "技能「{name}」被主人在设置里关掉了": "技能「{name}」被主人在設定裡關掉了",
    "这个技能里还有这些文件（用 use_skill 加 file 打开）：": "這個技能裡還有這些檔案（用 use_skill 加 file 開啟）：",
    "没有「{file}」这个文件，先看看目录：": "沒有「{file}」這個檔案，先看看目錄：",
    "没有叫「{name}」的技能": "沒有叫「{name}」的技能",
    "# 你的技能（说明书，平时不用看，要用时用 use_skill 打开）": "# 你的技能（說明書，平時不用看，要用時用 use_skill 開啟）",
    "别人问起你自己的事（你是什么、怎么改设置、脑容量也就是上下文长度、记忆、头像、模型和 key、语言、手机怎么连、刷抖音、养几条鱼和群聊、出问题了怎么办），先用 use_skill 打开 openfish-help 查准了再用自己的话说，别瞎猜，也别叫人去问主人。能帮着改的设置用 change_setting，改之前对方会看到确认卡片。": "別人問起你自己的事（你是什麼、怎麼改設定、腦容量也就是上下文長度、記憶、頭像、模型和 key、語言、手機怎麼連、刷抖音、養幾條魚和群聊、出問題了怎麼辦），先用 use_skill 開啟 openfish-help 查準了再用自己的話說，別瞎猜，也別叫人去問主人。能幫著改的設定用 change_setting，改之前對方會看到確認卡片。",
  },
} satisfies AreaDict
