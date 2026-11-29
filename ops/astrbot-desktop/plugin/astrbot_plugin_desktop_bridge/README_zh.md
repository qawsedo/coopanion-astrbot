Owner: `main.py`、`bridge_platform.py` 和 v5 HTTP 桥接路由。

# AstrBot 桌面桥接

本插件将 Coopanion 桌面端对话接入 AstrBot 4.29.4，运行环境为 Python 3.12。所有桌面安装共用插件配置中的会话 UUID。协议 v5 按顺序发送文字和图片输入，返回文字、Emoji、图片和音频回复，并支持向在线桌面端直接发送主动消息。

AstrBot 中配置的人格决定对话风格。插件通过 AstrBot 的平台事件队列提交事件，因此其他插件是否运行取决于各自的事件和配置规则。本机识别的语音以文字发送，不上传录音。

## 安装

1. 在 AstrBot WebUI 配置可用的对话模型和人格。
2. 在插件页上传 `astrbot_plugin_desktop_bridge-0.4.0.zip` 并启用。
3. 生成桥接令牌：`python -c "import secrets; print(secrets.token_urlsafe(32))"`。
4. 生成共享会话 UUID：`python -c "import uuid; print(uuid.uuid4())"`。更换电脑或模型时保留此值。
5. 插件配置填写 `host=0.0.0.0`、`port=6198`、令牌和会话 UUID。`provider_id` 留空时使用 AstrBot 当前的提供商。
6. 需要发送主动消息时，开启 `enable_proactive_messages` 并重新加载插件；在 AstrBot 主动消息扩展中选择 `Desktop pet bridge` 和共享桌面会话。
7. Coopanion 填写相同的桥接地址、令牌和会话 UUID。公开地址为 `https://astrbot-desktop.axxdww.top/v1`。

令牌是独立的 Bearer 凭据，不使用 AstrBot WebUI 密码。令牌保存在 Coopanion 客户端，只应提供给可信的桌面安装。

## 协议 v5

所有请求均需携带 `Authorization: Bearer <token>`。

- `GET /v1/health` 返回协议版本、插件版本和提供商可用状态，不会创建对话。
- `POST /v1/media` 接收一个图片或音频二进制并返回不透明附件 ID；`GET /v1/media/{attachment_id}` 向已认证客户端返回媒体。
- `POST /v1/chat` 接收有序事件和上下文，并按事件 ID 返回回复。文字、Emoji、图片和音频块保持 AstrBot 消息链中的顺序。
- `GET /v1/proactive/poll?client_id=<uuid>` 最长等待 20 秒，返回下一条主动消息。Coopanion 为每个安装保存稳定的客户端 UUID。
- `POST /v1/proactive/ack` 接收 `{ "client_id": "<uuid>", "message_id": "<id>" }`。消息入队时在线的每个桌面端分别确认。
- 支持 `typed`、`voice`、`touch` 事件；每个请求最多 10 个事件，每条消息最多 1000 个字符，上下文最多 8 项且每项最多 500 个字符，响应最长等待 120 秒。
- 图片单项上限 10 MiB，音频单项上限 25 MiB，媒体总量上限 64 MiB；附件五分钟后过期。
- 主动消息只保存在内存中，每个共享会话最多排队 128 条，五分钟后过期。轮询租约有效的桌面端视为在线；桌面端离线期间产生的消息不会分配给它。插件重启会清除未确认消息。
- Provider 只上传当前打字事件附带的图片。本机识别的语音只发送文字，不上传录音。AstrBot 回复音频会在 Coopanion「对话」页尝试自动播放；自动播放被浏览器拒绝时仍可使用原生控件。

共享会话中的消息按顺序处理。队列已满时返回 `429 busy`。聊天超时后不要自动重试，因为 AstrBot 可能已经处理该消息。

## Docker 与 Caddy

AstrBot 容器和 Caddy 通过 `vps-cms_default` 网络通信。6198 端口只监听在容器网络中，不发布到宿主机。Caddy 将桌面域名下的 `/v1/*` 转发到 `astrbot-desktop:6198`，其余路径仍交给 AstrBot WebUI 的 6185 端口。

## 许可证

本插件保留原 AstrBot 博客桥接的 CC BY-NC 4.0 许可和署名要求，详见 `LICENSE`。AstrBot 与 aiohttp 仍遵循各自的许可证。
