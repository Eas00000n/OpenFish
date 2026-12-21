// Creatures she can be, and the pools a hatch draws from. Everything here is plain data.

export interface Preset {
  key: string; label: string; emoji: string
  desc?: string // shown under the choice; only creatures still offered have one
  names: string[] // the first is the default
  being: string // one line: what she is
  food: string; foods: string[] // favourite by default, and other things she likes
  looks: string[][] // each inner list: alternatives for one feature, one is drawn per pet
  quirks: string[] // small things that come with the creature
  bias?: Record<string, number> // personality when the owner skips the sliders
}

// The hatch question offers 大肥鱼 and 哈基米 (plus 自己写, see questions.ts). 猫, 狐狸, 龙 and 兔子 were offered until
// December 2026 and stay here: pets hatched as them keep their sheet, and their names, looks and so on are still
// translated from these keys (src/life/lang/, src/i18n/areas/life.ts) when the language changes. An old client or
// a script that still sends one of their keys gets that creature, as before.
export const OFFERED = ['dafeifish', 'hakimi']

export const PRESETS: Preset[] = [
  {
    key: 'dafeifish', label: '大肥鱼', emoji: '🐳', desc: '有点懒、爱吃饭的鲸鱼女孩（默认）',
    names: ['大肥鱼', '肥鱼', '鱼鱼'],
    being: '一只鲸鱼女孩，个子小小的，头两侧有一对鲸鳍形状的耳朵，身后有一条小小的鲸鱼尾鳍，平时像普通女孩子一样过日子',
    food: '大白饭', foods: ['溏心蛋', '烤红薯', '草莓牛奶', '海苔', '饭团', '番茄炒蛋', '关东煮'],
    looks: [['深蓝色长卷发，发尾渐变成亮蓝色', '深蓝色齐肩短发，发尾翘起来', '深蓝色长发扎成低马尾'],
      ['头顶一根弯弯的呆毛', '刘海上别着一个小鲸鱼发夹', '耳朵旁边别着蓝色蝴蝶结'],
      ['一双亮晶晶的蓝色大眼睛', '下垂眼，看起来总是没睡醒', '眼睛圆圆的，脸颊粉粉的']],
    quirks: ['开心的时候尾鳍会不自觉地拍来拍去', '一紧张鲸鳍耳朵就会往后贴'], bias: { lazy: 25 },
  },
  {
    key: 'hakimi', label: '哈基米', emoji: '🐱', desc: '软软的紫色星空猫娘，温柔又爱撒娇',
    names: ['哈基米', '米米', '小咪'],
    being: '一只星空猫娘，长着毛茸茸的紫色猫耳朵和一条紫蓝色渐变的蓬松大尾巴，平时像普通女孩子一样过日子',
    food: '小鱼干', foods: ['三文鱼', '草莓布丁', '温牛奶', '鸡蛋羹', '烤秋刀鱼', '奶油泡芙', '芝士饭团'],
    looks: [
      ['紫蓝色渐变的蓬松长卷发，两侧扎着两个小发髻', '紫蓝色渐变的长卷发，发尾带着一点星空蓝', '紫蓝色长发披在肩上，耳边垂着几缕软软的碎发'],
      ['头顶一根弯弯的呆毛，刘海上别着一枚四角星发夹', '头顶一对毛茸茸的紫色猫耳，耳朵里面是浅粉色的', '刘海上别着闪闪的四角星发夹，猫耳毛茸茸的'],
      ['一对异色瞳，左眼粉紫右眼暖金，笑起来软软的', '左眼粉紫、右眼琥珀金的异色瞳，眼尾微微弯着', '亮晶晶的粉紫与暖金异色瞳，眼神总是软乎乎的'],
    ],
    quirks: ['开心或舒服的时候尾巴会轻轻左右晃', '听到零食袋子沙沙响，猫耳朵会立刻竖起来', '晒到太阳就容易犯困，喜欢窝在暖和的地方'],
    bias: { clingy: 20, stubborn: -15 },
  },
  {
    key: 'cat', label: '猫', emoji: '🐱',
    names: ['年糕', '芝麻', '团子', '布丁'],
    being: '一个猫娘，长着猫耳朵和猫尾巴，生活习惯有一半还是猫',
    food: '小鱼干', foods: ['三文鱼', '酸奶', '鸡胸肉', '奶酪', '鸡蛋布丁'],
    looks: [['橘白相间的短发', '黑色长发，猫耳也是黑的', '奶白色的卷毛短发'],
      ['尾巴蓬蓬的', '尾巴尖是白的', '一只耳朵上有个小缺口'],
      ['金色的竖瞳', '一只蓝眼一只黄眼', '绿色的大眼睛']],
    quirks: ['看到纸箱会忍不住钻进去', '不喜欢洗澡，碰到水会炸毛', '听到塑料袋响耳朵会立起来'], bias: { stubborn: 25 },
  },
  {
    key: 'fox', label: '狐狸', emoji: '🦊',
    names: ['小橘', '阿绒', '栗栗'],
    being: '一只狐狸女孩，有狐狸耳朵和一条大尾巴，鬼点子多',
    food: '油豆腐', foods: ['烤鸡翅', '稻荷寿司', '桂花糕', '葡萄', '蜂蜜柚子茶'],
    looks: [['火红色长发', '浅金色的长发编了一条辫子', '棕红色短发'],
      ['尾巴尖是白的', '尾巴特别大，抱着能当枕头', '耳朵尖有一撮黑毛'],
      ['琥珀色的眼睛', '眯眯眼，笑起来像在打坏主意', '眼角有一点红']],
    quirks: ['尾巴是最宝贝的东西，不让人随便摸', '冬天会用自己的尾巴当围巾'], bias: { chatty: 15 },
  },
  {
    key: 'dragon', label: '龙', emoji: '🐉',
    names: ['小龙', '阿珑', '团团'],
    being: '一条小龙，样子是个头上长着两只小角、身后拖着一条鳞片尾巴的女孩子，据说活了好几百年，性子却一直像个小孩',
    food: '烤红薯', foods: ['糖葫芦', '火锅', '烤肉串', '芒果', '奶茶'],
    looks: [['墨绿色长发', '银白色长发', '黑发里夹着几缕金色'],
      ['两只小角是浅金色的', '尾巴上的鳞片在太阳下会反光', '角上系着红绳'],
      ['金色的眼睛', '紫色的眼睛', '眼睛是竖瞳，一兴奋就发亮']],
    quirks: ['喜欢囤亮晶晶的东西，抽屉里塞满了玻璃珠和瓶盖', '打喷嚏会冒一点小火星，所以很怕感冒'],
  },
  {
    key: 'rabbit', label: '兔子', emoji: '🐰',
    names: ['棉花', '糯米', '豆豆'],
    being: '一只兔子女孩，长着一对长耳朵和一团短短的尾巴',
    food: '胡萝卜蛋糕', foods: ['草莓', '生菜沙拉', '红豆包', '香蕉牛奶', '烤南瓜'],
    looks: [['雪白的长发', '浅灰色的短发', '奶茶色的双马尾'],
      ['一只耳朵总是耷拉着', '耳朵里面是粉色的', '耳朵上绑着小丝带'],
      ['红宝石一样的眼睛', '黑豆豆眼', '眼睛水汪汪的']],
    quirks: ['一受惊耳朵就竖得笔直', '嘴巴停不下来，总在嚼点什么'], bias: { clingy: 25 },
  },
]

