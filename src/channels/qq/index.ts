// QQ for the chat-app channels (SPEC4 §10, package J). Only the official QQ bot API: the owner creates a bot on the
// QQ open platform (q.qq.com, log in by scanning with phone QQ, one click "创建机器人"), pastes AppID and AppSecret here,
// and the bot shows up in his QQ message list. No QQ client is touched, nothing logs in as the owner's own QQ account.
// Third-party QQ clients (OneBot and the like) are deliberately not offered: Tencent does not support them and accounts get restricted.
import type { ChannelDefinition, SetupForm } from '../types.ts'
import type { Lang } from '../../types.ts'
import { tFor } from '../../i18n/index.ts'
import { createQQAdapter } from './adapter.ts'

function proxyOk(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) return true
  try {
    const u = new URL(s.includes('://') ? s : 'http://' + s)
    return u.protocol === 'http:' && !!u.hostname
  } catch {
    return false
  }
}

const qq: ChannelDefinition = {
  kind: 'qq',
  order: 2,

  describe(lang: Lang): SetupForm {
    const t = (zh: string) => tFor(lang, zh)
    return {
      title: t('QQ'),
      intro: t('用 QQ 官方的机器人跟她聊：她会作为一个机器人出现在你的 QQ 消息列表里，文字和图片都能互相发。') + (lang === 'en' ? ' ' : '') +
        t('QQ 的规矩：你发消息以后 1 小时内她能回你；她想先找你时，QQ 可能会拦下来（你也可以在机器人资料卡里关掉「主动消息」）。'),
      steps: [
        { text: t('用电脑浏览器打开 QQ 开放平台，用手机 QQ 扫码登录（第一次会自动注册，没实名的 QQ 号要先按提示实名）。'), link: { url: 'https://q.qq.com/', label: t('打开 QQ 开放平台') } },
        { text: t('点「创建机器人」。名字和头像可以用她的，以后也能改。') },
        { text: t('在机器人页面找到 AppID 和 AppSecret，点旁边的「复制」，粘到下面两格。AppSecret 只显示这一次，离开页面再看就得重新生成。') },
        { text: t('点「保存并连接」。连上以后，机器人会出现在你手机 QQ 的消息列表里；找不到的话，在开放平台机器人页面点「扫码聊天」，用手机 QQ 扫一下。') },
        { text: t('点「配对」，把出现的 6 位数字在 QQ 里发给机器人。从此只有你能跟她聊，别人发来的消息她不理。') },
        { text: t('想在 QQ 群里一起聊：把机器人拉进群，在群里 @它 说话就会回复（可以在下方开关群聊权限）。') },
        { text: t('如果这里提示「IP 白名单」：在开放平台「开发管理 → 开发设置 → IP 白名单」里加上这台电脑的公网 IP。') },
        { text: t('只用 QQ 官方机器人。第三方 QQ 客户端（不是腾讯出的那种）腾讯不支持，用了可能被封号，所以这里不提供。') },
      ],
      fields: [
        { key: 'appId', label: t('AppID'), kind: 'text', required: true, placeholder: t('一串数字，比如 102345678'), help: t('在机器人页面「开发管理 → 开发设置」里也能看到') },
        { key: 'appSecret', label: t('AppSecret'), kind: 'secret', required: true, placeholder: t('粘贴机器人的 AppSecret'), help: t('只存在这台电脑上，不会显示出来') },
        { key: 'proxy', label: t('代理地址'), kind: 'text', advanced: true, placeholder: 'http://127.0.0.1:7890', help: t('一般不用填：QQ 在国内直接能连。只有这台电脑必须走代理才上得了网时才填') },
      ],
      pairHint: t('在 QQ 里打开你的机器人，把这串数字发给它'),
    }
  },

  validate(config, lang) {
    const t = (zh: string) => tFor(lang, zh)
    const id = String(config.appId ?? '').trim()
    if (!/^\d{5,20}$/.test(id)) return t('AppID 应该是一串数字，在机器人页面「开发管理 → 开发设置」里复制')
    const s = String(config.appSecret ?? '')
    if (s && !s.includes('•') && !/^[\x21-\x7e]{8,128}$/.test(s.trim())) return t('AppSecret 看起来不对：重新复制一遍，别带空格')
    if (!proxyOk(config.proxy)) return t('代理地址的格式不对，例如 http://127.0.0.1:7890')
    return null
  },

  accountKey(config) {
    const id = String(config.appId ?? '').trim()
    return id ? 'qq:' + id : null
  },

  create: createQQAdapter,
}

export default qq
