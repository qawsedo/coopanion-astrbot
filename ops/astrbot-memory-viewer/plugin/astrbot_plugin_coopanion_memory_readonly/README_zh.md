Owner: `main.py` 和 `readonly_server.py`。

# Coopanion AstrBot 记忆只读接口

本 AstrBot 插件在容器端口 6200 提供专属令牌保护的 GET API，通过已补丁的 `astrbot_plugin_angel_memory` 3.1.1 公开的只读服务读取数据。

在 AstrBot 插件页安装并启用插件，填写独立随机令牌后重新加载。端口 6200 保持在 Docker 网络内；在 AstrBot 站点的 Caddy 配置中将 `/memory/*` 转发到 `astrbot-desktop:6200`。

接口提供记忆总览、维护状态、记忆、标签、笔记及文件内容、用户画像、反思与睡眠过程记录。接口不提供修改、删除、导入、导出、备份下载或维护操作，响应均设置 `Cache-Control: no-store`。
