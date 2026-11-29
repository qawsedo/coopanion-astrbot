# `packages/cortico-provider-astrbot/src/index.ts`

AstrBot Provider 通过桌面桥接发送当前事件帧中的打字消息、本机语音识别文字和已完成的桌面互动。动态系统提醒单独放在上下文中；没有用户事件的上下文不会创建 AstrBot 消息。桥接按顺序处理事件，并为每个事件返回一条回复；桌宠 World 提供 `pet_say` 时，Provider 将回复转换为该工具调用。

桥接使用协议 v5 的 `events` 和 `context` 字段，需要 AstrBot 桌面桥插件 0.4.0 或更新版本。Provider 只上传当前打字事件附带的图片，转发本机识别的语音文字，并下载有序的文字、Emoji、图片和音频回复。回复媒体通过 Core 的短期内存暂存交给桌宠 World。桥接令牌保存在 Provider 端点密钥中。端点模型固定为 `astrbot`，人格和模型选择由 AstrBot 管理。所有桌面安装共用桥接配置的 AstrBot 会话；Provider 不会发送 Coopanion 的完整 Persona 提示词或本地 Memory。

AstrBot 桌面桥启用主动消息后，Coopanion 使用每个安装固定的客户端 ID 轮询消息。桌宠 World 显示并归档文字、Emoji、图片和音频，不会因此再次请求模型。消息显示和归档成功后才确认；断线时未确认的消息可能再次送达。