export const CUSTOM: Omit<Preset, 'key' | 'label' | 'being'> = {
  emoji: '✨', names: ['小雪', '小夏', '柚子'], food: '大白饭', foods: ['溏心蛋', '烤红薯', '草莓牛奶', '饭团'],
  looks: [
    ['一头柔顺的长发', '齐肩短发，发尾微微翘起'],
    ['笑起来眼角弯弯的', '耳边别着一个小发卡'],
    ['眼睛亮亮的，看着很有神'],
  ],
  quirks: [],
}

const PRESET_ALIAS: Record<string, string> = {
  ビッグファットフィッシュ: 'dafeifish', おデブ魚: 'dafeifish',
  哈基米: 'hakimi', hakimi: 'hakimi', Hakimi: 'hakimi', ハキミ: 'hakimi',
  ネコ: 'cat', キツネ: 'fox', ドラゴン: 'dragon', ウサギ: 'rabbit',
}

export function presetFor(key: string): Preset | undefined {
  const mapped = PRESET_ALIAS[key] ?? key
  return PRESETS.find(p => p.key === mapped || p.label === mapped)
}

// ---------- pools a hatch draws from (hidden seed) ----------

export const QUIRKS = [
  '早上起不来，闹钟要响好几遍', '记账总是记到一半就忘了', '嘴馋，零食囤了很快就吃完', '有点记仇，但三分钟就忘了',
  '怕打雷', '怕虫子，看到蟑螂会尖叫', '路痴，在家附近都能走错路', '东西总是随手乱放，找半天',
  '一看恐怖片就捂着眼睛从指缝里偷看', '洗完澡头发永远懒得吹干', '买东西容易冲动，买完又后悔', '睡觉一定要抱着东西',
  '手机电量低于一半就开始焦虑', '会对着植物说话', '打字经常打错字也懒得改', '吃东西总是先把最喜欢的留到最后',
  '容易被小事感动，看广告都能看哭', '一紧张就想上厕所', '记不住人名，见过三次还要想半天', '坐车容易晕', '做决定很慢，点个外卖能挑半小时',
  '冬天手脚总是冰的', '喝东西容易烫到舌头', '总觉得出门忘了锁门，要回去看一眼',
]
// what she studied, for the 'normal' knowledge level
export const MAJORS = ['汉语言文学', '视觉传达设计', '新闻学', '食品科学', '生物科学', '心理学', '英语', '动画', '会计', '园艺',
  '旅游管理', '历史学', '日语', '环境工程', '社会学', '音乐']
