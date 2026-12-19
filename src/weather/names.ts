// i18n-prompts: lookup tables for the place search (characters and city names sent to the geocoder), never shown as text
// The geocoder (open-meteo, GeoNames data) matches names exactly and knows them mostly in simplified Chinese, and some
// big cities only by their English name. These small tables let 臺北、台北、廣州、紐約 find their city.

// traditional -> simplified, the characters that occur in place names
const PAIRS =
  '臺台灣湾廣广東东門门鄉乡縣县區区島岛華华國国蘭兰羅罗爾尔灘滩陽阳陰阴漢汉澤泽濟济遼辽寧宁雲云貴贵慶庆長长鳳凤龍龙興兴豐丰歐欧亞亚蘇苏維维納纳馬马聖圣倫伦紐纽約约舊旧費费頓顿鹽盐濱滨齊齐鄭郑鎮镇開开莊庄橋桥嶺岭陝陕雞鸡黃黄圖图魯鲁遠远連连達达邊边關关嶼屿萊莱塢坞傑杰喬乔貝贝勞劳會会葉叶臨临張张剛刚蕪芜銅铜錫锡揚扬楊杨紹绍溫温麗丽漁渔鐵铁撫抚營营綏绥濰潍滄沧賓宾寶宝戶户隨随灤滦衛卫駐驻畢毕師师聶聂蓮莲壢坜園园義义蘆芦頭头線线萬万澗涧濤涛壩坝淵渊湯汤韓韩爾尔奧奥瑪玛薩萨諾诺塞塞羅罗哈哈薩萨蒂蒂麥麦愛爱彌弥埃埃爾尔羅罗馬马盧卢烏乌魯鲁斯斯堡堡廈厦門门閩闽贛赣滬沪蘇苏淮淮澳澳漳漳漢汉鄂鄂湘湘桂桂瓊琼滇滇黔黔蜀蜀隴陇疆疆藏藏遜逊倉仓崙仑嘉嘉義义樂乐兒儿蘭兰幣币灣湾黎黎場场墾垦鎮镇鄰邻灣湾鷺鹭閣阁瀋沈陽阳錦锦齡龄郵邮鄲郸邯邯滕滕棗枣聊聊濟济萊莱營营溝沟壽寿濘泞潯浔歙歙睢睢潁颍鄱鄱餘余姚姚舟舟麟麟淄淄鞏巩襄襄樊樊漯漯衢衢麓麓峽峡潼潼渭渭蘊蕴緬缅甸甸寮寮柬柬埔埔紐纽蘭兰亞亚該该倫伦遜逊奈奈'

const T2S = new Map<string, string>()
const S2T = new Map<string, string>()
for (let i = 0; i + 1 < PAIRS.length; i += 2) {
  const tr = PAIRS[i], s = PAIRS[i + 1]
  if (tr === s) continue
  if (!T2S.has(tr)) T2S.set(tr, s)
  // Taiwan writes 台 for 臺 and 沈 stays 沈 in most names: keep those as they are when showing names in zh-TW
  if (!S2T.has(s) && s !== '台' && s !== '沈') S2T.set(s, tr)
}

export const simpOf = (s: string) => [...s].map((c) => T2S.get(c) ?? c).join('')
export const tradOf = (s: string) => [...s].map((c) => S2T.get(c) ?? c).join('')

