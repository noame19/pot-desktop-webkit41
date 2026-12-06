// 内置语音合成。
//
// 原来的 lingva_tts 依赖 lingva.pot-app.com 这个公共实例，它已经下线了（域名只剩
// 一条无用的 IPv6 记录），其余公共 lingva 实例也全部失效。
//
// 现在提供两个免密钥的免费接口：
//
//   baidu   https://fanyi.baidu.com/gettts?lan=<lang>&text=<text>&spd=3&source=web
//           整句朗读稳定、支持长文本（中文约 400 字上限），只覆盖中/英/日/韩。
//   google  https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=<lang>&q=<text>
//           覆盖所有翻译语种，单次 200 字以内几乎不会失败，超过要切块。
//
// 有道 dictvoice 也试过（MuJing 项目里用的那条），但它只做词典词条：任意整句
// 都返回 500，翻译窗口读的正是整句，所以没有采用。

export * as baidu from './baidu';
export * as google from './google';
