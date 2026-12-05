// 内置语音合成。
//
// 原来的 lingva_tts 依赖 lingva.pot-app.com 这个公共实例，它已经下线了（域名只剩
// 一条无用的 IPv6 记录），其余公共 lingva 实例也全部失效。这里换成两个免密钥的
// 免费接口，两个都作为独立服务出现，由用户在服务列表里自己选：
//
//   youdao  https://dict.youdao.com/dictvoice?audio=<text>&le=<lang>
//           音质好、支持语言多，但只适合词条和短句，长句会返回 500。
//   baidu   https://fanyi.baidu.com/gettts?lan=<lang>&text=<text>&spd=3&source=web
//           整句朗读稳定、支持长文本，但只支持中/英/日/韩。

export * as youdao from './youdao';
export * as baidu from './baidu';