/** Simplified Chinese name (without 市) -> the English name the geocoder knows. */
export const CITY_ALIAS: Record<string, string> = {
  台北: 'Taipei', 新北: 'New Taipei', 台中: 'Taichung', 台南: 'Tainan', 高雄: 'Kaohsiung', 新竹: 'Hsinchu', 桃园: 'Taoyuan', 基隆: 'Keelung',
  嘉义: 'Chiayi', 花莲: 'Hualien', 台东: 'Taitung', 宜兰: 'Yilan', 屏东: 'Pingtung', 彰化: 'Changhua', 苗栗: 'Miaoli', 南投: 'Nantou', 云林: 'Yunlin',
  香港: 'Hong Kong', 澳门: 'Macau', 九龙: 'Kowloon',
  纽约: 'New York', 洛杉矶: 'Los Angeles', 旧金山: 'San Francisco', 西雅图: 'Seattle', 芝加哥: 'Chicago', 波士顿: 'Boston', 华盛顿: 'Washington',
  休斯顿: 'Houston', 拉斯维加斯: 'Las Vegas', 圣地亚哥: 'San Diego', 费城: 'Philadelphia', 迈阿密: 'Miami', 亚特兰大: 'Atlanta', 达拉斯: 'Dallas',
  温哥华: 'Vancouver', 多伦多: 'Toronto', 蒙特利尔: 'Montreal', 卡尔加里: 'Calgary',
  伦敦: 'London', 巴黎: 'Paris', 柏林: 'Berlin', 慕尼黑: 'Munich', 法兰克福: 'Frankfurt', 罗马: 'Rome', 米兰: 'Milan', 马德里: 'Madrid',
  巴塞罗那: 'Barcelona', 阿姆斯特丹: 'Amsterdam', 布鲁塞尔: 'Brussels', 维也纳: 'Vienna', 苏黎世: 'Zurich', 日内瓦: 'Geneva', 莫斯科: 'Moscow',
  圣彼得堡: 'Saint Petersburg', 斯德哥尔摩: 'Stockholm', 哥本哈根: 'Copenhagen', 奥斯陆: 'Oslo', 赫尔辛基: 'Helsinki', 都柏林: 'Dublin',
  爱丁堡: 'Edinburgh', 曼彻斯特: 'Manchester', 布拉格: 'Prague', 华沙: 'Warsaw', 里斯本: 'Lisbon', 雅典: 'Athens', 伊斯坦布尔: 'Istanbul',
  东京: 'Tokyo', 大阪: 'Osaka', 京都: 'Kyoto', 名古屋: 'Nagoya', 札幌: 'Sapporo', 福冈: 'Fukuoka', 横滨: 'Yokohama', 冲绳: 'Okinawa', 那霸: 'Naha',
  首尔: 'Seoul', 釜山: 'Busan', 济州: 'Jeju', 新加坡: 'Singapore', 吉隆坡: 'Kuala Lumpur', 曼谷: 'Bangkok', 清迈: 'Chiang Mai', 河内: 'Hanoi',
  胡志明: 'Ho Chi Minh City', 雅加达: 'Jakarta', 马尼拉: 'Manila', 金边: 'Phnom Penh', 仰光: 'Yangon', 新德里: 'New Delhi', 孟买: 'Mumbai',
  迪拜: 'Dubai', 开罗: 'Cairo', 悉尼: 'Sydney', 墨尔本: 'Melbourne', 布里斯班: 'Brisbane', 珀斯: 'Perth', 奥克兰: 'Auckland', 惠灵顿: 'Wellington',
  乌兰巴托: 'Ulaanbaatar', 圣保罗: 'Sao Paulo', 里约热内卢: 'Rio de Janeiro', 布宜诺斯艾利斯: 'Buenos Aires', 墨西哥城: 'Mexico City',
  // Japanese city names (kanji / katakana) -> English name the geocoder knows reliably
  東京: 'Tokyo', 横浜: 'Yokohama', 福岡: 'Fukuoka', 神戸: 'Kobe', 仙台: 'Sendai', 広島: 'Hiroshima', 沖縄: 'Okinawa', 渋谷: 'Shibuya', 新宿: 'Shinjuku', 千葉: 'Chiba', 埼玉: 'Saitama', 静岡: 'Shizuoka', 金沢: 'Kanazawa', 長崎: 'Nagasaki', 熊本: 'Kumamoto', 鹿児島: 'Kagoshima', 新潟: 'Niigata', 岡山: 'Okayama', 奈良: 'Nara', 函館: 'Hakodate',
  ニューヨーク: 'New York', ロサンゼルス: 'Los Angeles', サンフランシスコ: 'San Francisco', シアトル: 'Seattle', シカゴ: 'Chicago', ボストン: 'Boston', ワシントン: 'Washington',
  バンクーバー: 'Vancouver', トロント: 'Toronto', モントリオール: 'Montreal',
  ロンドン: 'London', パリ: 'Paris', ベルリン: 'Berlin', ミュンヘン: 'Munich', フランクフルト: 'Frankfurt', ローマ: 'Rome', ミラノ: 'Milan', マドリード: 'Madrid', バルセロナ: 'Barcelona', アムステルダム: 'Amsterdam', ウィーン: 'Vienna', チューリッヒ: 'Zurich', プラハ: 'Prague',
  ソウル: 'Seoul', 済州: 'Jeju', シンガポール: 'Singapore', バンコク: 'Bangkok', クアラルンプール: 'Kuala Lumpur', ジャカルタ: 'Jakarta', マニラ: 'Manila', ハノイ: 'Hanoi', ホーチミン: 'Ho Chi Minh City',
  シドニー: 'Sydney', メルボルン: 'Melbourne', オークランド: 'Auckland', ドバイ: 'Dubai', ハワイ: 'Honolulu', ホノルル: 'Honolulu',
  北京: 'Beijing', 上海: 'Shanghai', 広州: 'Guangzhou', 深セン: 'Shenzhen', 深圳: 'Shenzhen', 成都: 'Chengdu', 杭州: 'Hangzhou', 重慶: 'Chongqing', 武漢: 'Wuhan', 南京: 'Nanjing', 西安: 'Xian',
}
