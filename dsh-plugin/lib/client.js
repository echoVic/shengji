/**
 * Shengji voice library — browser half.
 *
 * Registers one sidebar entry and one addressed main panel under the shared
 * id "shengji". The Host half serves every action from one relative route
 * "api/shengji?action=..." inside the connection browser fence, so a
 * same-origin fetch is already authorised.
 *
 * Constraints kept here: plain ESM without a build step, only react is
 * required, inline styles use --dsw-alias-* theme tokens only, and every
 * visible string comes from the client locale service (zh + en).
 */
window.__ModuleLoader__.load({
  id: 'shengji-dsh',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const NS = 'shengji-dsh';
    const PANEL_ID = 'shengji';
    const API = 'api/shengji';
    const POLL_MS = 2500;
    const DETAIL_POLL_MS = 2000;
    const DETAIL_WATCH_MAX_POLLS = 60;
    const DEBOUNCE_MS = 250;
    const ACTIVE_STATES = ['queued', 'transcribing', 'analyzing'];
    const READY_PHASES = ['ready', 'standby', 'waking'];
    const STATE_GROUPS = {
      queued: 'todo',
      transcribed: 'todo',
      transcribing: 'working',
      analyzing: 'working',
      ready: 'ready',
      needs_setup: 'attention',
      failed: 'attention',
    };
    const STATE_LABEL_KEYS = {
      queued: 'state.queued',
      transcribed: 'state.transcribed',
      transcribing: 'state.transcribing',
      analyzing: 'state.analyzing',
      ready: 'state.ready',
      needs_setup: 'state.needs_setup',
      failed: 'state.failed',
    };

    function TOKEN(name) {
      return 'var(--dsw-alias-' + name + ')';
    }

    const DICT = {
      zh: {
        panel: '录音库',
        subtitle: '搜索、整理并管理本机的声记录音与文字便签',
        refresh: '刷新',
        newNote: '新建文字便签',
        settings: '设置',
        back: '返回录音库',
        cancel: '取消',
        confirm: '确认',
        close: '关闭',
        retry: '重试',
        loading: '加载中…',
        'search.label': '搜索录音库',
        'search.placeholder': '搜索标题、摘要、逐字稿或便签正文…',
        'filter.type.label': '按类型筛选',
        'filter.type.all': '全部',
        'filter.type.meeting': '会议',
        'filter.type.idea': '灵感',
        'filter.type.text': '纯文字',
        'filter.type.other': '其他',
        'filter.status.label': '按状态筛选',
        'filter.status.all': '全部',
        'filter.status.todo': '待处理',
        'filter.status.working': '整理中',
        'filter.status.ready': '已整理',
        'filter.status.attention': '需要处理',
        'list.loading': '正在读取录音库…',
        'list.empty': '录音库还是空的。用声记录音机录一段，或者新建一条文字便签。',
        'list.noMatch': '没有符合条件的记录。',
        'list.count': '共 {count} 条',
        'list.error': '无法读取录音库',
        'item.untitled': '未命名',
        'state.queued': '排队中',
        'state.transcribed': '待整理',
        'state.transcribing': '转写中',
        'state.analyzing': '整理中',
        'state.ready': '已整理',
        'state.needs_setup': '需要处理',
        'state.failed': '处理失败',
        'state.unknown': '未知状态',
        'onboarding.title': '欢迎使用声记录音库',
        'onboarding.body': '录音库还没有记录。启动声记录音机录制会议或灵感，或者先新建一条文字便签。',
        'onboarding.openSettings': '查看设置与引导',
        'note.title': '新建文字便签',
        'note.label': '便签正文（必填）',
        'note.placeholder': '写下你的想法…',
        'note.submit': '保存便签',
        'note.submitting': '正在保存…',
        'note.created': '文字便签已创建。',
        'note.required': '请输入便签内容。',
        'detail.title': '录音详情',
        'detail.loading': '正在读取详情…',
        'detail.selected': '记录 ID：{id}',
        'detail.editTitle': '点击编辑标题',
        'detail.titlePlaceholder': '输入标题',
        'detail.save': '保存',
        'detail.titleRequired': '标题不能为空。',
        'detail.kindLabel': '类型',
        'detail.kind.meeting': '会议',
        'detail.kind.idea': '灵感',
        'detail.kindConfirm.title': '切换类型？',
        'detail.kindConfirm.message': '切换类型会按新模板重新整理。',
        'detail.kindConsent.title': '确认发送内容给模型？',
        'detail.kindConsent.message': '切换类型会把逐字稿或正文发送给当前模型，按新模板整理。',
        'detail.created': '创建于 {date}',
        'detail.duration': '时长 {duration}',
        'detail.tags': '标签',
        'detail.tags.empty': '还没有标签',
        'detail.tag.remove': '删除标签 {tag}',
        'detail.tag.placeholder': '新增标签',
        'detail.tag.add': '添加',
        'detail.tag.save': '保存标签',
        'detail.tagsSaved': '标签已保存。',
        'detail.note': '备注',
        'detail.body': '正文',
        'detail.note.placeholder': '给这条录音写点备注…',
        'detail.bodySave': '保存正文',
        'detail.noteSave': '保存备注',
        'detail.noteSaved': '已保存并更新索引',
        'detail.markers': '会中标记',
        'detail.transcript': '逐字稿',
        'detail.transcript.empty': '还没有逐字稿。',
        'detail.provider': '识别提供者：{id}',
        'detail.location.local': '本机',
        'detail.location.cloud': '云端',
        'detail.analysis': '结构化结果',
        'detail.analysis.empty': '还没有整理结果。',
        'detail.actions': '操作',
        'detail.retryTranscribe': '重试转写',
        'detail.retryAnalyze': '重试整理',
        'detail.retryRebuild': '重建索引',
        'detail.reanalyze': '重新解析',
        'detail.retranscribe': '重新转写',
        'detail.delete': '删除',
        'detail.analyzeConfirm.title': '确认重新解析？',
        'detail.analyzeConfirm.message': '重新解析会把逐字稿或正文发送给当前模型，按当前类型重新整理。',
        'detail.deleteConfirm.title': '确认删除？',
        'detail.deleteConfirm.message': '会删除这条录音、逐字稿与纪要，且无法恢复。',
        'detail.deleted': '记录已删除。',
        'detail.actionQueued': '已开始处理。',
        'detail.rebuildDone': '索引已重建，共 {count} 条。',
        'detail.play': '播放',
        'detail.pause': '暂停',
        'detail.resume': '继续播放',
        'detail.audio': '录音回放',
        'detail.audioProgress': '播放进度',
        'detail.time': '{current} / {total}',
        'detail.saved': '已保存。',
        'detail.summary': '摘要',
        'detail.chapters': '章节',
        'detail.decisions': '决定',
        'detail.actionItems': '待办',
        'detail.openQuestions': '待讨论问题',
        'detail.risks': '风险',
        'detail.highlights': '要点',
        'detail.quotes': '引用',
        'detail.gist': '概要',
        'detail.keyPoints': '关键点',
        'detail.nextSteps': '下一步',
        'detail.owner': '负责人：{owner}',
        'detail.due': '截止：{due}',
        'settings.title': '设置与首次使用引导',
        'settings.recheck': '重新检查',
        'settings.rechecking': '正在检查…',
        'settings.vault': '录音库位置',
        'settings.vault.readonly': '录音库路径为只读；第一版不能在界面中修改或迁移库位置。',
        'settings.vault.existsTrue': '录音库存在',
        'settings.vault.existsFalse': '录音库不存在',
        'settings.vault.writableTrue': '可写',
        'settings.vault.writableFalse': '不可写',
        'settings.vault.disk': '磁盘占用：{size}（{files} 个文件）',
        'settings.vault.missing': '未找到录音库，请先启动声记录音机创建录音库，然后点「重新检查」。',
        'settings.issues': '问题',
        'settings.noIssues': '没有发现问题。',
        'settings.speech': '语音识别',
        'settings.speech.radioLabel': '识别方式',
        'settings.speech.local': '本机识别',
        'settings.speech.cloud': '云端识别（DeepSeek 语音识别服务）',
        'settings.speech.providers': '语音识别提供者',
        'settings.speech.providerItem': '提供者 {id} · 位置 {location} · 准备阶段 {phase}',
        'settings.speech.none': '没有可用的语音识别提供者信息。',
        'settings.speech.localUnavailable': '本机识别未准备好：不会自动改用云端识别。',
        'settings.speech.guidance': '准备指引：请确认 DeepSeek Harness 的本机语音识别已安装并完成准备，然后点「重新检查」。本机未准备好时可手动选择云端识别。',
        'settings.speech.localReady': '本机识别已准备好。',
        'settings.auto': '自动整理',
        'settings.auto.label': '自动整理新录音与文字便签',
        'settings.auto.model': '当前模型：{provider} / {model}',
        'settings.auto.noModel': '未配置模型',
        'settings.auto.note': '开启后，逐字稿或文字便签正文会发送给当前 DSH 模型用于整理；不会发送原始音频（除非已选择云端识别）。',
        'settings.confirm.cloud.title': '确认使用云端语音识别？',
        'settings.confirm.cloud.message': '选择云端识别后，音频会发到 DeepSeek 语音识别服务。本机不可用时不会自动改用云端。',
        'settings.confirm.auto.title': '确认开启自动整理？',
        'settings.confirm.auto.message': '开启后，逐字稿或文字便签正文会发送给当前 DSH 模型用于整理。不会发送原始音频（除非你已选择云端识别）。',
        'settings.rebuild': '重建索引',
        'settings.rebuilding': '正在重建索引…',
        'settings.rebuilt': '索引已重建，共 {count} 条。',
        'settings.indexHelp': '索引可以从 library/ 随时重建，不会修改原始录音或文字便签。',
        'settings.statusHelp': '状态说明：待处理 = 排队或等待整理；整理中 = 转写或分析；已整理 = 可以阅读；需要处理 = 需要设置或处理失败。',
        'settings.help': '录音库由声记录音机创建；本插件不会创建、修改或迁移库位置。',
        'settings.saved': '设置已保存。',
        crash: '录音库面板出错了：{message}',
      },
      en: {
        panel: 'Voice library',
        subtitle: 'Search, organize, and manage local voice recordings and text notes',
        refresh: 'Refresh',
        newNote: 'New text note',
        settings: 'Settings',
        back: 'Back to library',
        cancel: 'Cancel',
        confirm: 'Confirm',
        close: 'Close',
        retry: 'Retry',
        loading: 'Loading…',
        'search.label': 'Search voice library',
        'search.placeholder': 'Search titles, summaries, transcripts, or text notes…',
        'filter.type.label': 'Filter by type',
        'filter.type.all': 'All',
        'filter.type.meeting': 'Meeting',
        'filter.type.idea': 'Idea',
        'filter.type.text': 'Text only',
        'filter.type.other': 'Other',
        'filter.status.label': 'Filter by status',
        'filter.status.all': 'All',
        'filter.status.todo': 'To do',
        'filter.status.working': 'Working',
        'filter.status.ready': 'Ready',
        'filter.status.attention': 'Needs attention',
        'list.loading': 'Loading the voice library…',
        'list.empty': 'The voice library is empty. Record something with Shengji, or create a text note.',
        'list.noMatch': 'No records match these filters.',
        'list.count': '{count} records',
        'list.error': 'Could not load the library',
        'item.untitled': 'Untitled',
        'state.queued': 'Queued',
        'state.transcribed': 'Ready to organize',
        'state.transcribing': 'Transcribing',
        'state.analyzing': 'Organizing',
        'state.ready': 'Organized',
        'state.needs_setup': 'Needs attention',
        'state.failed': 'Failed',
        'state.unknown': 'Unknown status',
        'onboarding.title': 'Welcome to the Shengji voice library',
        'onboarding.body': 'No records yet. Start Shengji to record a meeting or idea, or create a text note.',
        'onboarding.openSettings': 'Open setup guide',
        'note.title': 'New text note',
        'note.label': 'Note text (required)',
        'note.placeholder': 'Write down your thought…',
        'note.submit': 'Save note',
        'note.submitting': 'Saving…',
        'note.created': 'Text note created.',
        'note.required': 'Enter some text first.',
        'detail.title': 'Recording detail',
        'detail.loading': 'Loading detail…',
        'detail.selected': 'Record ID: {id}',
        'detail.editTitle': 'Click to edit the title',
        'detail.titlePlaceholder': 'Title',
        'detail.save': 'Save',
        'detail.titleRequired': 'The title cannot be empty.',
        'detail.kindLabel': 'Kind',
        'detail.kind.meeting': 'Meeting',
        'detail.kind.idea': 'Idea',
        'detail.kindConfirm.title': 'Switch kind?',
        'detail.kindConfirm.message': 'Switching kind will reorganize this record with the new template.',
        'detail.kindConsent.title': 'Send this content to the model?',
        'detail.kindConsent.message': 'Switching kind sends the transcript or text to the current model to organize with the new template.',
        'detail.created': 'Created {date}',
        'detail.duration': 'Duration {duration}',
        'detail.tags': 'Tags',
        'detail.tags.empty': 'No tags yet',
        'detail.tag.remove': 'Remove tag {tag}',
        'detail.tag.placeholder': 'Add a tag',
        'detail.tag.add': 'Add',
        'detail.tag.save': 'Save tags',
        'detail.tagsSaved': 'Tags saved.',
        'detail.note': 'Note',
        'detail.body': 'Body',
        'detail.note.placeholder': 'Add a note to this recording…',
        'detail.bodySave': 'Save body',
        'detail.noteSave': 'Save note',
        'detail.noteSaved': 'Saved and reindexed',
        'detail.markers': 'Markers',
        'detail.transcript': 'Transcript',
        'detail.transcript.empty': 'No transcript yet.',
        'detail.provider': 'Transcription provider: {id}',
        'detail.location.local': 'On-device',
        'detail.location.cloud': 'Cloud',
        'detail.analysis': 'Structured result',
        'detail.analysis.empty': 'No analysis yet.',
        'detail.actions': 'Actions',
        'detail.retryTranscribe': 'Retry transcription',
        'detail.retryAnalyze': 'Retry organizer',
        'detail.retryRebuild': 'Rebuild index',
        'detail.reanalyze': 'Re-analyze',
        'detail.retranscribe': 'Re-transcribe',
        'detail.delete': 'Delete',
        'detail.analyzeConfirm.title': 'Re-analyze this record?',
        'detail.analyzeConfirm.message': 'Re-analyzing sends the transcript or text to the current model to organize again using the current template.',
        'detail.deleteConfirm.title': 'Delete this record?',
        'detail.deleteConfirm.message': 'This deletes the recording, transcript, and notes. It cannot be undone.',
        'detail.deleted': 'Record deleted.',
        'detail.actionQueued': 'Processing has started.',
        'detail.rebuildDone': 'Index rebuilt: {count} records.',
        'detail.play': 'Play',
        'detail.pause': 'Pause',
        'detail.resume': 'Resume',
        'detail.audio': 'Audio playback',
        'detail.audioProgress': 'Playback progress',
        'detail.time': '{current} / {total}',
        'detail.saved': 'Saved.',
        'detail.summary': 'Summary',
        'detail.chapters': 'Chapters',
        'detail.decisions': 'Decisions',
        'detail.actionItems': 'Action items',
        'detail.openQuestions': 'Open questions',
        'detail.risks': 'Risks',
        'detail.highlights': 'Highlights',
        'detail.quotes': 'Quotes',
        'detail.gist': 'Gist',
        'detail.keyPoints': 'Key points',
        'detail.nextSteps': 'Next steps',
        'detail.owner': 'Owner: {owner}',
        'detail.due': 'Due: {due}',
        'settings.title': 'Settings and setup guide',
        'settings.recheck': 'Recheck',
        'settings.rechecking': 'Checking…',
        'settings.vault': 'Vault location',
        'settings.vault.readonly': 'The vault path is read-only; this version cannot change or migrate it in the UI.',
        'settings.vault.existsTrue': 'Vault found',
        'settings.vault.existsFalse': 'Vault missing',
        'settings.vault.writableTrue': 'Writable',
        'settings.vault.writableFalse': 'Not writable',
        'settings.vault.disk': 'Disk usage: {size} ({files} files)',
        'settings.vault.missing': 'Voice library not found. Start Shengji to create the vault, then choose Recheck.',
        'settings.issues': 'Issues',
        'settings.noIssues': 'No issues found.',
        'settings.speech': 'Speech recognition',
        'settings.speech.radioLabel': 'Recognition provider',
        'settings.speech.local': 'On-device recognition',
        'settings.speech.cloud': 'Cloud recognition (DeepSeek speech recognition service)',
        'settings.speech.providers': 'Speech recognition providers',
        'settings.speech.providerItem': 'Provider {id} · location {location} · preparation {phase}',
        'settings.speech.none': 'No speech recognition provider information available.',
        'settings.speech.localUnavailable': 'On-device recognition is not ready. Shengji will not switch to cloud recognition automatically.',
        'settings.speech.guidance': 'Setup guide: make sure on-device speech recognition in DeepSeek Harness is installed and prepared, then choose Recheck. If it stays unavailable, you can select cloud recognition manually.',
        'settings.speech.localReady': 'On-device recognition is ready.',
        'settings.auto': 'Auto organize',
        'settings.auto.label': 'Automatically organize new recordings and text notes',
        'settings.auto.model': 'Current model: {provider} / {model}',
        'settings.auto.noModel': 'No model configured',
        'settings.auto.note': 'When enabled, transcripts or text note bodies are sent to the current DSH model for organization; raw audio is not sent unless cloud recognition is selected.',
        'settings.confirm.cloud.title': 'Use cloud speech recognition?',
        'settings.confirm.cloud.message': 'With cloud recognition selected, audio is sent to the DeepSeek speech recognition service. Shengji never switches to cloud automatically when on-device recognition is unavailable.',
        'settings.confirm.auto.title': 'Enable auto organize?',
        'settings.confirm.auto.message': 'Transcripts or text note bodies will be sent to the current DSH model for organization. Raw audio is not sent unless you already selected cloud recognition.',
        'settings.rebuild': 'Rebuild index',
        'settings.rebuilding': 'Rebuilding the index…',
        'settings.rebuilt': 'Index rebuilt: {count} records.',
        'settings.indexHelp': 'The index can be rebuilt from library/ at any time; original recordings and text notes are not changed.',
        'settings.statusHelp': 'Status guide: To do = queued or waiting; Working = transcribing or organizing; Ready = readable; Needs attention = setup required or failed.',
        'settings.help': 'The voice library is created by Shengji; this plugin never creates, edits, or moves the vault location.',
        'settings.saved': 'Settings saved.',
        crash: 'Voice library panel error: {message}',
      },
    };

    // ─── styles (theme tokens only) ────────────────────────────────────────

    const S = {
      root: {
        padding: '16px',
        minWidth: 0,
        color: TOKEN('label-primary'),
        backgroundColor: TOKEN('bg-base'),
        fontFamily: 'inherit',
        fontSize: '13px',
        lineHeight: 1.5,
        boxSizing: 'border-box',
      },
      header: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '12px',
        flexWrap: 'wrap',
        marginBottom: '12px',
      },
      headerText: { minWidth: 0 },
      h1: { margin: 0, fontSize: '20px', fontWeight: 600, color: TOKEN('label-primary') },
      subtitle: { margin: '2px 0 0', fontSize: '12px', color: TOKEN('label-secondary') },
      actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
      button: {
        padding: '5px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l1'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('label-primary'),
        font: 'inherit',
        fontSize: '12px',
        cursor: 'pointer',
      },
      buttonPrimary: {
        padding: '5px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('brand-primary'),
        backgroundColor: TOKEN('brand-primary'),
        color: TOKEN('bg-base'),
        font: 'inherit',
        fontSize: '12px',
        cursor: 'pointer',
        fontWeight: 600,
      },
      h2: { margin: 0, fontSize: '16px', fontWeight: 600, color: TOKEN('label-primary') },
      h3: { margin: 0, fontSize: '13px', fontWeight: 600, color: TOKEN('label-primary') },
      text: { margin: 0, fontSize: '12px', color: TOKEN('label-primary') },
      muted: { margin: 0, fontSize: '12px', color: TOKEN('label-secondary') },
      help: { margin: 0, fontSize: '12px', color: TOKEN('label-secondary') },
      errorBox: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '6px',
        padding: '8px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('state-error-primary'),
        backgroundColor: TOKEN('bg-layer-1'),
      },
      errorText: { margin: 0, fontSize: '12px', color: TOKEN('state-error-primary'), wordBreak: 'break-word' },
      warnBox: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '4px',
        padding: '8px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('state-warn-primary'),
        backgroundColor: TOKEN('bg-layer-1'),
      },
      warnText: { margin: 0, fontSize: '12px', color: TOKEN('state-warn-primary') },
      successBox: {
        padding: '6px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('state-success-primary'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('state-success-primary'),
        fontSize: '12px',
      },
      successText: { margin: 0, fontSize: '12px', color: TOKEN('state-success-primary') },
      onboarding: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '6px',
        padding: '12px',
        marginBottom: '12px',
        borderRadius: '8px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('brand-primary'),
        backgroundColor: TOKEN('bg-layer-1'),
      },
      filters: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '8px', marginBottom: '12px' },
      field: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 160px', minWidth: '150px' },
      fieldLabel: { fontSize: '11px', color: TOKEN('label-secondary') },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '6px 8px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('label-primary'),
        font: 'inherit',
        fontSize: '12px',
      },
      select: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '6px 8px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('label-primary'),
        font: 'inherit',
        fontSize: '12px',
      },
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '110px',
        padding: '8px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('label-primary'),
        font: 'inherit',
        fontSize: '13px',
        resize: 'vertical',
      },
      ul: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' },
      row: {
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        padding: '10px 12px',
        borderRadius: '8px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l1'),
        backgroundColor: TOKEN('bg-layer-1'),
        cursor: 'pointer',
        textAlign: 'left',
      },
      rowTop: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
      rowTitle: { fontWeight: 600, fontSize: '13px', color: TOKEN('label-primary'), wordBreak: 'break-word' },
      typeBadge: {
        fontSize: '11px',
        padding: '1px 6px',
        borderRadius: '999px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-2'),
        color: TOKEN('label-secondary'),
        whiteSpace: 'nowrap',
      },
      rowMeta: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', fontSize: '11px', color: TOKEN('label-secondary') },
      badge: {
        fontSize: '11px',
        padding: '1px 6px',
        borderRadius: '999px',
        borderWidth: '1px',
        borderStyle: 'solid',
        backgroundColor: TOKEN('bg-layer-2'),
      },
      snippet: { margin: 0, fontSize: '12px', color: TOKEN('label-secondary'), wordBreak: 'break-word' },
      attentionLine: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
      empty: {
        margin: '8px 0',
        padding: '16px',
        borderRadius: '8px',
        borderWidth: '1px',
        borderStyle: 'dashed',
        borderColor: TOKEN('border-l2'),
        color: TOKEN('label-secondary'),
        textAlign: 'center',
      },
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '12px',
        marginBottom: '10px',
        borderRadius: '8px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l1'),
        backgroundColor: TOKEN('bg-layer-1'),
      },
      viewBar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' },
      code: {
        display: 'block',
        padding: '6px 8px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-2'),
        color: TOKEN('label-primary'),
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: '12px',
        wordBreak: 'break-all',
      },
      fieldset: {
        margin: 0,
        padding: '8px 10px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
      },
      legend: { padding: '0 4px', fontSize: '11px', color: TOKEN('label-secondary') },
      radioLabel: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: TOKEN('label-primary') },
      switchRow: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: TOKEN('label-primary') },
      providerList: { margin: 0, paddingLeft: '18px', fontSize: '12px', color: TOKEN('label-secondary') },
      issueList: { margin: 0, paddingLeft: '18px', fontSize: '12px', color: TOKEN('state-warn-primary') },
      overlay: {
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      backdrop: { position: 'absolute', inset: 0, backgroundColor: TOKEN('bg-base'), opacity: 0.6 },
      modal: {
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        width: 'calc(100% - 32px)',
        maxWidth: '480px',
        maxHeight: '80vh',
        overflow: 'auto',
        boxSizing: 'border-box',
        padding: '16px',
        borderRadius: '10px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l1'),
        backgroundColor: TOKEN('bg-layer-1'),
      },
      modalActions: { display: 'flex', justifyContent: 'flex-end', gap: '8px' },
      chipRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
      chip: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        padding: '2px 8px',
        borderRadius: '999px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-2'),
        color: TOKEN('label-primary'),
        fontSize: '11px',
      },
      chipRemove: {
        borderWidth: 0,
        backgroundColor: 'transparent',
        color: TOKEN('label-secondary'),
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '12px',
        padding: '0 2px',
        lineHeight: 1.2,
      },
      inlineRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
      titleButton: {
        padding: 0,
        borderWidth: 0,
        backgroundColor: 'transparent',
        color: TOKEN('label-primary'),
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '20px',
        fontWeight: 600,
        textAlign: 'left',
        wordBreak: 'break-word',
      },
      titleInput: {
        flex: '1 1 220px',
        minWidth: '160px',
        boxSizing: 'border-box',
        padding: '5px 8px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('border-l2'),
        backgroundColor: TOKEN('bg-layer-1'),
        color: TOKEN('label-primary'),
        font: 'inherit',
        fontSize: '16px',
        fontWeight: 600,
      },
      linkButton: {
        padding: 0,
        borderWidth: 0,
        backgroundColor: 'transparent',
        color: TOKEN('brand-primary'),
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '12px',
        textAlign: 'left',
        wordBreak: 'break-word',
      },
      segList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' },
      segment: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '4px 6px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        color: TOKEN('label-primary'),
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '12px',
        textAlign: 'left',
        wordBreak: 'break-word',
      },
      segmentActive: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '4px 6px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: TOKEN('brand-primary'),
        backgroundColor: TOKEN('bg-layer-2'),
        color: TOKEN('label-primary'),
        cursor: 'pointer',
        font: 'inherit',
        fontSize: '12px',
        textAlign: 'left',
        fontWeight: 600,
        wordBreak: 'break-word',
      },
      range: { flex: '1 1 180px', minWidth: '120px', accentColor: TOKEN('brand-primary') },
      summary: { cursor: 'pointer', fontSize: '13px', fontWeight: 600, color: TOKEN('label-primary') },
      subList: { margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: TOKEN('label-primary') },
    };

    // ─── helpers ───────────────────────────────────────────────────────────

    function errorText(error) {
      if (error === null || error === undefined) return String(error);
      if (typeof error === 'string') return error;
      if (typeof error.message === 'string' && error.message.length > 0) return error.message;
      return String(error);
    }

    function apiUrl(action, params) {
      const parts = ['action=' + encodeURIComponent(action)];
      if (typeof params === 'string') {
        if (params.length > 0) parts.push(params);
      } else if (params !== null && params !== undefined && typeof params === 'object') {
        for (const key of Object.keys(params)) {
          const value = params[key];
          if (value === undefined || value === null || value === '') continue;
          parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
        }
      }
      return API + '?' + parts.join('&');
    }

    async function readPayload(response) {
      let payload = null;
      try {
        payload = await response.json();
      } catch (cause) {
        payload = null;
      }
      if (!response || !response.ok || payload === null || typeof payload !== 'object' || payload.ok !== true) {
        let message = 'HTTP ' + String(response && typeof response.status === 'number' ? response.status : 0);
        if (payload !== null && payload !== undefined && payload.error !== null && payload.error !== undefined
          && typeof payload.error.message === 'string' && payload.error.message.length > 0) {
          message = payload.error.message;
        }
        const failure = new Error(message);
        failure.code = payload !== null && payload !== undefined && payload.error !== null && payload.error !== undefined
          && typeof payload.error.code === 'string' ? payload.error.code : null;
        failure.status = response && typeof response.status === 'number' ? response.status : 0;
        throw failure;
      }
      return payload;
    }

    async function apiGet(action, params) {
      const response = await fetch(apiUrl(action, params), {
        method: 'GET',
        headers: { accept: 'application/json' },
      });
      return readPayload(response);
    }

    async function apiPost(action, body) {
      const response = await fetch(apiUrl(action), {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      });
      return readPayload(response);
    }

    /**
     * Task 9: the one and only way the browser reads a manifest-listed WAV.
     * The response is binary (audio/wav, Cache-Control: no-store), so this
     * bypasses readPayload and hands back the raw bytes for decodeAudioData.
     */
    async function fetchAudioChunk(id, index) {
      const response = await fetch(apiUrl('audioChunk', { id, index }), {
        method: 'GET',
        cache: 'no-store',
      });
      if (!response || !response.ok) {
        let message = 'HTTP ' + String(response && typeof response.status === 'number' ? response.status : 0);
        try {
          const payload = await response.json();
          if (payload !== null && payload !== undefined && payload.error !== null && payload.error !== undefined
            && typeof payload.error.message === 'string' && payload.error.message.length > 0) {
            message = payload.error.message;
          }
        } catch (cause) {
          // Not JSON (e.g. an empty 404 body): keep the HTTP status text.
        }
        throw new Error(message);
      }
      const buffer = await response.arrayBuffer();
      return new Uint8Array(buffer);
    }

    /** The AudioContext constructor available in this browser realm, if any. */
    function audioContextCtor() {
      if (typeof AudioContext === 'function') return AudioContext;
      if (typeof window !== 'undefined' && window !== null) {
        if (typeof window.AudioContext === 'function') return window.AudioContext;
        if (typeof window.webkitAudioContext === 'function') return window.webkitAudioContext;
      }
      return null;
    }

    function pad2(value) {
      return value < 10 ? '0' + String(value) : String(value);
    }

    function formatClock(ms) {
      const value = Number(ms);
      if (!Number.isFinite(value) || value <= 0) return '00:00';
      const totalSeconds = Math.floor(value / 1000);
      const seconds = totalSeconds % 60;
      const minutes = Math.floor(totalSeconds / 60) % 60;
      const hours = Math.floor(totalSeconds / 3600);
      if (hours > 0) return pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
      return pad2(minutes) + ':' + pad2(seconds);
    }

    function formatBytes(n) {
      const value = Number(n);
      if (!Number.isFinite(value) || value <= 0) return '0 B';
      if (value < 1024) return String(Math.round(value)) + ' B';
      const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
      let size = value / 1024;
      let index = 0;
      while (size >= 1024 && index < units.length - 1) {
        size = size / 1024;
        index += 1;
      }
      const rounded = size >= 100 ? size.toFixed(0) : size.toFixed(1);
      return rounded + ' ' + units[index];
    }

    function statusGroup(state) {
      return Object.prototype.hasOwnProperty.call(STATE_GROUPS, state) ? STATE_GROUPS[state] : 'attention';
    }

    function stateLabelKey(state) {
      return Object.prototype.hasOwnProperty.call(STATE_LABEL_KEYS, state) ? STATE_LABEL_KEYS[state] : 'state.unknown';
    }

    function buildListQuery(state) {
      const source = state !== null && state !== undefined && typeof state === 'object' ? state : {};
      const params = new URLSearchParams();
      const q = typeof source.q === 'string' ? source.q.trim() : '';
      if (q.length > 0) params.set('q', q);
      for (const key of ['kind', 'type', 'status']) {
        const value = source[key];
        if (typeof value === 'string' && value.length > 0 && value !== 'all') params.set(key, value);
      }
      return params.toString();
    }

    function listDate(iso, localeId) {
      if (typeof iso !== 'string' || iso.length === 0) return '';
      const date = new Date(iso);
      if (!Number.isFinite(date.getTime())) return '';
      const options = {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      };
      const tag = typeof localeId === 'string' && localeId.length > 0 ? localeId : 'en';
      try {
        return new Intl.DateTimeFormat(tag, options).format(date);
      } catch (cause) {
        try {
          return new Intl.DateTimeFormat('en', options).format(date);
        } catch (secondCause) {
          return date.toISOString();
        }
      }
    }

    /**
     * Task 9 playback highlighting: the last segment whose startMs <= ms.
     * A gap keeps the previous segment; before the first segment returns null.
     */
    function segmentAt(segments, ms) {
      if (!Array.isArray(segments) || segments.length === 0 || !Number.isFinite(ms)) return null;
      let found = null;
      for (const segment of segments) {
        if (segment === null || segment === undefined || typeof segment !== 'object') continue;
        const start = Number(segment.startMs);
        if (!Number.isFinite(start)) continue;
        if (start <= ms) found = segment;
        else break;
      }
      return found;
    }

    /**
     * Task 9 chunk locator: the chunk whose [startMs, startMs+durationMs)
     * contains ms. At an exact boundary the later chunk wins; a value past
     * the end clamps to the final chunk.
     */
    function locateChunk(chunks, ms) {
      if (!Array.isArray(chunks) || chunks.length === 0) return null;
      const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
      let chosen = chunks[0];
      for (const chunk of chunks) {
        if (chunk !== null && chunk !== undefined && Number(chunk.startMs) <= value) chosen = chunk;
        else break;
      }
      const startMs = Number(chosen.startMs) || 0;
      const durationMs = Number(chosen.durationMs) || 0;
      let offsetMs = value - startMs;
      if (!Number.isFinite(offsetMs) || offsetMs < 0) offsetMs = 0;
      if (durationMs > 0 && offsetMs > durationMs - 1) offsetMs = durationMs - 1;
      return { chunk: chosen, offsetMs };
    }

    /**
     * Task 9 chunked playback over AudioContext.
     *
     * At any moment only the current chunk and the next chunk are fetched or
     * decoded. The next source is scheduled at the exact AudioContext time
     * where the current chunk ends (source.start(nextStartTime)), so chunk
     * boundaries have no audible gap. All schedule times are absolute
     * AudioContext seconds; globalMs comes from that timetable, never wall
     * time. pause()/resume() are AudioContext suspend()/resume().
     */
    class ChunkPlayer {
      constructor(options) {
        const opts = options === null || options === undefined ? {} : options;
        this.chunks = Array.isArray(opts.chunks) ? opts.chunks.slice().sort((a, b) => Number(a.startMs) - Number(b.startMs)) : [];
        const last = this.chunks.length > 0 ? this.chunks[this.chunks.length - 1] : null;
        this.totalDurationMs = Number(opts.totalDurationMs) > 0
          ? Number(opts.totalDurationMs)
          : (last ? Number(last.startMs) + Number(last.durationMs) : 0);
        this.loadChunk = typeof opts.loadChunk === 'function' ? opts.loadChunk : null;
        this.AudioContextCtor = typeof opts.AudioContextCtor === 'function' ? opts.AudioContextCtor : null;
        this.onTime = typeof opts.onTime === 'function' ? opts.onTime : () => {};
        this.onEnded = typeof opts.onEnded === 'function' ? opts.onEnded : () => {};
        this.onError = typeof opts.onError === 'function' ? opts.onError : () => {};
        this.onState = typeof opts.onState === 'function' ? opts.onState : () => {};
        this.ac = null;
        this.state = 'idle';
        this.epoch = 0;
        this.buffers = new Map();
        this.timeline = [];
        this.sources = [];
        this.timer = null;
        this.tickMs = 50;
        this.lastEndAt = 0;
        this.scheduledUpTo = -1;
        this.extending = false;
        this.currentMs = 0;
      }

      setState(next) {
        if (this.state === next) return;
        this.state = next;
        try { this.onState(next); } catch (cause) {}
      }

      emitTime(ms) {
        const value = Number.isFinite(ms) ? Math.max(0, Math.min(ms, this.totalDurationMs)) : 0;
        this.currentMs = value;
        try { this.onTime(value); } catch (cause) {}
      }

      ensureContext() {
        if (this.ac !== null) return this.ac;
        if (this.AudioContextCtor === null) throw new Error('AudioContext is not available');
        this.ac = new this.AudioContextCtor();
        return this.ac;
      }

      timeAt(now) {
        if (this.timeline.length === 0) return this.currentMs;
        let value = this.timeline[0].fromMs;
        for (const entry of this.timeline) {
          if (entry.at <= now) value = entry.fromMs + Math.max(0, now - entry.at) * 1000;
          else break;
        }
        return Math.max(0, Math.min(this.totalDurationMs, value));
      }

      dropBuffersBefore(position) {
        for (let i = 0; i < this.chunks.length && i < position; i += 1) {
          const chunk = this.chunks[i];
          if (chunk !== null && chunk !== undefined) this.buffers.delete(chunk.index);
        }
      }

      async decodeChunk(index, epoch) {
        if (this.buffers.has(index)) return this.buffers.get(index);
        if (this.loadChunk === null) throw new Error('No audio chunk loader');
        const bytes = await this.loadChunk(index);
        if (epoch !== this.epoch) return null;
        let arrayBuffer;
        if (bytes instanceof ArrayBuffer) arrayBuffer = bytes;
        else if (bytes && bytes.buffer instanceof ArrayBuffer) {
          const byteOffset = bytes.byteOffset || 0;
          arrayBuffer = bytes.buffer.slice(byteOffset, byteOffset + (bytes.byteLength || bytes.length));
        } else {
          throw new Error('Audio chunk is not binary');
        }
        const decoded = await this.ac.decodeAudioData(arrayBuffer);
        if (epoch !== this.epoch) return null;
        this.buffers.set(index, decoded);
        return decoded;
      }

      scheduleChunk(position, at, offsetMs) {
        const chunk = this.chunks[position];
        const buffer = this.buffers.get(chunk.index);
        const source = this.ac.createBufferSource();
        source.buffer = buffer;
        source.connect(this.ac.destination);
        source.start(at, Math.max(0, offsetMs) / 1000);
        this.sources.push(source);
        this.timeline.push({ at, fromMs: Number(chunk.startMs) + Math.max(0, offsetMs), chunkIndex: chunk.index });
        this.scheduledUpTo = position;
        this.lastEndAt = at + (Number(chunk.durationMs) - Math.max(0, offsetMs)) / 1000;
        this.dropBuffersBefore(position);
        return source;
      }

      async scheduleAt(position, at, epoch) {
        if (position >= this.chunks.length) return;
        const chunk = this.chunks[position];
        const buffer = await this.decodeChunk(chunk.index, epoch);
        if (epoch !== this.epoch || buffer === null) return;
        this.scheduleChunk(position, at, 0);
      }

      async beginAt(ms) {
        this.epoch += 1;
        const epoch = this.epoch;
        this.clearTimer();
        this.stopSources();
        this.buffers.clear();
        this.timeline = [];
        this.extending = false;
        const target = Math.max(0, Math.min(Number.isFinite(ms) ? ms : 0, this.totalDurationMs));
        const location = locateChunk(this.chunks, target);
        if (location === null) return;
        const position = this.chunks.indexOf(location.chunk);
        this.setState('playing');
        this.emitTime(target);
        const buffer = await this.decodeChunk(location.chunk.index, epoch);
        if (epoch !== this.epoch || buffer === null) return;
        const startAt = this.ac.currentTime + 0.05;
        this.scheduleChunk(position, startAt, location.offsetMs);
        this.startTimer(epoch);
        if (position + 1 < this.chunks.length) {
          const endAt = startAt + (Number(location.chunk.durationMs) - location.offsetMs) / 1000;
          await this.scheduleAt(position + 1, endAt, epoch);
        }
      }

      async start(ms) {
        if (this.chunks.length === 0) return;
        try {
          this.ensureContext();
          if (this.ac.state === 'suspended' && typeof this.ac.resume === 'function') await this.ac.resume();
          await this.beginAt(ms);
        } catch (error) {
          this.fail(error);
        }
      }

      async seek(ms) {
        if (this.chunks.length === 0) return;
        await this.start(Math.max(0, Math.min(Number.isFinite(ms) ? ms : 0, this.totalDurationMs)));
      }

      async pause() {
        if (this.ac === null || this.state !== 'playing') return;
        try {
          await this.ac.suspend();
          this.setState('paused');
        } catch (error) { this.fail(error); }
      }

      async resume() {
        if (this.ac === null || this.state !== 'paused') return;
        try {
          await this.ac.resume();
          this.setState('playing');
        } catch (error) { this.fail(error); }
      }

      startTimer(epoch) {
        this.clearTimer();
        this.timer = setInterval(() => { this.tick(epoch); }, this.tickMs);
      }

      clearTimer() {
        if (this.timer !== null) {
          clearInterval(this.timer);
          this.timer = null;
        }
      }

      tick(epoch) {
        if (epoch !== this.epoch || this.ac === null) return;
        if (this.state !== 'playing') return;
        const now = this.ac.currentTime;
        this.emitTime(this.timeAt(now));
        if (now >= this.lastEndAt) { this.finish(); return; }
        const last = this.timeline.length > 0 ? this.timeline[this.timeline.length - 1] : null;
        if (last !== null && now >= last.at && !this.extending && this.scheduledUpTo + 1 < this.chunks.length) {
          this.extending = true;
          void this.extend(epoch);
        }
      }

      async extend(epoch) {
        try {
          const position = this.scheduledUpTo + 1;
          await this.scheduleAt(position, this.lastEndAt, epoch);
        } catch (error) {
          if (epoch === this.epoch) this.fail(error);
        } finally {
          if (epoch === this.epoch) this.extending = false;
        }
      }

      stopSources() {
        for (const source of this.sources) {
          try { source.stop(); } catch (cause) {}
        }
        this.sources = [];
      }

      finish() {
        this.clearTimer();
        this.stopSources();
        this.timeline = [];
        this.buffers.clear();
        this.emitTime(this.totalDurationMs);
        this.setState('ended');
        try { this.onEnded(); } catch (cause) {}
      }

      fail(error) {
        this.clearTimer();
        this.stopSources();
        this.timeline = [];
        this.buffers.clear();
        this.setState('error');
        const message = error !== null && error !== undefined && typeof error.message === 'string' && error.message.length > 0
          ? error.message : String(error);
        try { this.onError(message); } catch (cause) {}
      }

      stop() {
        this.epoch += 1;
        this.clearTimer();
        this.stopSources();
        this.timeline = [];
        this.buffers.clear();
        this.scheduledUpTo = -1;
        this.extending = false;
        this.lastEndAt = 0;
        this.setState('idle');
      }

      dispose() {
        this.stop();
        const ac = this.ac;
        this.ac = null;
        if (ac !== null && typeof ac.close === 'function') {
          try {
            const pending = ac.close();
            if (pending && typeof pending.catch === 'function') pending.catch(() => {});
          } catch (cause) {}
        }
      }
    }

    function rowTypeKey(item) {
      if (item === null || item === undefined || typeof item !== 'object') return 'filter.type.other';
      if (item.inputType === 'text') return 'filter.type.text';
      if (item.kind === 'meeting') return 'filter.type.meeting';
      if (item.kind === 'idea') return 'filter.type.idea';
      return 'filter.type.other';
    }

    function providerPhase(provider) {
      if (provider === null || provider === undefined || typeof provider !== 'object') return '';
      if (typeof provider.phase === 'string' && provider.phase.length > 0) return provider.phase;
      if (provider.preparation !== null && provider.preparation !== undefined && typeof provider.preparation.phase === 'string') {
        return provider.preparation.phase;
      }
      return typeof provider.phase === 'string' ? provider.phase : '';
    }

    function localSpeechReady(speech) {
      if (speech === null || speech === undefined || typeof speech !== 'object') return true;
      if (speech.selected === 'local') return speech.ready === true;
      const providers = Array.isArray(speech.providers) ? speech.providers : [];
      const local = providers.filter((provider) => provider !== null && provider !== undefined && provider.location === 'host-local');
      return local.some((provider) => READY_PHASES.indexOf(String(providerPhase(provider))) >= 0);
    }

    function badgeStyleFor(state) {
      const group = statusGroup(state);
      const token = group === 'attention'
        ? TOKEN('state-error-primary')
        : group === 'working'
          ? TOKEN('state-warn-primary')
          : group === 'ready'
            ? TOKEN('state-success-primary')
            : TOKEN('label-secondary');
      return Object.assign({}, S.badge, { color: token, borderColor: token });
    }

    // ─── components ────────────────────────────────────────────────────────

    /** Sidebar rail icon: a small 16px waveform. */
    function ShengjiIcon(props) {
      const size = props !== null && props !== undefined && Number.isFinite(props.size) ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { key: 'a', d: 'M2.5 6.5v3' }),
        h('path', { key: 'b', d: 'M5.2 4.5v7' }),
        h('path', { key: 'c', d: 'M8 2.5v11' }),
        h('path', { key: 'd', d: 'M10.8 5v6' }),
        h('path', { key: 'e', d: 'M13.5 6.5v3' }),
      );
    }

    /** Keeps a render failure inside the panel instead of blanking the slot. */
    class ErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error) {
        if (this.state.error === null || this.state.error === undefined) this.setState({ error });
      }

      render() {
        if (this.state.error !== null && this.state.error !== undefined) {
          return h(
            'div',
            { role: 'alert', style: S.errorBox },
            h('p', { style: S.errorText }, this.props.t('crash', { message: errorText(this.state.error) })),
          );
        }
        return this.props.children;
      }
    }

    function ConfirmDialog(props) {
      const t = props.t;
      const cloud = props.kind === 'cloud';
      const title = cloud ? t('settings.confirm.cloud.title') : t('settings.confirm.auto.title');
      const message = cloud ? t('settings.confirm.cloud.message') : t('settings.confirm.auto.message');
      return h(
        'div',
        { style: S.overlay },
        h('div', { style: S.backdrop }),
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': true,
            'aria-label': title,
            style: S.modal,
            onKeyDown: (event) => {
              if (event !== null && event !== undefined && event.key === 'Escape') {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                props.onCancel();
              }
            },
          },
          h('h2', { style: S.h2 }, title),
          h('p', { style: S.text }, message),
          h(
            'div',
            { style: S.modalActions },
            h('button', { type: 'button', style: S.button, onClick: props.onCancel }, t('cancel')),
            h('button', { type: 'button', style: S.buttonPrimary, onClick: props.onConfirm }, t('confirm')),
          ),
        ),
      );
    }

    function ShengjiRoot(props) {
      const t = props.t;
      let localeId = 'en';
      try {
        if (typeof props.localeId === 'function') {
          const value = props.localeId();
          if (typeof value === 'string' && value.length > 0) localeId = value;
        } else if (typeof props.localeId === 'string' && props.localeId.length > 0) {
          localeId = props.localeId;
        }
      } catch (cause) {
        localeId = 'en';
      }

      const [view, setView] = useState('list');
      const [selectedId, setSelectedId] = useState(null);
      const [status, setStatus] = useState(null);
      const [statusLoading, setStatusLoading] = useState(true);
      const [statusError, setStatusError] = useState(null);
      const [ready, setReady] = useState(false);
      const [items, setItems] = useState([]);
      const [total, setTotal] = useState(0);
      const [listLoading, setListLoading] = useState(true);
      const [listError, setListError] = useState(null);
      const [q, setQ] = useState('');
      const [debouncedQ, setDebouncedQ] = useState('');
      const [typeFilter, setTypeFilter] = useState('all');
      const [statusFilter, setStatusFilter] = useState('all');
      const [reloadKey, setReloadKey] = useState(0);
      const [noteOpen, setNoteOpen] = useState(false);
      const [noteText, setNoteText] = useState('');
      const [noteError, setNoteError] = useState(null);
      const [noteBusy, setNoteBusy] = useState(false);
      const [confirmKind, setConfirmKind] = useState(null);
      const [actionError, setActionError] = useState(null);
      const [settingsNotice, setSettingsNotice] = useState(null);
      const [settingsBusy, setSettingsBusy] = useState(false);
      const [rebuildCount, setRebuildCount] = useState(null);
      const [rebuildBusy, setRebuildBusy] = useState(false);
      const [pageNotice, setPageNotice] = useState(null);
      const [detail, setDetail] = useState(null);
      const [detailLoading, setDetailLoading] = useState(false);
      const [detailError, setDetailError] = useState(null);
      const [detailReloadKey, setDetailReloadKey] = useState(0);
      const [detailWatching, setDetailWatching] = useState(false);
      const [detailBusy, setDetailBusy] = useState(false);
      const [detailNotice, setDetailNotice] = useState(null);
      const [detailActionError, setDetailActionError] = useState(null);
      const [detailConfirm, setDetailConfirm] = useState(null);
      const [titleEditing, setTitleEditing] = useState(false);
      const [titleDraft, setTitleDraft] = useState('');
      const [tagDraft, setTagDraft] = useState([]);
      const [tagInput, setTagInput] = useState('');
      const [noteDraft, setNoteDraft] = useState('');
      const [currentMs, setCurrentMs] = useState(0);
      const [playerMode, setPlayerMode] = useState('idle');
      const [playerError, setPlayerError] = useState(null);

      const statusSeq = useRef(0);
      const listSeq = useRef(0);
      const detailSeq = useRef(0);
      const detailDraftId = useRef(null);
      const detailWatchRef = useRef(null);
      const playerRef = useRef(null);

      const fetchStatus = useCallback(() => {
        const seq = statusSeq.current + 1;
        statusSeq.current = seq;
        setStatusLoading(true);
        return apiGet('status')
          .then((payload) => {
            if (statusSeq.current !== seq) return;
            setStatus(payload);
            setStatusError(null);
          })
          .catch((error) => {
            if (statusSeq.current !== seq) return;
            setStatusError(errorText(error));
          })
          .then(() => {
            if (statusSeq.current === seq) setStatusLoading(false);
          });
      }, []);

      // Mount: GET status first, then (once it settles) the initial list.
      useEffect(() => {
        let active = true;
        fetchStatus().then(() => {
          if (active) setReady(true);
        });
        return () => { active = false; };
      }, [fetchStatus]);

      // Search debounce (250ms).
      useEffect(() => {
        const timer = setTimeout(() => { setDebouncedQ(q); }, DEBOUNCE_MS);
        return () => { clearTimeout(timer); };
      }, [q]);

      // List query for the current filters and search.
      useEffect(() => {
        if (!ready) return undefined;
        let active = true;
        const seq = listSeq.current + 1;
        listSeq.current = seq;
        setListLoading(true);
        const filterQuery = buildListQuery({
          q: debouncedQ,
          kind: typeFilter === 'meeting' || typeFilter === 'idea' ? typeFilter : undefined,
          type: typeFilter === 'text' ? 'text' : undefined,
          status: statusFilter === 'all' ? undefined : statusFilter,
        });
        const params = filterQuery.length > 0 ? 'limit=100&' + filterQuery : 'limit=100';
        apiGet('list', params)
          .then((payload) => {
            if (!active || listSeq.current !== seq) return;
            setItems(Array.isArray(payload.items) ? payload.items : []);
            setTotal(typeof payload.total === 'number' ? payload.total : 0);
            setListError(null);
          })
          .catch((error) => {
            if (!active || listSeq.current !== seq) return;
            setListError(errorText(error));
          })
          .then(() => {
            if (active && listSeq.current === seq) setListLoading(false);
          });
        return () => { active = false; };
      }, [ready, debouncedQ, typeFilter, statusFilter, reloadKey]);

      const hasActive = items.some((item) => item !== null && item !== undefined && ACTIVE_STATES.indexOf(item.state) >= 0);

      // While list items are active, poll the list every 2500ms (visible page only).
      useEffect(() => {
        if (!ready || view !== 'list' || !hasActive) return undefined;
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document !== null && document.visibilityState === 'hidden') return;
          setReloadKey((value) => value + 1);
        }, POLL_MS);
        return () => { clearInterval(timer); };
      }, [ready, view, hasActive]);

      // Task 9: load the detail for the selected record; reloadKey re-reads it
      // after an action or after a 2000ms active-state poll.
      useEffect(() => {
        if (view !== 'detail' || selectedId === null || selectedId === undefined) return undefined;
        let active = true;
        const seq = detailSeq.current + 1;
        detailSeq.current = seq;
        setDetailLoading(true);
        apiGet('detail', { id: selectedId })
          .then((payload) => {
            if (!active || detailSeq.current !== seq) return;
            const nextDetail = payload.detail !== null && payload.detail !== undefined ? payload.detail : null;
            setDetail(nextDetail);
            setDetailError(null);
            const watch = detailWatchRef.current;
            if (watch !== null && nextDetail !== null) {
              const processing = nextDetail.library !== null && nextDetail.library !== undefined ? nextDetail.library.processing : null;
              const nextState = processing !== null && processing !== undefined ? processing.state : null;
              const activeNext = ACTIVE_STATES.indexOf(nextState) >= 0;
              if (activeNext) watch.sawActive = true;
              const nextTranscript = nextDetail.transcript !== null && nextDetail.transcript !== undefined ? nextDetail.transcript.revision : null;
              const nextAnalysis = nextDetail.analysis !== null && nextDetail.analysis !== undefined ? nextDetail.analysis.revision : null;
              const progressed = nextState !== watch.state
                || nextTranscript !== watch.transcript || nextAnalysis !== watch.analysis;
              // A POST accepted by the Host can be followed by a GET that still
              // reads the previous terminal state (requestAnalyze enqueues
              // before the job writes state). Only stop watching once the job
              // has been seen active or the detail actually changed.
              if (!activeNext && (watch.sawActive || progressed)) {
                detailWatchRef.current = null;
                setDetailWatching(false);
              }
            }
          })
          .catch((error) => {
            if (!active || detailSeq.current !== seq) return;
            setDetailError(errorText(error));
          })
          .then(() => {
            if (active && detailSeq.current === seq) setDetailLoading(false);
          });
        return () => { active = false; };
      }, [view, selectedId, detailReloadKey]);

      // Seed the editable drafts once per record; a poll must not overwrite
      // what the user is typing.
      useEffect(() => {
        if (view !== 'detail' || detail === null || detail === undefined) return;
        const library = detail.library;
        if (library === null || library === undefined) return;
        if (detailDraftId.current === library.id) return;
        detailDraftId.current = library.id;
        setTitleEditing(false);
        setTitleDraft(typeof library.title === 'string' ? library.title : '');
        setTagDraft(Array.isArray(library.tags) ? library.tags.slice() : []);
        setTagInput('');
        setNoteDraft(typeof library.userText === 'string' ? library.userText : '');
      }, [view, detail]);

      // While the detail state is queued/transcribing/analyzing, GET detail
      // every 2000ms (visible page only). An accepted analyze/setKind also
      // starts a watch that keeps polling even if the first GET still reads
      // the previous terminal state (the Host may write analyzing slightly
      // after accepting the POST).
      useEffect(() => {
        if (view !== 'detail' || detail === null || detail === undefined) return undefined;
        const processing = detail.library !== null && detail.library !== undefined ? detail.library.processing : null;
        const stateValue = processing !== null && processing !== undefined ? processing.state : null;
        const activeState = ACTIVE_STATES.indexOf(stateValue) >= 0;
        if (!activeState && !detailWatching) return undefined;
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document !== null && document.visibilityState === 'hidden') return;
          const watch = detailWatchRef.current;
          if (watch !== null) {
            watch.attempts += 1;
            if (watch.attempts > DETAIL_WATCH_MAX_POLLS) {
              detailWatchRef.current = null;
              setDetailWatching(false);
              return;
            }
          }
          setDetailReloadKey((value) => value + 1);
        }, DETAIL_POLL_MS);
        return () => { clearInterval(timer); };
      }, [view, detail, detailWatching]);

      // A new record starts with a fresh playback position and no pending watch.
      useEffect(() => {
        setCurrentMs(0);
        setPlayerMode('idle');
        setPlayerError(null);
        detailWatchRef.current = null;
        setDetailWatching(false);
      }, [view, selectedId]);

      // Unmount (or leave the detail / change record): stop all scheduled
      // sources and close the AudioContext.
      useEffect(() => {
        return () => {
          const player = playerRef.current;
          if (player !== null && player !== undefined) {
            try { player.dispose(); } catch (cause) {}
            playerRef.current = null;
          }
        };
      }, [view, selectedId]);

      const refreshAll = () => {
        void fetchStatus();
        setReloadKey((value) => value + 1);
      };

      const openSettings = () => {
        setView('settings');
        void fetchStatus();
      };

      const openDetail = (id) => {
        setSelectedId(id);
        setView('detail');
        setDetail(null);
        setDetailError(null);
        setDetailLoading(true);
        setDetailNotice(null);
        setDetailActionError(null);
        setDetailConfirm(null);
        setTitleEditing(false);
        detailDraftId.current = null;
        detailSeq.current += 1;
      };

      const openNote = () => {
        setNoteText('');
        setNoteError(null);
        setNoteOpen(true);
      };

      const closeNote = () => {
        if (noteBusy) return;
        setNoteOpen(false);
        setNoteError(null);
      };

      const submitNote = () => {
        const text = noteText.trim();
        if (text.length === 0 || noteBusy) return;
        setNoteBusy(true);
        setNoteError(null);
        apiPost('createTextNote', { text })
          .then(() => {
            setNoteBusy(false);
            setNoteOpen(false);
            setNoteText('');
            setPageNotice(t('note.created'));
            setReloadKey((value) => value + 1);
            void fetchStatus();
          })
          .catch((error) => {
            setNoteBusy(false);
            setNoteError(errorText(error));
          });
      };

      const applySettings = (patch) => {
        setSettingsBusy(true);
        setActionError(null);
        setSettingsNotice(null);
        return apiPost('updateSettings', patch)
          .then((payload) => {
            if (payload !== null && payload !== undefined && payload.settings) {
              setStatus((previous) => (previous === null || previous === undefined
                ? previous
                : Object.assign({}, previous, { settings: payload.settings })));
            }
            setSettingsNotice(t('settings.saved'));
          })
          .catch((error) => {
            setActionError(errorText(error));
          })
          .then(() => {
            setSettingsBusy(false);
          });
      };

      const confirmAction = () => {
        const kind = confirmKind;
        setConfirmKind(null);
        if (kind === 'cloud') void applySettings({ speechProvider: 'cloud' });
        else if (kind === 'autoAnalyze') void applySettings({ autoAnalyze: true, analysisConsent: true });
      };

      const selectSpeechProvider = (next) => {
        if (next === 'cloud') {
          if (status !== null && status !== undefined && status.settings && status.settings.speechProvider === 'cloud') return;
          setConfirmKind('cloud');
          return;
        }
        void applySettings({ speechProvider: 'local' });
      };

      const requestAutoAnalyze = (next) => {
        if (!next) {
          void applySettings({ autoAnalyze: false });
          return;
        }
        if (status !== null && status !== undefined && status.settings && status.settings.analysisConsentAt === null) {
          setConfirmKind('autoAnalyze');
          return;
        }
        void applySettings({ autoAnalyze: true });
      };

      const rebuildIndex = () => {
        setRebuildBusy(true);
        setActionError(null);
        apiPost('rebuildIndex', {})
          .then((payload) => {
            setRebuildCount(typeof payload.count === 'number' ? payload.count : 0);
            setReloadKey((value) => value + 1);
          })
          .catch((error) => {
            setActionError(errorText(error));
          })
          .then(() => {
            setRebuildBusy(false);
          });
      };

      // ─── Task 9 detail / playback handlers ──────────────────────────────

      const reloadDetail = () => { setDetailReloadKey((value) => value + 1); };

      const ensurePlayer = () => {
        if (playerRef.current !== null && playerRef.current !== undefined) return playerRef.current;
        if (detail === null || detail === undefined || detail.manifest === null || detail.manifest === undefined) return null;
        const manifestAudio = detail.manifest.audio;
        if (manifestAudio === null || manifestAudio === undefined) return null;
        const recordId = detail.library.id;
        const created = new ChunkPlayer({
          chunks: manifestAudio.chunks,
          totalDurationMs: manifestAudio.totalDurationMs,
          loadChunk: (index) => fetchAudioChunk(recordId, index),
          AudioContextCtor: audioContextCtor(),
          onTime: (ms) => setCurrentMs(ms),
          onEnded: () => setPlayerMode('ended'),
          onState: (next) => setPlayerMode(next),
          onError: (message) => setPlayerError(message),
        });
        playerRef.current = created;
        setPlayerError(null);
        return created;
      };

      const togglePlay = () => {
        const player = ensurePlayer();
        if (player === null) return;
        if (playerMode === 'playing') { void player.pause(); return; }
        if (playerMode === 'paused') { void player.resume(); return; }
        const total = player.totalDurationMs;
        const from = playerMode === 'ended' || currentMs >= total ? 0 : currentMs;
        void player.start(from);
      };

      const seekTo = (ms) => {
        const player = ensurePlayer();
        if (player === null) return;
        void player.seek(ms);
      };

      const seekFromRange = (event) => {
        const value = event !== null && event !== undefined && event.target ? Number(event.target.value) : NaN;
        if (!Number.isFinite(value)) return;
        seekTo(value);
      };

      const startTitleEdit = () => {
        if (detail === null || detail === undefined) return;
        setTitleDraft(typeof detail.library.title === 'string' ? detail.library.title : '');
        setTitleEditing(true);
      };

      const cancelTitleEdit = () => { setTitleEditing(false); };

      const saveTitle = () => {
        if (detail === null || detail === undefined || detailBusy) return;
        const title = titleDraft.trim();
        if (title.length === 0) {
          setDetailActionError(t('detail.titleRequired'));
          return;
        }
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('updateMeta', { id: detail.library.id, title })
          .then((payload) => {
            if (payload.detail !== null && payload.detail !== undefined) setDetail(payload.detail);
            setTitleEditing(false);
            setDetailNotice(t('detail.saved'));
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      const addTag = () => {
        const tag = tagInput.trim();
        if (tag.length === 0) return;
        setTagDraft((previous) => (previous.indexOf(tag) >= 0 ? previous : previous.concat([tag])));
        setTagInput('');
      };

      const removeTag = (tag) => {
        setTagDraft((previous) => previous.filter((entry) => entry !== tag));
      };

      const saveTags = () => {
        if (detail === null || detail === undefined || detailBusy) return;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('updateMeta', { id: detail.library.id, tags: tagDraft })
          .then((payload) => {
            if (payload.detail !== null && payload.detail !== undefined) {
              setDetail(payload.detail);
              if (payload.detail.library && Array.isArray(payload.detail.library.tags)) {
                setTagDraft(payload.detail.library.tags.slice());
              }
            }
            setDetailNotice(t('detail.tagsSaved'));
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      const saveNote = () => {
        if (detail === null || detail === undefined || detailBusy) return;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('updateMeta', { id: detail.library.id, userText: noteDraft })
          .then((payload) => {
            if (payload.detail !== null && payload.detail !== undefined) setDetail(payload.detail);
            setDetailNotice(t('detail.noteSaved'));
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      /**
       * After an accepted analyze/setKind the Host may still serve the old
       * terminal state for a moment (the queue enqueues before writing
       * analyzing). Remember the base state/revisions and keep the 2000ms
       * poll running until the detail becomes active or actually changes.
       */
      const beginDetailWatch = () => {
        if (detail === null || detail === undefined) return;
        const processing = detail.library !== null && detail.library !== undefined ? detail.library.processing : null;
        detailWatchRef.current = {
          state: processing !== null && processing !== undefined ? processing.state : null,
          transcript: detail.transcript !== null && detail.transcript !== undefined ? detail.transcript.revision : null,
          analysis: detail.analysis !== null && detail.analysis !== undefined ? detail.analysis.revision : null,
          sawActive: false,
          attempts: 0,
        };
        setDetailWatching(true);
      };

      const sendSetKind = (kind, withConsent) => {
        if (detail === null || detail === undefined) return;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('setKind', { id: detail.library.id, kind, consent: withConsent === true })
          .then((payload) => {
            if (payload === null || payload === undefined || payload.queued !== false) beginDetailWatch();
            setDetailNotice(t('detail.actionQueued'));
            setDetailReloadKey((value) => value + 1);
          })
          .catch((error) => {
            if (error !== null && error !== undefined && error.code === 'consent_required') {
              setDetailConfirm({ kind: 'kindConsent', value: kind });
            } else {
              setDetailActionError(errorText(error));
            }
          })
          .then(() => { setDetailBusy(false); });
      };

      const requestKindChange = (nextKind) => {
        if (detail === null || detail === undefined) return;
        if (nextKind !== 'meeting' && nextKind !== 'idea') return;
        if (nextKind === detail.library.kind) return;
        setDetailActionError(null);
        setDetailConfirm({ kind: 'kind', value: nextKind });
      };

      const sendAnalyze = (withConsent) => {
        if (detail === null || detail === undefined) return;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        const body = withConsent === true
          ? { id: detail.library.id, consent: true }
          : { id: detail.library.id };
        apiPost('analyze', body)
          .then((payload) => {
            if (payload === null || payload === undefined || payload.queued !== false) beginDetailWatch();
            setDetailNotice(t('detail.actionQueued'));
            setDetailReloadKey((value) => value + 1);
          })
          .catch((error) => {
            if (error !== null && error !== undefined && error.code === 'consent_required') {
              setDetailConfirm({ kind: 'analyze' });
            } else {
              setDetailActionError(errorText(error));
            }
          })
          .then(() => { setDetailBusy(false); });
      };

      const requestAnalyze = () => {
        if (detail === null || detail === undefined) return;
        const currentSettings = status !== null && status !== undefined ? status.settings : null;
        const consentAt = currentSettings !== null && currentSettings !== undefined ? currentSettings.analysisConsentAt : null;
        if (consentAt === null || consentAt === undefined) {
          setDetailConfirm({ kind: 'analyze' });
          return;
        }
        sendAnalyze(false);
      };

      const sendRetranscribe = () => {
        if (detail === null || detail === undefined) return;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('retranscribe', { id: detail.library.id })
          .then((payload) => {
            if (payload === null || payload === undefined || payload.queued !== false) beginDetailWatch();
            setDetailNotice(t('detail.actionQueued'));
            setDetailReloadKey((value) => value + 1);
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      const sendRebuildIndex = () => {
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('rebuildIndex', {})
          .then((payload) => {
            setDetailNotice(t('detail.rebuildDone', { count: typeof payload.count === 'number' ? payload.count : 0 }));
            setDetailReloadKey((value) => value + 1);
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      const askDelete = () => { setDetailConfirm({ kind: 'delete' }); };

      const sendDelete = () => {
        if (detail === null || detail === undefined) return;
        const recordId = detail.library.id;
        setDetailBusy(true);
        setDetailActionError(null);
        setDetailNotice(null);
        apiPost('delete', { id: recordId, confirm: true })
          .then(() => {
            setView('list');
            setSelectedId(null);
            setDetail(null);
            setDetailError(null);
            setPageNotice(t('detail.deleted'));
            setReloadKey((value) => value + 1);
            void fetchStatus();
          })
          .catch((error) => { setDetailActionError(errorText(error)); })
          .then(() => { setDetailBusy(false); });
      };

      const confirmDetailDialog = () => {
        const pending = detailConfirm;
        setDetailConfirm(null);
        if (pending === null || pending === undefined) return;
        if (pending.kind === 'kind') void sendSetKind(pending.value, true);
        else if (pending.kind === 'kindConsent') void sendSetKind(pending.value, true);
        else if (pending.kind === 'analyze') void sendAnalyze(true);
        else if (pending.kind === 'delete') void sendDelete();
      };

      const vault = status !== null && status !== undefined && status.vault ? status.vault : null;
      const settings = status !== null && status !== undefined && status.settings ? status.settings : null;
      const speech = status !== null && status !== undefined && status.speech ? status.speech : null;
      const model = status !== null && status !== undefined && status.model ? status.model : null;
      const counts = status !== null && status !== undefined && status.counts ? status.counts : null;
      const issues = status !== null && status !== undefined && Array.isArray(status.issues) ? status.issues : [];
      const hasFilters = debouncedQ.trim().length > 0 || typeFilter !== 'all' || statusFilter !== 'all';

      const header = h(
        'div',
        { style: S.header },
        h(
          'div',
          { style: S.headerText },
          h('h1', { style: S.h1 }, t('panel')),
          h('p', { style: S.subtitle }, t('subtitle')),
        ),
        h(
          'div',
          { style: S.actions },
          h('button', { type: 'button', style: S.button, onClick: refreshAll }, t('refresh')),
          h('button', { type: 'button', style: S.buttonPrimary, onClick: openNote }, t('newNote')),
          h('button', { type: 'button', style: S.button, onClick: openSettings }, t('settings')),
        ),
      );

      let body = null;

      if (view === 'settings') {
        const providerList = speech !== null && speech !== undefined && Array.isArray(speech.providers) ? speech.providers : [];
        const localReady = localSpeechReady(speech);
        const missingVault = vault !== null && vault.exists === false;
        const visibleIssues = issues.filter((issue) => issue !== null && issue !== undefined);
        const issueText = (issue) => {
          if (typeof issue === 'string') return issue;
          const message = typeof issue.message === 'string' && issue.message.length > 0 ? issue.message : '';
          const code = typeof issue.code === 'string' && issue.code.length > 0 && issue.code !== message ? issue.code : '';
          if (message.length > 0 && code.length > 0) return message + ' (' + code + ')';
          if (message.length > 0) return message;
          if (code.length > 0) return code;
          return String(issue);
        };
        body = h(
          'div',
          null,
          h(
            'div',
            { style: S.viewBar },
            h('button', { type: 'button', style: S.button, onClick: () => setView('list') }, t('back')),
            h('h2', { style: S.h2 }, t('settings.title')),
            h(
              'button',
              { type: 'button', style: S.button, onClick: () => { void fetchStatus(); }, disabled: statusLoading },
              statusLoading ? t('settings.rechecking') : t('settings.recheck'),
            ),
          ),
          statusLoading && status === null ? h('p', { role: 'status', style: S.muted }, t('loading')) : null,
          statusError !== null && statusError !== undefined
            ? h(
                'div',
                { role: 'alert', style: S.errorBox },
                h('p', { style: S.errorText }, statusError),
                h('button', { type: 'button', style: S.button, onClick: () => { void fetchStatus(); } }, t('retry')),
              )
            : null,
          actionError !== null && actionError !== undefined
            ? h('div', { role: 'alert', style: S.errorBox }, h('p', { style: S.errorText }, actionError))
            : null,
          settingsNotice !== null && settingsNotice !== undefined
            ? h('p', { role: 'status', style: S.successText }, settingsNotice)
            : null,
          status !== null && status !== undefined && settings !== null
            ? h(
                'div',
                null,
                h(
                  'section',
                  { style: S.section, 'data-shengji-section': 'vault' },
                  h('h3', { style: S.h3 }, t('settings.vault')),
                  vault !== null
                    ? h(
                        'div',
                        { style: S.section },
                        h('code', { style: S.code, 'data-shengji-vault-path': '1' }, String(vault.path !== undefined ? vault.path : '')),
                        h('p', { style: S.help }, t('settings.vault.readonly')),
                        h(
                          'p',
                          { style: S.muted },
                          (vault.exists === true ? t('settings.vault.existsTrue') : t('settings.vault.existsFalse'))
                            + ' · '
                            + (vault.writable === true ? t('settings.vault.writableTrue') : t('settings.vault.writableFalse')),
                        ),
                        h(
                          'p',
                          { style: S.muted },
                          t('settings.vault.disk', {
                            size: formatBytes(Number(vault.bytes)),
                            files: Number.isFinite(Number(vault.fileCount)) ? Number(vault.fileCount) : 0,
                          }),
                        ),
                      )
                    : null,
                  missingVault
                    ? h(
                        'div',
                        { role: 'alert', style: S.warnBox },
                        h('p', { style: S.warnText }, t('settings.vault.missing')),
                        h('button', { type: 'button', style: S.button, onClick: () => { void fetchStatus(); } }, t('settings.recheck')),
                      )
                    : null,
                  h('h4', { style: S.h3 }, t('settings.issues')),
                  visibleIssues.length === 0
                    ? h('p', { style: S.muted }, t('settings.noIssues'))
                    : h(
                        'ul',
                        { style: S.issueList },
                        visibleIssues.map((issue, index) => h('li', { key: 'issue-' + String(index) }, issueText(issue))),
                      ),
                ),
                h(
                  'section',
                  { style: S.section, 'data-shengji-section': 'speech' },
                  h('h3', { style: S.h3 }, t('settings.speech')),
                  h(
                    'fieldset',
                    { style: S.fieldset },
                    h('legend', { style: S.legend }, t('settings.speech.radioLabel')),
                    h(
                      'label',
                      { style: S.radioLabel },
                      h('input', {
                        type: 'radio',
                        name: 'shengji-speech-provider',
                        value: 'local',
                        checked: settings.speechProvider === 'local',
                        onChange: () => selectSpeechProvider('local'),
                        disabled: settingsBusy,
                        'data-shengji': 'speech-local',
                      }),
                      t('settings.speech.local'),
                    ),
                    h(
                      'label',
                      { style: S.radioLabel },
                      h('input', {
                        type: 'radio',
                        name: 'shengji-speech-provider',
                        value: 'cloud',
                        checked: settings.speechProvider === 'cloud',
                        onChange: () => selectSpeechProvider('cloud'),
                        disabled: settingsBusy,
                        'data-shengji': 'speech-cloud',
                      }),
                      t('settings.speech.cloud'),
                    ),
                  ),
                  h('h4', { style: S.h3 }, t('settings.speech.providers')),
                  providerList.length === 0
                    ? h('p', { style: S.muted }, t('settings.speech.none'))
                    : h(
                        'ul',
                        { style: S.providerList },
                        providerList.map((provider, index) => h(
                          'li',
                          { key: 'provider-' + String(index) },
                          t('settings.speech.providerItem', {
                            id: String(provider.id !== undefined ? provider.id : ''),
                            location: String(provider.location !== undefined ? provider.location : ''),
                            phase: String(providerPhase(provider)),
                          }),
                        )),
                      ),
                  !localReady
                    ? h(
                        'div',
                        { role: 'status', style: S.warnBox },
                        h('p', { style: S.warnText }, t('settings.speech.localUnavailable')),
                        h('p', { style: S.help }, t('settings.speech.guidance')),
                      )
                    : h('p', { style: S.muted }, t('settings.speech.localReady')),
                ),
                h(
                  'section',
                  { style: S.section, 'data-shengji-section': 'auto' },
                  h('h3', { style: S.h3 }, t('settings.auto')),
                  h(
                    'label',
                    { style: S.switchRow },
                    h('input', {
                      type: 'checkbox',
                      role: 'switch',
                      'aria-checked': settings.autoAnalyze === true,
                      checked: settings.autoAnalyze === true,
                      onChange: (event) => requestAutoAnalyze(Boolean(event !== null && event !== undefined && event.target ? event.target.checked : false)),
                      'aria-label': t('settings.auto.label'),
                      disabled: settingsBusy,
                    }),
                    h('span', null, t('settings.auto.label')),
                  ),
                  h('p', { style: S.help }, t('settings.auto.note')),
                  h(
                    'p',
                    { style: S.muted },
                    model !== null && model !== undefined && typeof model.provider === 'string' && typeof model.model === 'string'
                      ? t('settings.auto.model', { provider: model.provider, model: model.model })
                      : t('settings.auto.noModel'),
                  ),
                ),
                h(
                  'section',
                  { style: S.section, 'data-shengji-section': 'index' },
                  h('h3', { style: S.h3 }, t('settings.rebuild')),
                  h(
                    'button',
                    { type: 'button', style: S.button, onClick: rebuildIndex, disabled: rebuildBusy },
                    rebuildBusy ? t('settings.rebuilding') : t('settings.rebuild'),
                  ),
                  rebuildCount !== null && rebuildCount !== undefined
                    ? h('p', { role: 'status', style: S.successText }, t('settings.rebuilt', { count: rebuildCount }))
                    : null,
                  h('p', { style: S.help }, t('settings.indexHelp')),
                ),
                h('p', { style: S.help }, t('settings.statusHelp')),
                h('p', { style: S.help }, t('settings.help')),
              )
            : null,
        );
      } else if (view === 'detail') {
        const backBar = h(
          'div',
          { style: S.viewBar },
          h('button', { type: 'button', style: S.button, onClick: () => setView('list') }, t('back')),
          h('h2', { style: S.h2 }, t('detail.title')),
          h('button', { type: 'button', style: S.button, onClick: reloadDetail }, t('refresh')),
        );

        if (detail === null || detail === undefined) {
          body = h(
            'div',
            null,
            backBar,
            detailError !== null && detailError !== undefined
              ? h(
                  'div',
                  { role: 'alert', style: S.errorBox },
                  h('p', { style: S.errorText }, detailError),
                  h('button', { type: 'button', style: S.button, onClick: reloadDetail }, t('retry')),
                )
              : h('p', { role: 'status', style: S.muted }, detailLoading ? t('detail.loading') : t('loading')),
          );
        } else {
          const library = detail.library;
          const manifest = detail.manifest === null || detail.manifest === undefined ? {} : detail.manifest;
          const transcript = detail.transcript === null || detail.transcript === undefined ? null : detail.transcript;
          const analysis = detail.analysis === null || detail.analysis === undefined ? null : detail.analysis;
          const manifestAudio = manifest.audio !== null && manifest.audio !== undefined
            && Array.isArray(manifest.audio.chunks) && manifest.audio.chunks.length > 0 ? manifest.audio : null;
          const hasAudio = manifestAudio !== null;
          const totalDurationMs = hasAudio ? (Number(manifestAudio.totalDurationMs) || 0) : 0;
          const processing = library.processing !== null && library.processing !== undefined
            ? library.processing : { state: 'unknown', error: null };
          const processError = processing.error !== null && processing.error !== undefined ? processing.error : null;
          const segments = transcript !== null && Array.isArray(transcript.segments) ? transcript.segments : [];
          const activeSegment = hasAudio ? segmentAt(segments, currentMs) : null;
          const markers = Array.isArray(manifest.markers) ? manifest.markers : [];
          const createdText = listDate(library.createdAt, localeId);
          const noteLabel = manifest.inputType === 'text' ? t('detail.body') : t('detail.note');
          const errorStep = processError !== null ? processError.step : null;
          const sections = [];

          sections.push(h(
            'div',
            { key: 'detail-top' },
            h(
              'div',
              { style: S.inlineRow },
              titleEditing
                ? h('input', {
                    type: 'text',
                    'data-shengji': 'title-input',
                    value: titleDraft,
                    placeholder: t('detail.titlePlaceholder'),
                    'aria-label': t('detail.editTitle'),
                    style: S.titleInput,
                    onChange: (event) => setTitleDraft(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
                    onKeyDown: (event) => {
                      if (event === null || event === undefined) return;
                      if (event.key === 'Enter') {
                        if (typeof event.preventDefault === 'function') event.preventDefault();
                        saveTitle();
                      } else if (event.key === 'Escape') {
                        if (typeof event.preventDefault === 'function') event.preventDefault();
                        cancelTitleEdit();
                      }
                    },
                  })
                : h('button', {
                    type: 'button',
                    'data-shengji': 'title-edit',
                    style: S.titleButton,
                    title: t('detail.editTitle'),
                    'aria-label': t('detail.editTitle'),
                    onClick: startTitleEdit,
                  }, String(library.title !== undefined ? library.title : '')),
              titleEditing
                ? h('button', { type: 'button', 'data-shengji': 'title-save', style: S.button, onClick: saveTitle, disabled: detailBusy }, t('detail.save'))
                : null,
              titleEditing
                ? h('button', { type: 'button', style: S.button, onClick: cancelTitleEdit }, t('cancel'))
                : null,
            ),
            h(
              'div',
              { style: S.inlineRow },
              h(
                'label',
                { style: S.field },
                h('span', { style: S.fieldLabel }, t('detail.kindLabel')),
                h(
                  'select',
                  {
                    'data-shengji': 'detail-kind',
                    style: S.select,
                    value: library.kind,
                    onChange: (event) => requestKindChange(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
                  },
                  h('option', { value: 'meeting' }, t('detail.kind.meeting')),
                  h('option', { value: 'idea' }, t('detail.kind.idea')),
                ),
              ),
              h(
                'p',
                { style: S.muted },
                (createdText.length > 0 ? t('detail.created', { date: createdText }) : '')
                  + (hasAudio ? ' · ' + t('detail.duration', { duration: formatClock(totalDurationMs) }) : ''),
              ),
              h(
                'p',
                { style: S.muted },
                h('span', { 'data-state': processing.state, style: badgeStyleFor(processing.state) }, t(stateLabelKey(processing.state))),
                ' · ',
                h('span', null, t('detail.selected', { id: String(library.id) })),
              ),
            ),
            processError !== null
              ? h(
                  'div',
                  { role: 'alert', style: S.errorBox },
                  h('p', { style: S.errorText }, String(processError.message !== undefined ? processError.message : '')),
                  h('p', { style: S.help }, String(processError.step) + ' · ' + String(processError.code)),
                )
              : null,
            detailError !== null && detailError !== undefined
              ? h(
                  'div',
                  { role: 'alert', style: S.errorBox },
                  h('p', { style: S.errorText }, detailError),
                  h('button', { type: 'button', style: S.button, onClick: reloadDetail }, t('retry')),
                )
              : null,
            detailActionError !== null && detailActionError !== undefined
              ? h('div', { role: 'alert', style: S.errorBox }, h('p', { style: S.errorText }, detailActionError))
              : null,
            detailNotice !== null && detailNotice !== undefined
              ? h('p', { role: 'status', style: S.successBox }, detailNotice)
              : null,
          ));

          if (hasAudio) {
            sections.push(h(
              'section',
              { key: 'player', style: S.section, 'data-shengji-section': 'player' },
              h('h3', { style: S.h3 }, t('detail.audio')),
              h(
                'div',
                { style: S.inlineRow },
                h(
                  'button',
                  { type: 'button', 'data-shengji': 'play', style: S.buttonPrimary, onClick: togglePlay },
                  playerMode === 'playing' ? t('detail.pause') : playerMode === 'paused' ? t('detail.resume') : t('detail.play'),
                ),
                h(
                  'span',
                  { style: S.muted, 'data-shengji': 'time' },
                  t('detail.time', { current: formatClock(currentMs), total: formatClock(totalDurationMs) }),
                ),
              ),
              h('input', {
                type: 'range',
                min: 0,
                max: totalDurationMs,
                step: 50,
                value: currentMs,
                'data-shengji': 'progress',
                'aria-label': t('detail.audioProgress'),
                style: S.range,
                onChange: seekFromRange,
              }),
              playerError !== null && playerError !== undefined
                ? h('div', { role: 'alert', style: S.errorBox }, h('p', { style: S.errorText }, playerError))
                : null,
            ));
          }

          sections.push(h(
            'section',
            { key: 'tags', style: S.section, 'data-shengji-section': 'tags' },
            h('h3', { style: S.h3 }, t('detail.tags')),
            h(
              'div',
              { style: S.chipRow },
              tagDraft.length === 0
                ? h('span', { style: S.muted }, t('detail.tags.empty'))
                : tagDraft.map((tag) => h(
                    'span',
                    { key: 'tag-' + String(tag), style: S.chip },
                    String(tag),
                    h('button', {
                      type: 'button',
                      'data-shengji': 'tag-remove',
                      'aria-label': t('detail.tag.remove', { tag: String(tag) }),
                      style: S.chipRemove,
                      onClick: () => removeTag(tag),
                    }, '×'),
                  )),
            ),
            h(
              'div',
              { style: S.inlineRow },
              h('input', {
                type: 'text',
                'data-shengji': 'tag-input',
                value: tagInput,
                placeholder: t('detail.tag.placeholder'),
                'aria-label': t('detail.tag.placeholder'),
                style: S.input,
                onChange: (event) => setTagInput(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
                onKeyDown: (event) => {
                  if (event !== null && event !== undefined && event.key === 'Enter') {
                    if (typeof event.preventDefault === 'function') event.preventDefault();
                    addTag();
                  }
                },
              }),
              h('button', { type: 'button', 'data-shengji': 'tag-add', style: S.button, onClick: addTag }, t('detail.tag.add')),
              h('button', { type: 'button', 'data-shengji': 'tag-save', style: S.buttonPrimary, onClick: saveTags, disabled: detailBusy }, t('detail.tag.save')),
            ),
          ));

          sections.push(h(
            'section',
            { key: 'note', style: S.section, 'data-shengji-section': 'note' },
            h(
              'label',
              { style: S.field },
              h('span', { style: S.fieldLabel }, noteLabel),
              h('textarea', {
                'data-shengji': 'note-input',
                'aria-label': noteLabel,
                value: noteDraft,
                placeholder: manifest.inputType === 'text' ? '' : t('detail.note.placeholder'),
                style: S.textarea,
                onChange: (event) => setNoteDraft(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
              }),
            ),
            h(
              'div',
              { style: S.inlineRow },
              h(
                'button',
                { type: 'button', 'data-shengji': 'note-save', style: S.buttonPrimary, onClick: saveNote, disabled: detailBusy },
                manifest.inputType === 'text' ? t('detail.bodySave') : t('detail.noteSave'),
              ),
            ),
          ));

          if (markers.length > 0) {
            sections.push(h(
              'section',
              { key: 'markers', style: S.section, 'data-shengji-section': 'markers' },
              h('h3', { style: S.h3 }, t('detail.markers')),
              h(
                'ul',
                { style: S.segList },
                markers.map((marker, index) => h(
                  'li',
                  { key: 'marker-' + String(index) },
                  hasAudio
                    ? h(
                        'button',
                        {
                          type: 'button',
                          'data-shengji-marker': String(marker.atMs),
                          style: S.linkButton,
                          onClick: () => seekTo(marker.atMs),
                        },
                        formatClock(marker.atMs) + '  ' + String(marker.text !== undefined ? marker.text : ''),
                      )
                    : h('span', { style: S.text }, formatClock(marker.atMs) + '  ' + String(marker.text !== undefined ? marker.text : '')),
                )),
              ),
            ));
          }

          if (transcript !== null) {
            const provider = transcript.provider !== null && transcript.provider !== undefined ? transcript.provider : null;
            sections.push(h(
              'details',
              { key: 'transcript', style: S.section, 'data-shengji-section': 'transcript' },
              h('summary', { style: S.summary }, t('detail.transcript')),
              provider !== null
                ? h(
                    'p',
                    { style: S.muted },
                    t('detail.provider', { id: String(provider.id) }) + ' · '
                      + (provider.location === 'cloud' ? t('detail.location.cloud') : t('detail.location.local')),
                  )
                : null,
              segments.length === 0
                ? h('p', { style: S.muted }, t('detail.transcript.empty'))
                : h(
                    'ol',
                    { style: S.segList },
                    segments.map((segment) => {
                      const isActive = activeSegment !== null && activeSegment !== undefined
                        && activeSegment.index === segment.index;
                      return h(
                        'li',
                        { key: 'seg-' + String(segment.index) },
                        h(
                          'button',
                          {
                            type: 'button',
                            'data-shengji-seg': String(segment.startMs),
                            'aria-current': isActive ? 'true' : undefined,
                            style: isActive ? S.segmentActive : S.segment,
                            onClick: () => seekTo(segment.startMs),
                          },
                          formatClock(segment.startMs) + '  ' + String(segment.text),
                        ),
                      );
                    }),
                  ),
            ));
          }

          if (analysis !== null) {
            const result = analysis.result !== null && analysis.result !== undefined ? analysis.result : {};
            const groups = [];
            const addGroup = (labelKey, content) => {
              groups.push(h(
                'div',
                { key: 'group-' + labelKey, style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('h4', { style: S.h3 }, t(labelKey)),
                content,
              ));
            };
            const addList = (labelKey, items, renderItem) => {
              const list = Array.isArray(items) ? items : [];
              if (list.length === 0) return;
              addGroup(labelKey, h(
                'ul',
                { style: S.subList },
                list.map((item, index) => h('li', { key: 'li-' + labelKey + '-' + String(index) }, renderItem(item, index))),
              ));
            };
            const itemText = (item) => String(item !== null && item !== undefined && item.text !== undefined ? item.text : item);
            if (analysis.template === 'idea') {
              if (typeof result.gist === 'string' && result.gist.length > 0) addGroup('detail.gist', h('p', { style: S.text }, result.gist));
              addList('detail.keyPoints', result.keyPoints, (item) => h('span', { style: S.text }, itemText(item)));
              addList('detail.nextSteps', result.nextSteps, (item) => h('span', { style: S.text }, itemText(item)));
              addList('detail.openQuestions', result.openQuestions, (item) => h('span', { style: S.text }, itemText(item)));
              addList('detail.quotes', result.quotes, (quote) => (quote !== null && quote !== undefined && typeof quote.startMs === 'number'
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-shengji-jump': String(quote.startMs),
                      style: S.linkButton,
                      onClick: () => seekTo(quote.startMs),
                    },
                    (hasAudio ? formatClock(quote.startMs) + '  ' : '') + itemText(quote),
                  )
                : h('span', { style: S.text }, itemText(quote))));
              addList('detail.tags', result.tags, (tag) => h('span', { style: S.chip }, String(tag)));
            } else {
              if (typeof result.summary === 'string' && result.summary.length > 0) addGroup('detail.summary', h('p', { style: S.text }, result.summary));
              addList('detail.chapters', result.chapters, (chapter) => (chapter !== null && chapter !== undefined && typeof chapter.startMs === 'number'
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-shengji-jump': String(chapter.startMs),
                      style: S.linkButton,
                      onClick: () => seekTo(chapter.startMs),
                    },
                    formatClock(chapter.startMs) + '  ' + String(chapter.title !== undefined ? chapter.title : ''),
                  )
                : h('span', { style: S.text }, String(chapter !== null && chapter !== undefined && chapter.title !== undefined ? chapter.title : ''))));
              addList('detail.decisions', result.decisions, (item) => h(
                'span',
                { style: S.text },
                (typeof item.atMs === 'number' ? formatClock(item.atMs) + '  ' : '') + itemText(item),
              ));
              addList('detail.actionItems', result.actionItems, (item) => h(
                'div',
                { style: S.inlineRow },
                h('span', { style: S.text }, String(item.task !== undefined ? item.task : '')),
                item.owner !== null && item.owner !== undefined
                  ? h('span', { style: S.muted }, t('detail.owner', { owner: String(item.owner) }))
                  : null,
                item.due !== null && item.due !== undefined
                  ? h('span', { style: S.muted }, t('detail.due', { due: String(item.due) }))
                  : null,
              ));
              addList('detail.openQuestions', result.openQuestions, (item) => h('span', { style: S.text }, itemText(item)));
              addList('detail.risks', result.risks, (item) => h('span', { style: S.text }, itemText(item)));
              addList('detail.highlights', result.highlights, (item) => (item !== null && item !== undefined && typeof item.atMs === 'number'
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-shengji-jump': String(item.atMs),
                      style: S.linkButton,
                      onClick: () => seekTo(item.atMs),
                    },
                    formatClock(item.atMs) + '  ' + itemText(item),
                  )
                : h('span', { style: S.text }, itemText(item))));
              addList('detail.tags', result.tags, (tag) => h('span', { style: S.chip }, String(tag)));
            }
            sections.push(h(
              'section',
              { key: 'analysis', style: S.section, 'data-shengji-section': 'analysis' },
              h('h3', { style: S.h3 }, t('detail.analysis')),
              h('p', { style: S.muted }, String(analysis.template !== undefined ? analysis.template : '') + ' · ' + String(analysis.model !== undefined ? analysis.model : '')),
              groups.length > 0 ? groups : h('p', { style: S.muted }, t('detail.analysis.empty')),
            ));
          } else {
            sections.push(h('p', { key: 'no-analysis', style: S.muted }, t('detail.analysis.empty')));
          }

          const actionButtons = [];
          if (hasAudio && errorStep === 'transcribe') {
            actionButtons.push(h('button', { key: 'retry-transcribe', type: 'button', style: S.buttonPrimary, onClick: sendRetranscribe, disabled: detailBusy }, t('detail.retryTranscribe')));
          }
          if (errorStep === 'analyze') {
            actionButtons.push(h('button', { key: 'retry-analyze', type: 'button', style: S.buttonPrimary, onClick: requestAnalyze, disabled: detailBusy }, t('detail.retryAnalyze')));
          }
          if (errorStep === 'index') {
            actionButtons.push(h('button', { key: 'retry-index', type: 'button', style: S.buttonPrimary, onClick: sendRebuildIndex, disabled: detailBusy }, t('detail.retryRebuild')));
          }
          if (transcript !== null || manifest.inputType === 'text') {
            actionButtons.push(h('button', { key: 'reanalyze', type: 'button', style: S.button, onClick: requestAnalyze, disabled: detailBusy }, t('detail.reanalyze')));
          }
          if (hasAudio) {
            actionButtons.push(h('button', { key: 'retranscribe', type: 'button', style: S.button, onClick: sendRetranscribe, disabled: detailBusy }, t('detail.retranscribe')));
          }
          actionButtons.push(h('button', { key: 'delete', type: 'button', style: S.button, onClick: askDelete }, t('detail.delete')));

          sections.push(h(
            'section',
            { key: 'actions', style: S.section, 'data-shengji-section': 'actions' },
            h('h3', { style: S.h3 }, t('detail.actions')),
            h('div', { style: S.inlineRow }, actionButtons),
          ));

          body = h('div', null, backBar, sections);
        }
      } else {
        const rows = items.map((item) => {
          const id = String(item.id);
          const title = typeof item.title === 'string' && item.title.length > 0 ? item.title : t('item.untitled');
          const duration = Number(item.durationMs);
          const hasDuration = item.durationMs !== null && item.durationMs !== undefined && Number.isFinite(duration) && duration > 0;
          const snippetText = item.snippet !== null && item.snippet !== undefined && typeof item.snippet.text === 'string'
            ? item.snippet.text
            : '';
          const itemError = item.error !== null && item.error !== undefined && typeof item.error.message === 'string'
            ? item.error.message
            : '';
          const needsAttention = item.state === 'needs_setup' || item.state === 'failed';
          return h(
            'li',
            {
              key: id,
              'data-shengji-item': id,
              style: S.row,
              role: 'button',
              tabIndex: 0,
              onClick: () => openDetail(id),
              onKeyDown: (event) => {
                if (event !== null && event !== undefined && (event.key === 'Enter' || event.key === ' ')) {
                  if (typeof event.preventDefault === 'function') event.preventDefault();
                  openDetail(id);
                }
              },
            },
            h(
              'div',
              { style: S.rowTop },
              h('span', { style: S.rowTitle }, title),
              h('span', { style: S.typeBadge }, t(rowTypeKey(item))),
            ),
            h(
              'div',
              { style: S.rowMeta },
              h('span', null, listDate(item.createdAt, localeId)),
              hasDuration ? h('span', null, formatClock(duration)) : null,
              h('span', { 'data-state': item.state, style: badgeStyleFor(item.state) }, t(stateLabelKey(item.state))),
            ),
            snippetText.length > 0 ? h('p', { style: S.snippet }, snippetText) : null,
            needsAttention
              ? h(
                  'div',
                  { style: S.attentionLine },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: S.button,
                      onClick: (event) => {
                        if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation();
                        openDetail(id);
                      },
                    },
                    t('filter.status.attention'),
                  ),
                  itemError.length > 0 ? h('span', { style: S.errorText }, itemError) : null,
                )
              : null,
          );
        });

        body = h(
          'div',
          null,
          pageNotice !== null && pageNotice !== undefined
            ? h('p', { role: 'status', style: S.successBox }, pageNotice)
            : null,
          statusError !== null && statusError !== undefined
            ? h(
                'div',
                { role: 'alert', style: S.errorBox },
                h('p', { style: S.errorText }, statusError),
                h('button', { type: 'button', style: S.button, onClick: () => { void fetchStatus(); } }, t('retry')),
              )
            : null,
          statusLoading && status === null
            ? h('p', { role: 'status', style: S.muted }, t('loading'))
            : null,
          counts !== null && counts.total === 0
            ? h(
                'div',
                { style: S.onboarding, role: 'region', 'aria-label': t('onboarding.title') },
                h('h2', { style: S.h2 }, t('onboarding.title')),
                h('p', { style: S.muted }, t('onboarding.body')),
                h('button', { type: 'button', style: S.button, onClick: openSettings }, t('onboarding.openSettings')),
              )
            : null,
          h(
            'div',
            { style: S.filters },
            h(
              'label',
              { style: S.field },
              h('span', { style: S.fieldLabel }, t('search.label')),
              h('input', {
                type: 'search',
                value: q,
                onChange: (event) => setQ(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
                placeholder: t('search.placeholder'),
                'aria-label': t('search.label'),
                'data-shengji': 'search',
                style: S.input,
              }),
            ),
            h(
              'label',
              { style: S.field },
              h('span', { style: S.fieldLabel }, t('filter.type.label')),
              h(
                'select',
                {
                  value: typeFilter,
                  onChange: (event) => setTypeFilter(event !== null && event !== undefined && event.target ? String(event.target.value) : 'all'),
                  'aria-label': t('filter.type.label'),
                  'data-shengji': 'type-filter',
                  style: S.select,
                },
                h('option', { value: 'all' }, t('filter.type.all')),
                h('option', { value: 'meeting' }, t('filter.type.meeting')),
                h('option', { value: 'idea' }, t('filter.type.idea')),
                h('option', { value: 'text' }, t('filter.type.text')),
              ),
            ),
            h(
              'label',
              { style: S.field },
              h('span', { style: S.fieldLabel }, t('filter.status.label')),
              h(
                'select',
                {
                  value: statusFilter,
                  onChange: (event) => setStatusFilter(event !== null && event !== undefined && event.target ? String(event.target.value) : 'all'),
                  'aria-label': t('filter.status.label'),
                  'data-shengji': 'status-filter',
                  style: S.select,
                },
                h('option', { value: 'all' }, t('filter.status.all')),
                h('option', { value: 'todo' }, t('filter.status.todo')),
                h('option', { value: 'working' }, t('filter.status.working')),
                h('option', { value: 'ready' }, t('filter.status.ready')),
                h('option', { value: 'attention' }, t('filter.status.attention')),
              ),
            ),
          ),
          listError !== null && listError !== undefined
            ? h(
                'div',
                { role: 'alert', style: S.errorBox },
                h('p', { style: S.errorText }, listError),
                h('button', { type: 'button', style: S.button, onClick: () => setReloadKey((value) => value + 1) }, t('retry')),
              )
            : null,
          listLoading ? h('p', { role: 'status', style: S.muted }, t('list.loading')) : null,
          !listLoading && listError === null && items.length === 0
            ? h('p', { style: S.empty }, hasFilters ? t('list.noMatch') : t('list.empty'))
            : null,
          items.length > 0 ? h('ul', { style: S.ul }, rows) : null,
          h('p', { style: S.muted }, t('list.count', { count: total })),
        );
      }

      const dialogs = [];

      if (noteOpen) {
        dialogs.push(h(
          'div',
          { key: 'note-dialog', style: S.overlay },
          h('div', { style: S.backdrop }),
          h(
            'div',
            {
              role: 'dialog',
              'aria-modal': true,
              'aria-label': t('note.title'),
              style: S.modal,
              tabIndex: -1,
              onKeyDown: (event) => {
                if (event !== null && event !== undefined && event.key === 'Escape') {
                  if (typeof event.preventDefault === 'function') event.preventDefault();
                  closeNote();
                }
              },
            },
            h('h2', { style: S.h2 }, t('note.title')),
            h(
              'label',
              { style: S.field },
              h('span', { style: S.fieldLabel }, t('note.label')),
              h('textarea', {
                autoFocus: true,
                required: true,
                value: noteText,
                onChange: (event) => setNoteText(event !== null && event !== undefined && event.target ? String(event.target.value) : ''),
                placeholder: t('note.placeholder'),
                'aria-label': t('note.label'),
                style: S.textarea,
              }),
            ),
            noteError !== null && noteError !== undefined
              ? h('p', { role: 'alert', style: S.errorText }, noteError)
              : null,
            h(
              'div',
              { style: S.modalActions },
              h('button', { type: 'button', style: S.button, onClick: closeNote, disabled: noteBusy }, t('cancel')),
              h(
                'button',
                {
                  type: 'button',
                  style: S.buttonPrimary,
                  onClick: submitNote,
                  disabled: noteBusy || noteText.trim().length === 0,
                },
                noteBusy ? t('note.submitting') : t('note.submit'),
              ),
            ),
          ),
        ));
      }

      if (confirmKind !== null && confirmKind !== undefined) {
        dialogs.push(h(ConfirmDialog, {
          key: 'confirm-dialog',
          kind: confirmKind,
          t,
          onCancel: () => setConfirmKind(null),
          onConfirm: confirmAction,
        }));
      }

      if (detailConfirm !== null && detailConfirm !== undefined) {
        let dialogTitle = '';
        let dialogMessage = '';
        if (detailConfirm.kind === 'kind') {
          dialogTitle = t('detail.kindConfirm.title');
          dialogMessage = t('detail.kindConfirm.message');
        } else if (detailConfirm.kind === 'kindConsent') {
          dialogTitle = t('detail.kindConsent.title');
          dialogMessage = t('detail.kindConsent.message');
        } else if (detailConfirm.kind === 'analyze') {
          dialogTitle = t('detail.analyzeConfirm.title');
          dialogMessage = t('detail.analyzeConfirm.message');
        } else if (detailConfirm.kind === 'delete') {
          dialogTitle = t('detail.deleteConfirm.title');
          dialogMessage = t('detail.deleteConfirm.message');
        }
        dialogs.push(h(
          'div',
          { key: 'detail-confirm-dialog', style: S.overlay },
          h('div', { style: S.backdrop }),
          h(
            'div',
            {
              role: 'dialog',
              'aria-modal': true,
              'aria-label': dialogTitle,
              style: S.modal,
              tabIndex: -1,
              onKeyDown: (event) => {
                if (event !== null && event !== undefined && event.key === 'Escape') {
                  if (typeof event.preventDefault === 'function') event.preventDefault();
                  setDetailConfirm(null);
                }
              },
            },
            h('h2', { style: S.h2 }, dialogTitle),
            h('p', { style: S.text }, dialogMessage),
            h(
              'div',
              { style: S.modalActions },
              h('button', { type: 'button', style: S.button, onClick: () => setDetailConfirm(null) }, t('cancel')),
              h('button', { type: 'button', style: S.buttonPrimary, onClick: confirmDetailDialog }, t('confirm')),
            ),
          ),
        ));
      }

      return h(
        'div',
        { style: S.root, 'data-shengji-view': view },
        header,
        body,
        dialogs.length > 0 ? dialogs : null,
      );
    }

    // ─── module face ───────────────────────────────────────────────────────

    let activeLocale = () => 'en';

    const pureHelpers = {
      formatClock,
      formatBytes,
      statusGroup,
      stateLabelKey,
      buildListQuery,
      listDate,
      segmentAt,
      locateChunk,
      ChunkPlayer,
    };

    return {
      inject: ['slots', 'locale'],
      __test: pureHelpers,
      apply(ctx) {
        activeLocale = () => {
          try {
            const snapshot = ctx.locale.getLocale();
            return snapshot !== null && snapshot !== undefined && typeof snapshot.active === 'string' && snapshot.active.length > 0
              ? snapshot.active
              : 'en';
          } catch (cause) {
            return 'en';
          }
        };

        ctx.effect(
          () => ctx.locale.register(NS, DICT),
          'shengji: dictionaries',
        );

        const t = ctx.locale.bind(NS);

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => t('panel'), locale: NS },
            ShengjiIcon,
          ),
        );

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, (props) => {
            const translator = props !== null && props !== undefined && typeof props.t === 'function' ? props.t : t;
            return h(
              ErrorBoundary,
              { t: translator },
              h(ShengjiRoot, { t: translator, localeId: activeLocale }),
            );
          }),
        );
      },
    };
  },
});
