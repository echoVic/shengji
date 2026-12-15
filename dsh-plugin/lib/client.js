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
        'detail.placeholder': '详情、编辑与播放将在后续更新中提供。',
        'detail.selected': '记录 ID：{id}',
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
        'detail.placeholder': 'Detail, editing, and playback are coming in a later update.',
        'detail.selected': 'Record ID: {id}',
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
        throw new Error(message);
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
      if (speech.selected === 'local' && speech.ready === false) return false;
      if (Array.isArray(speech.providers)) {
        const local = speech.providers.filter((provider) => provider !== null && provider !== undefined && provider.location === 'host-local');
        if (local.length > 0) {
          return local.some((provider) => READY_PHASES.indexOf(String(provider.phase)) >= 0);
        }
      }
      return speech.ready !== false;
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

      const statusSeq = useRef(0);
      const listSeq = useRef(0);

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
        body = h(
          'div',
          null,
          h('button', { type: 'button', style: S.button, onClick: () => setView('list') }, t('back')),
          h('h2', { style: S.h2 }, t('detail.title')),
          h('p', { style: S.muted }, t('detail.placeholder')),
          selectedId !== null && selectedId !== undefined
            ? h('p', { style: S.muted }, t('detail.selected', { id: String(selectedId) }))
            : null,
        );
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