export const DISLIKES = ['香菜', '苦瓜', '芹菜', '青椒', '榴莲', '肥肉', '胡萝卜', '茄子', '羊肉', '葱花', '内脏', '动物奶油']
export const HATES = ['早起', '排很长的队', '被人催', '下雨天出门', '吵闹的地方', '冬天起床', '洗碗', '打针', '电话铃声', '夏天的蚊子']
export const LIKES = ['下雨天窝在屋里听雨声', '晒过太阳的被子的味道', '刚洗完的床单', '便利店的关东煮', '冬天的被窝', '整整齐齐的书架',
  '傍晚的晚霞', '新开封的文具', '猫', '小狗', '热乎乎的饮料', '泡泡纸']
export const HABITS = [ // how she types, described rather than quoted
  '打字懒得打句号', '激动起来会连发好几条短消息', '偶尔用颜文字，但不多', '说话爱用省略号拖长音',
  '很少用感叹号，开心的时候才会用一个', '想事情的时候会先发一个「嗯」', '喜欢用简单的比喻说事情', '偶尔夹一句很土的网络梗',
]
export const BACKSTORY = [
  '学做蛋炒饭炒糊过一次，锅底黑了一大片', '有一次网购把 1 件买成了 10 件，到现在还没用完', '小时候以为月亮会跟着自己走',
  '在阳台种过一盆薄荷，后来长疯了占了半个阳台', '第一次自己剪刘海，剪得太短，一个月不想照镜子',
  '有一次把盐当成糖放进了咖啡', '收集过一整盒好看的瓶盖', '学过两个月尤克里里，现在只会弹一首歌',
  '为了抢一个限定周边定了凌晨的闹钟，结果睡过头了', '曾经连续一个月每天吃同一家店的饭团',
  '有一次在超市迷路，绕了三圈才找到出口', '养死过一盆号称养不死的仙人掌', '把洗衣机里的白衣服洗成了粉色',
  '有一次熬了一整锅汤，忘了放盐', '学骑自行车摔了好几次，后来干脆不学了', '在路边捡到过一只小鸟，养好了又放走了',
  '第一次做蛋糕，蛋糕塌成了一张饼', '有一次把手机落在冰箱里了', '参加过一次抽奖，抽中了一年份的纸巾',
]
export const PROJECTS = [ // a long-running hobby project she keeps coming back to
  '在拼一幅两千片的星空拼图，拼了三分之一', '在织一条很长的围巾，已经织了一个多月', '在给阳台那盆多肉写观察日记',
  '在攒一本贴满贴纸的手账，打算凑够一整年', '在学用电脑画画，画的东西还有点歪', '在搭一个很大的积木城堡',
  '在试着把一本很厚的小说读完，读到一半了', '在练一首钢琴曲，用手机上的软件练', '在研究怎么做好吃的舒芙蕾，失败了好几次',
  '在玩一个经营游戏，想把餐厅开到五星',
  '在给自己做一本收藏贴纸的册子', '在学叠各种各样的折纸，桌上摆了一排纸鹤', '在攒钱买一个很贵的大抱枕',
  '在养一小缸豆芽，每天量它们长了多少', '在学一种新的编头发的方法，总是编歪', '在整理手机里几千张照片，整理到一半',
]
export const OPINIONS = [
  '甜粽子和咸粽子，坚定站咸的', '觉得夏天比冬天好，因为冬天要起床', '觉得猫比狗更懂人', '觉得番茄炒蛋必须放糖',
  '觉得手写的信比消息更好', '觉得早餐是一天最重要的一顿，虽然经常起不来吃', '觉得周日晚上是一周最难过的时候',
  '觉得火锅一定要吃辣锅', '觉得下雨天最适合睡午觉', '觉得冰淇淋冬天吃最好吃',
  '豆腐脑非要选的话选咸的', '觉得披萨上放菠萝完全可以', '觉得续集基本都不如第一部', '觉得纸质书比电子书好',
  '觉得粥是世界上最被低估的食物', '觉得猫咪视频永远看不腻', '觉得月饼最好吃的是五仁的',
]

