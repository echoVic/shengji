# 声记录音库

声记录音库把声记录音机保存的会议、灵感录音和文字便签接入 DeepSeek Harness，集中完成转写、整理、检索与存储管理。

## 能做什么

- 接收声记录音机发布到共享 Vault `inbox/` 的会议与灵感录音，以及在本插件中新建的纯文字便签。
- 对长音频按识别窗口转写，生成带起止毫秒的逐字稿；按「会议」「灵感」模板把逐字稿或文字原稿整理成摘要、章节、待办、标签等结构化内容。
- 在侧栏录音库中搜索、筛选、查看详情、回放、编辑标题/标签/备注、重新整理和确认删除记录。
- 提供 `voice_notes_search` 与 `voice_notes_read` 两个只读工具，让对话可以按记录 ID 搜索并分段读取逐字稿、分析和原文。
- 展示 Vault 位置与磁盘占用，并可从 `library/` 重建可丢弃的本地索引。

## Vault 位置

- macOS 下固定为 `~/Library/Application Support/Shengji/Vault/`。
- Vault 由声记录音机首次启动时创建。本插件不会创建缺失的 Vault；只在已存在的 Vault 中补齐 `library/`、`index/`、`.state/`、`.tmp/`、`.trash/`、`inbox/` 子目录。
- `sessions/` 归录音机所有，插件不处理；`library/<记录ID>/source/` 等原始输入只读，派生结果放在 `derived/`。
- 第一版不在界面中修改库位置或迁移库；备份或迁移时可整体复制 Vault 目录。

## 隐私

- 默认本机录音、本机保存、本机识别（`speechProvider: 'local'`）；录音机本身不发起网络请求。
- 云端识别必须由用户明确选择：只有把识别提供者设为 `cloud` 后，音频才会发送到 DeepSeek 语音识别服务；本机识别不可用时不会自动改用云端。
- 自动整理默认关闭。只有用户开启自动整理并确认，或手动「整理」并同意后，逐字稿或文字便签正文才会发送给当前 DSH 配置的模型。除用户已选择云端识别外，不会向整理模型发送原始音频。
- 日志只记录记录 ID、阶段、状态、错误码等元数据，不写入逐字稿、便签正文、音频、prompt 或响应正文。没有自建网络服务或跨设备同步。

## 已知限制

- 无说话人分离：逐字稿不区分或标注说话人。
- 无保留期限：不会自动清理旧录音或派生结果，删除必须由用户显式确认。
- 不能导入外部音频：只处理声记录音机写入 `inbox/` 的录音；文字便签在插件中新建。
- 第一版不提供实时字幕、系统内录、线上会议导入、向量语义检索、人工逐字稿修订，也不支持只删音频保留文字。


## 详情页行为

从列表点击一条记录进入详情；点「返回录音库」回到列表，搜索词、类型筛选和状态筛选保持不变。

- **顶栏**：标题可点击编辑（输入框 + 保存 / 取消；Enter 保存，Escape 取消），保存调用 `POST updateMeta {id,title}` 并使用返回的 detail。类型下拉框切换会议 / 灵感前先确认「切换类型会按新模板重新整理」，确认后 `POST setKind {id,kind,consent:true}`；若仍返回 409 `consent_required`，再弹一次同意发送给模型的确认并重试。顶栏还显示创建日期、时长、状态（state）与错误（error）。
- **标签**：显示为 chip，每个带删除按钮，输入框可新增；点「保存标签」调用 `POST updateMeta {id,tags:[…]}`（不会触发整理）。
- **备注 / 纯文字正文**：textarea 预填 `library.userText`。文字便签的标签是「正文」，录音的标签是「备注」。保存调用 `POST updateMeta {id,userText}`，成功后显示「已保存并更新索引」。保存备注**不调用** analyze。保存前未保存的草稿不会被 2000ms 轮询覆盖。
- **会中标记**：`manifest.markers` 列表显示 mm:ss 与文字；有音频时点击即跳到对应位置并开始播放；无音频时只显示、不可点。
- **结构化结果**（按 `analysis.template`）：meeting 显示 summary、chapters（可点 startMs）、decisions、actionItems（task；owner/due 仅为 null 时不显示）、openQuestions、risks、highlights（可点）、tags。idea 显示 gist、keyPoints、nextSteps、openQuestions、quotes（有 startMs 时可点）、tags。
- **逐字稿**：用 `details/summary` 折叠；每段显示 mm:ss 与文字，点击跳到 `startMs` 并确保播放。高亮由 `segmentAt(segments, currentMs)` 决定：最后一个 `startMs <= currentMs` 的段（落在间隙时保持上一段，第一段之前为空）。逐字稿旁显示当前 `transcript.provider.id` 与位置（本机 / 云端）。重新解析期间旧的逐字稿与结构化结果继续显示，直到新结果替换。
- **操作**：按 state / error 显示「重试转写」（转写错误）、「重试整理」（整理错误）、「重建索引」（索引错误）、「重新解析」、「重新转写」与「删除」。重新解析 / 重试整理调用 `POST analyze {id, consent:true}`：本地尚无分析同意时先弹确认，确认后才带 consent:true；409 `consent_required` 也会回到同意确认再重试。重新转写 `POST retranscribe {id}`；重建索引 `POST rebuildIndex {}`。
- **删除**：总是可点（转写中 / 整理中也允许，由 Host 取消队列并用 epoch 防止写回）。先弹 modal 确认并说明「会删除这条录音、逐字稿与纪要」，确认后 `POST delete {id,confirm:true}`，成功则返回列表并刷新。
- **轮询**：detail 的 state 为 queued / transcribing / analyzing 时每 2000ms GET detail（可见页面才轮询）；列表在有活动记录时每 2500ms 刷新。离开详情时停止轮询。

## 音频播放

仅有 `manifest.audio` 的录音记录显示播放器（文字便签不显示）。

- 音频只通过 `api/shengji?action=audioChunk&id=<id>&index=<index>` 逐块 fetch，得到 Uint8Array 后交给 `AudioContext.decodeAudioData` 解码。`index` 是 `manifest.audio.chunks[].index`（契约从 1 起），页面从不读取本地路径，也不会一次请求全部 chunk。
- 任意时刻只请求 / 保留当前块与下一块：`start(ms)` 先解码当前块并用 `source.start(ac.currentTime + 0.05, offset秒)` 排程，同时预取下一块；下一块在当前块结束的绝对 AudioContext 时间 `source.start(nextStartTime)` 排程，跨块没有 audible gap。后续块在下一块开始后被同法预取和排程。
- `seek(ms)` 停掉已经排程的所有 source，并从 ms 重新开始（未播放时也会开始播放）；`pause()` / `resume()` 使用 `AudioContext.suspend()` / `resume()`。
- 播放器用 50ms timer 根据已排程片段的 AudioContext 绝对时间计算 globalMs 并调用 `onTime(globalMs)`；到末尾调用 `onEnded`。离开详情或卸载时 `stop` 并 `close` AudioContext。
- 控件：播放 / 暂停（继续播放）按钮、0..totalDurationMs 的全局进度 range（onChange seek）、当前 / 总时间（`formatClock`）。点逐字稿段或 marker 会 seek 并确保开始播放，当前高亮跟随 `currentMs`。
- 逐块读取或解码失败时，在播放器区域显示错误文本，面板不崩溃，可再次点播放重试。
