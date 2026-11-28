Owner: `src/definition.ts`, `src/world.ts`, `src/chat.ts` and `console/features/chat/index.ts`.

# 桌宠 World

`pet_say` 可通过 `content` 按顺序显示文字与图片，并播放音频。媒体只出现在控制台「对话」页，不显示在桌宠气泡中；新收到的音频会尝试自动播放，浏览器拒绝时仍可手动播放。媒体句柄由 Core 暂存并在事件中记录为附件。

AstrBot Provider 只转发本机识别出的语音文字，不上传语音录音。通过 AstrBot 返回的图片和音频会在 Core 内存中保留最多五分钟，供桌宠 World 写入事件附件。

完整工具、事件、配置和形象包说明见 [README.md](README.md)。