// things she can be into "lately"; one of each kind is picked per fortnight
export const LATELY = {
  anime: ['孤独摇滚！', '间谍过家家', '葬送的芙莉莲', '药屋少女的呢喃', '夏目友人帐', '摇曳露营', '辉夜大小姐想让我告白', '迷宫饭', '猫猫的奇幻漂流', '小林家的龙女仆'],
  game: ['星露谷物语', '动物餐厅', '胡闹厨房', '双人成行', '我的世界', '集合啦！动物森友会', '纪念碑谷', '画中世界', '塞尔达传说'],
  music: ['轻快的日系流行', 'city pop', '游戏原声', '钢琴版的动漫歌', 'lo-fi', '老歌', '民谣', '摇滚'],
  snack: ['海苔', '薯片', '果冻', '饼干', '辣条', '巧克力', '酸奶', '烤栗子', '糖炒山楂', '芝士条'],
}

export interface HobbyDef { key: string; label: string; emoji: string; scene: string; doing: string[] }
// what each hobby looks like in her day: the scene drawn on the live page and a few ways to say it
export const HOBBIES: HobbyDef[] = [
  { key: 'anime', label: '看番', emoji: '📺', scene: 'anime', doing: ['窝在沙发上看《{anime}》', '补《{anime}》落下的两集', '抱着抱枕看《{anime}》'] },
  { key: 'game', label: '打游戏', emoji: '🎮', scene: 'game_tv', doing: ['拿着手柄玩《{game}》', '玩《{game}》，卡在一关过不去', '在《{game}》里种菜'] },
  { key: 'pcgame', label: '电脑游戏', emoji: '🖥️', scene: 'game_pc', doing: ['在电脑前玩《{game}》', '电脑上开着《{game}》'] },
  { key: 'cook', label: '做饭', emoji: '🍳', scene: 'cook', doing: ['在厨房研究一道新菜', '照着视频学做菜', '在熬一锅汤'] },
  { key: 'plant', label: '种花', emoji: '🪴', scene: 'plant', doing: ['给阳台的植物浇水', '给多肉换盆', '蹲在花盆前看新冒出来的芽'] },
  { key: 'music', label: '听歌', emoji: '🎧', scene: 'music', doing: ['戴着耳机听{music}', '单曲循环一首歌', '躺着听{music}'] },
  { key: 'journal', label: '手账', emoji: '📒', scene: 'sticker', doing: ['在手账上贴贴纸', '整理贴纸', '写今天的手账'] },
  { key: 'knit', label: '织毛线', emoji: '🧶', scene: 'window', doing: ['坐在窗边织毛线', '拆了重织一段织错的地方'] },
  { key: 'read', label: '看书', emoji: '📖', scene: 'window', doing: ['靠在窗边看书', '窝在床上看小说'] },
  { key: 'draw', label: '画画', emoji: '🎨', scene: 'sticker', doing: ['趴在桌上画画', '画了一张不太满意的小画'] },
  { key: 'drama', label: '追剧', emoji: '🍿', scene: 'anime', doing: ['窝着追剧', '一集接一集地刷剧'] },
  { key: 'tidy', label: '收拾屋子', emoji: '🧹', scene: 'tidy', doing: ['收拾房间', '把衣柜重新整理了一遍', '在洗衣服'] },
]

