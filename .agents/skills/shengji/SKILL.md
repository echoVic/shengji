---
name: shengji
description: Use when the user asks about past meetings, temporary discussions, recorded ideas, voice notes, or text notes in 声记 (Shengji), or wants to search, quote, summarize, cite, or fact-check something said in a local recording. Triggers include 声记, 录音, 会议记录, 临时讨论, 上次说的, 会上说的, 灵感便签, 语音便签, 语音笔记, 文字便签, voice note, meeting recording, transcript.
---

# 声记录音库

声记是用户的本地会议与灵感录音库。通过两个只读工具检索录音、逐字稿、整理结果和纯文字便签。DSH 中的 agent 需要已启用 `shengji-dsh` 插件；如果工具列表里没有 `voice_notes_search` / `voice_notes_read`，直接说明声记录音库工具不可用，请用户在 DSH Plugins 里启用该插件，不要假装已经查过。

## 核心规则

- **先搜索，再读取，再回答。** 不要凭记忆或猜测说某次讨论里说过什么。
- **逐字引用只来自 `transcript` 或 `text`。** `analysis` 是模型生成的摘要视图，不是原话；引用摘要时要标明“整理结果”。
- **给出来源。** 每条来自录音的事实都附上 `《<title>》[mm:ss]`；纯文字便签写 `《<title>》正文`。标题可能重复，必要时带上记录 ID。
- **缺什么就说什么。** 查不到、仍在处理、没有逐字稿、需要设置或处理失败都要如实说明，不要用听起来合理的总结补空。
- **工具是只读的。** 不要尝试通过它们录音、编辑、删标签、删除、重新分析或改设置。开始录音只能由用户在声记录音机里操作；编辑、删除、重新分析和识别/模型设置都在 DSH 的录音库界面。用户说“把这个想法记下来”时，请对方使用录音机的「记灵感」/「开始会议」或 DSH 录音库的「新建文字便签」。
- **只读需要的内容。** 不要倾倒无关记录或整份逐字稿；不要把录音内容发送到外部服务或写入长期记忆，除非用户明确要求。

## 工具速查

### `voice_notes_search`

- `query`：字面量关键词，多个空白分隔词为 AND；支持中文子串，最多约 200 字符。空 query 等价于浏览最近记录。
- `kind`：`meeting`（完整会议）或 `idea`（灵感）。
- `tag`：按精确标签筛选。
- `from` / `to`：ISO 时间或 `YYYY-MM-DD`（纯日期按本地日界，含当日）。
- `limit`：1–25，默认 10。
- 返回 `id, title, kind, inputType, createdAt, durationMs, state, tags, snippet{text,startMs,endMs}`，以及 `total` / `omitted`。snippet 只是线索，不能替代读取详情；`omitted > 0` 说明还有更多命中。

### `voice_notes_read`

`id` 必填，来自搜索结果。`part` 可选：

| part | 用途 | 分页 |
|---|---|---|
| `overview`（默认） | 标题、类型、状态/错误、标签、会中标记、是否有逐字稿、段落数 | 无 |
| `analysis` | 当前的结构化会议纪要或灵感整理 | 无 |
| `transcript` | 带全局时间段的逐字稿 | `offset` 是段落下标（默认 12 条，最多 30）；按 `nextOffset` 翻页，返回 `range` |
| `text` | 纯文字便签正文 / 用户补充文字 | `offset` 是字符下标（默认/最多 4000）；按 `nextOffset` 翻页 |

- 需要完整覆盖一场会议时，一直读 `transcript` 直到 `nextOffset` 为 `null`；只问某个点时按时间线索翻到相关段落附近读取。
- 单段太长时可能返回 `truncated: true`；此时不要把截断文字当成完整原话，明确说引用不完整。
- `analysis` 不存在时会返回 `no_analysis`，`transcript` 未就绪时返回 `no_transcript`；改读 `overview` / `text` 并解释。

## 状态语义

- `queued` / `transcribing` / `transcribed` / `analyzing`：还在处理中。说“这条录音仍在处理”，不要把 snippet 当成最终结果。
- `ready`：可以读当前分析；如果 `current.analysis` 为空仍要查看实际返回。
- `needs_setup`：缺识别或整理配置。读 `error.step` / `error.code` / `error.message`，提示用户到 DSH 录音库设置里准备本机 SenseVoice、配置模型或确认自动整理；不要重试到把云端识别当成默认。原始音频与 `text` 仍在。
- `failed`：处理失败。说明失败步骤与错误，并提示用户到 DSH 录音库重试（重试转写/重新解析/重建索引）；未完成前不要编造内容。
- `inputType` 为 `text`：没有音频和逐字稿，`text` 是权威正文，不会自动转写；不要请求 transcript。

## 工作流程

1. 从用户请求提炼 1–3 个关键词，以及明确给出的类型、标签或日期；调用 `voice_notes_search`。
2. 没搜到：先尝试同义词、减少关键词、放宽日期/类型，或用空 query 看最近记录；仍没有就如实说没找到，并说明试过什么。不要断言“没人说过”。
3. 选中最相关的一到几条。先 `voice_notes_read` 的 `overview` 确认状态与标记；若搜索 snippet 显示 `ready` 且命中显然，也可以直接读 `analysis` 或 `transcript`。
4. 概括性问题读 `analysis`；逐字引用或确认时间则读 `transcript`（以及需要时的 `text`）。没有分析结果不代表没有录音。
5. 用用户的语言简短回答：先给结论，再附时间和出处；区分原话与摘要。负责人/截止时间等字段为 `null` 或未出现时，写“没有提到”，不要补全。

## 示例

用户：“上周三临时讨论里定价怎么说的？”

1. 调用 `voice_notes_search({query:“定价”, from:“2026-12-09”, to:“2026-12-09”, limit:10})`。
2. 命中 `临时讨论 · 15:20`（id `r-…`，state `ready`）。读 `overview` 确认是会议，再读 `analysis` 了解结论，并用 `transcript` 定位 12:08 附近核对原话。
3. 回答样式：

   > 那次讨论排除了按人头收费，倾向按席位分档（《临时讨论 · 15:20》[12:08]）。负责人和截止时间当时没有定下来。

若搜索无结果，就说“没有搜到相关录音”，列出可放宽的条件；不要编造标题、时间或引语。

## 常见错误

- 听到“上次说过…”就直接作答，没有调用 `voice_notes_search`。
- 把 `analysis`、snippet 或自己的总结加引号当作发言者原话。
- 看到 `needs_setup` / `failed` / 无逐字稿，就推断录音内容或替用户补写。
- 一次搜索为零就断言没有录音；不尝试同义词、放宽日期或浏览最近记录。
- 试图用只读工具录音或修改；或绕过工具直接读取 Vault 文件来“凑答案”。
