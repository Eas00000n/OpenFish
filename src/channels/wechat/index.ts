// WeChat (package K of round 4, SPEC4 §10). Route: WeChat's own bot interface for AI assistants ("ClawBot", Tencent iLink),
// logged in by a QR scan with the user's own WeChat. Experimental: Tencent publishes the protocol for "a compatible host"
// but its feature terms do not say whether programs other than OpenClaw may use it (see the report of package K).
// Not used, by rule: hooking the desktop client, iPad/Mac/web protocol emulation, paid protocol gateways.
import { tFor } from '../../i18n/index.ts'
import type { Lang } from '../../types.ts'
import { validProxy } from '../net.ts'
import type { ChannelDefinition, SetupForm } from '../types.ts'
import { createWechat, PER_TOKEN } from './adapter.ts'

function describe(lang: Lang): SetupForm {
  return {
    title: tFor(lang, '微信'),
    intro: tFor(lang, '用你自己的微信和她聊天，她也能在微信里先找你。试验功能：这走的是微信给 AI 助手开的官方接口（ClawBot），本来是给 OpenClaw 用的，微信没写明别的软件能不能用，可能随时被停掉。'),
    steps: [
      { text: tFor(lang, '把手机微信更新到最新版（8.0.70 以上），在「我 → 设置 → 插件」里找到「微信ClawBot」。微信是一批批开放的，找不到就是你的账号还没轮到。') },
      { text: tFor(lang, '点下面的「扫码登录」，用手机微信扫屏幕上的二维码，在手机上点「确认」。') },
      { text: tFor(lang, '连上以后，在微信里打开和 ClawBot 的单聊。点这里的「配对」，把那串数字发过去，她就认得你了。') },
      { text: tFor(lang, '微信的规矩：她只能在你上次发消息后的一天内回你，每次最多 {n} 条；不能进群。超过了，她想说的话会先留在 OpenFish 里。', { n: PER_TOKEN }) },
    ],
    fields: [
      { key: 'proxy', label: tFor(lang, '代理'), kind: 'text', placeholder: 'http://127.0.0.1:7890', help: tFor(lang, '一般不用填。微信连不上时才填，例如 http://127.0.0.1:7890'), advanced: true },
    ],
    login: 'qr',
    pairHint: tFor(lang, '在微信里打开和 ClawBot 的单聊，把这串数字发过去'),
  }
}

const wechat: ChannelDefinition = {
  kind: 'wechat',
  order: 3,
  describe,
  validate(config, lang) {
    return validProxy(config.proxy) ? null : tFor(lang, '代理地址不对，要像 http://127.0.0.1:7890 这样')
  },
  create: (ctx) => createWechat(ctx),
}
export default wechat