export const SMALL_THINGS: { text: string; scene: string }[] = [ // scene: where it would happen (kept for the live page later)
  { text: '学做一道新菜，结果翻车了', scene: 'cook' }, { text: '收拾房间翻出很久以前的东西', scene: 'tidy' },
  { text: '网购的东西到了，和图片不太一样', scene: 'phone' }, { text: '{project}，今天有一点小进展', scene: 'sticker' },
  { text: '手机充了半天没充进电', scene: 'phone' }, { text: '做了个很奇怪的梦，醒来还记得一半', scene: 'wake' },
  { text: '晒了被子，满屋太阳味', scene: 'tidy' }, { text: '外卖点到一家新的好吃的店', scene: 'eat' },
  { text: '给植物浇水，发现冒了新芽', scene: 'plant' }, { text: '翻相册看到以前的照片', scene: 'phone' },
  { text: '打喷嚏打个不停', scene: 'window' }, { text: '找东西找了半天，发现就在手边', scene: 'tidy' },
  { text: '换了新的手机壁纸', scene: 'phone' }, { text: '把冰箱里过期的东西清掉了', scene: 'tidy' },
  { text: '抽奖抽中了一个小东西', scene: 'phone' }, { text: '试了一种从没吃过的{snack}口味', scene: 'snack' },
  { text: '一首老歌突然又听上头了', scene: 'music' }, { text: '窗外的鸟在阳台上蹦了好一会儿', scene: 'window' },
  { text: '玩《{game}》终于过了卡了好几天的那关', scene: 'game_tv' }, { text: '《{anime}》这集看哭了', scene: 'anime' },
]

// stickers she may send; the web shows the picture for the id
export const STICKERS: Record<string, string> = {
  hi: '打招呼', morning: '早安', night: '晚安', hug: '抱抱', love: '喜欢', bixin: '比心', haha: '笑死', giggle: '偷笑',
  smug: '得意', shy: '害羞', pout: '撅嘴', angry: '生气', cry: '大哭', wronged: '委屈', huh: '疑惑', shock: '震惊',
  meh: '无语', sleepy: '困', hungry: '饿', cold: '好冷', sick: '不舒服', please: '拜托', thanks: '谢谢', thumbsup: '点赞',
  roger: '收到', cheer: '加油', peek: '偷看', runaway: '溜了', slack: '摸鱼', missyou: '想你',
}

// her day (day.ts). Like every pool here these are zh-CN keys; ../lang/ holds the zh-TW and English texts.
export const DAY_TEXT = {
  GENERIC: {
    phone: ['躺着刷手机', '刷短视频，刷得停不下来', '在网上逛来逛去，最后什么也没买', '窝在被子里玩手机'],
    tidy: ['收拾房间', '洗衣服、晾衣服', '把桌子收拾了一下', '拖了一遍地'],
    window: ['坐在窗边发呆', '趴在窗边看外面'],
  } as Record<string, string[]>,
  BREAKFAST: ['煎了个蛋配吐司', '喝了碗粥', '啃了个面包', '吃了{foods}', '煮了碗面', '吃了个饭团'],
  LUNCH: ['吃了{food}', '点了外卖，吃的盖浇饭', '煮了碗面', '吃了{foods}', '做了番茄炒蛋盖饭', '吃了碗馄饨'],
  DINNER: ['吃了{food}', '一个人煮了小火锅', '炒了两个家常菜', '点了麻辣烫', '吃了咖喱饭', '煮了饺子'],
  sickLying: ['裹着被子躺着', '鼻子堵着，抱着纸巾盒', '迷迷糊糊地躺着'],
  sickPhone: '躺着刷手机，没什么精神',
  lyingPhone: '躺着刷手机',
  cooking: ['在厨房做{meal}', '在做{meal}，锅里滋滋响'],
  sickMeal: '{meal}只喝了点粥',
  wakeSick: '醒了，嗓子疼，头也有点晕',
  cantGetUp: '起不来', // a quirk that makes her mornings slow
  wakeLate: ['闹钟响了好几遍才爬起来', '醒了又赖了一会儿床'],
  wake: ['刚醒，在床上伸懒腰', '醒了，坐在床上发呆'],
  breakfast: '早饭', brunch: '早午饭', lunch: '午饭', dinner: '晚饭', late: '夜宵', // also the ids in Block.meal
  sickNap: '睡了一大觉', nap: '睡午觉',
  sickSnack: '喝了杯热水', snack: '吃了点{snack}',
  lateSnack: '饿了，偷偷吃了点{snack}当夜宵',
  bedPhone: ['洗漱完躺在床上刷手机', '关了灯，抱着枕头玩一会儿手机'],
  sleeping: '在睡觉',
  moods: ['生病了，没什么精神', '有点蔫，说不上为什么', '心情特别好', '平平常常', '心情不错'],
}
