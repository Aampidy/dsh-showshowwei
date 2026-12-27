/**
 * 去 AI 味插件的浏览器半边：在 DSH 设置页和插件页的组合包设置里显示同一份
 * 配置，编辑执行模式和润色技能。页面只通过 /ai-deflavor/state 读写 Host 状态。
 */
window.__ModuleLoader__.load({
  id: 'dsh-showshowwei',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 文案命名空间。 */
    const NS = 'ai-deflavor'
    /** 与 Host 配置接口约定的路径。 */
    const STATE_URL = '/ai-deflavor/state'
    /** 与 Host 约定的润色标记接口。 */
    const MARKS_URL = '/ai-deflavor/marks'
    /** 与 Host 约定的润色进度接口。 */
    const POLISHING_URL = '/ai-deflavor/polishing'

    const zh = {
      nav: '去 AI 味',
      skills: '润色技能',
      skillsHint: '润色 agent 会用 skill 工具按顺序加载选中的技能，最多使用前 {max} 个。候选来自 .dsh/skills、~/.dsh/skills 和已安装的技能包。',
      tools: '按技能完整执行',
      toolsHint: '给润色 agent 文件读写和命令工具，让它真的跑技能里的脚本、读参考资料。会明显变慢；它沿用主会话的工作目录和权限，也能写这个工作区。主会话在远程执行主机上时退回快速改写。',
      model: '润色模型',
      modelHint: '润色子 agent 用哪个模型。默认跟随主对话；候选来自当前可用的 DSH 模型列表，按提供方分组。',
      modelField: '模型',
      followMain: '跟随主对话（沿用同一个提供方和模型）',
      effort: '推理强度',
      modelDefault: '模型默认',
      effortHint: '推理强度只列所选模型声明的等级；选「模型默认」时交给模型适配器决定。',
      modelUnavailable: '已保存但当前不可用：{provider} / {model}',
      effortUnavailable: '已保存但当前不可用：{effort}',
      modelListError: '读取模型列表失败，暂时不能更换模型；其它设置仍可保存。',
      modelEmpty: '当前没有可选的模型，检查一下 DSH 的模型设置。',
      modelFailures: '部分提供方读取模型列表失败：{message}',
      modelMissingHint: '这个选择不在当前模型列表里。保存后会继续使用，调用失败时保留原文。',
      modelUnsaved: '模型选择已修改，还没有保存。点击页面底部「保存」后才会写回配置并用于润色。',
      selected: '已选 {count}/{max}',
      loading: '读取中…',
      loadError: '读取配置失败：{message}',
      saveError: '保存失败：{message}',
      saved: '已保存，插件已重新载入。',
      saving: '保存中…',
      save: '保存',
      reset: '撤销修改',
      refresh: '刷新',
      dirty: '有未保存的修改',
      empty: '还没有可用技能。把技能放到 .dsh/skills/ 或 ~/.dsh/skills/ 后点「刷新」。',
      unavailable: '不可用',
      noSave: '当前环境不能保存插件配置，开关和选择不会生效。',
      limit: '最多选择 {max} 个技能。',
      reloadHint: '保存后插件会重载一次，正在进行的润色会回退为原文。',
      srcProject: '项目',
      srcUser: '用户',
      srcBundled: '内置',
      srcCustom: '自定义',
      srcRuntime: '运行时',
      srcOther: '技能',
      tag: '已润色',
      tagTime: '已润色 {seconds} 秒',
      tagTokens: '{tokens} tokens',
      tagTitle: '快速改写：只读技能说明，没有文件与命令工具；tokens 只算生成。',
      tagTitleDeep: '按技能完整执行：读了原文、跑了技能脚本；tokens 只算生成。',
      polishing: '正在润色回答',
      polishingElapsed: '已 {seconds} 秒',
      polishingOpen: '查看过程',
      polishingOpenLabel: '查看润色过程',
      polishingOpenHint: '在子 agent 会话中查看润色进行到哪一步',
    }

    const en = {
      nav: 'AI-flavor remover',
      skills: 'Polishing skills',
      skillsHint: 'The polishing agent loads the selected skills in order with the skill tool; at most the first {max} are used. Candidates come from .dsh/skills, ~/.dsh/skills, and installed skill packages.',
      tools: 'Run the skill fully',
      toolsHint: 'Give the polishing agent file and command tools so it can run the skill\'s scripts and read its references. Noticeably slower; it shares the conversation working directory and permissions, including write access to this workspace. On a remote execution host, it falls back to a quick rewrite.',
      model: 'Polishing model',
      modelHint: 'Which model the polishing subagent uses. Follow the conversation by default. Candidates are the currently available DSH models, grouped by provider.',
      modelField: 'Model',
      followMain: 'Follow the conversation (same provider and model)',
      effort: 'Reasoning effort',
      modelDefault: 'Model default',
      effortHint: 'Reasoning effort lists only the levels declared by the selected model. “Model default” leaves the effort to the model adapter.',
      modelUnavailable: 'Saved but currently unavailable: {provider} / {model}',
      effortUnavailable: 'Saved but currently unavailable: {effort}',
      modelListError: 'Could not read the model list; the model cannot be changed right now. Other settings can still be saved.',
      modelEmpty: 'No models are available right now. Check the DSH model settings.',
      modelFailures: 'Some providers failed to list models: {message}',
      modelMissingHint: 'This selection is not in the current model list. It will still be used; if the call fails, the original answer stays.',
      modelUnsaved: 'The model choice has changed but is not saved. Click Save at the bottom of the page to write it to the config and use it for polishing.',
      selected: '{count}/{max} selected',
      loading: 'Loading…',
      loadError: 'Could not read the configuration: {message}',
      saveError: 'Could not save: {message}',
      saved: 'Saved; the plugin reloaded.',
      saving: 'Saving…',
      save: 'Save',
      reset: 'Discard changes',
      refresh: 'Refresh',
      dirty: 'Unsaved changes',
      empty: 'No skills available. Put skills under .dsh/skills/ or ~/.dsh/skills/ and press Refresh.',
      unavailable: 'Unavailable',
      noSave: 'This environment cannot save plugin configuration; changes will not apply.',
      limit: 'Select at most {max} skills.',
      reloadHint: 'Saving reloads the plugin once; a polish in progress falls back to the original text.',
      srcProject: 'Project',
      srcUser: 'User',
      srcBundled: 'Built-in',
      srcCustom: 'Custom',
      srcRuntime: 'Runtime',
      srcOther: 'Skill',
      tag: 'Polished',
      tagTime: 'Polished {seconds}s',
      tagTokens: '{tokens} tokens',
      tagTitle: 'Quick rewrite: skill instructions only, no file or command tools; tokens count generated output.',
      tagTitleDeep: 'Full skill run: the agent read the draft and ran the skill scripts; tokens count generated output.',
      polishing: 'Polishing the answer',
      polishingElapsed: '{seconds}s elapsed',
      polishingOpen: 'View progress',
      polishingOpenLabel: 'View polishing progress',
      polishingOpenHint: 'Open the polishing subagent to watch its progress',
    }

    /** 技能来源对应的文案键。 */
    const SOURCE_LABELS = {
      'project-dsh': 'srcProject',
      'project-agents': 'srcProject',
      'user-dsh': 'srcUser',
      'user-agents': 'srcUser',
      bundled: 'srcBundled',
      custom: 'srcCustom',
      runtime: 'srcRuntime',
    }

    const CSS = `
      .adz { display:flex; flex-direction:column; gap:16px; color:var(--dsw-alias-label-primary); font-size:13px; line-height:1.5; }
      .adz-row { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
      .adz-title { font-weight:600; }
      .adz-hint { color:var(--dsw-alias-label-secondary); font-size:12px; margin-top:2px; }
      .adz-switch { width:40px; height:22px; border-radius:11px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); position:relative; cursor:pointer; padding:0; flex:none; transition:background .15s ease,border-color .15s ease; }
      .adz-switch[aria-checked="true"] { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
      .adz-switch:disabled { opacity:.55; cursor:default; }
      .adz-knob { position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-label-secondary); transition:transform .15s ease; }
      .adz-switch[aria-checked="true"] .adz-knob { background:var(--dsw-alias-bg-base); transform:translateX(18px); }
      .adz-section { display:flex; flex-direction:column; gap:8px; }
      .adz-section-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
      .adz-section-title { font-weight:600; }
      .adz-list { display:flex; flex-direction:column; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; overflow:hidden; background:var(--dsw-alias-bg-layer-1); }
      .adz-item { display:flex; align-items:flex-start; gap:10px; padding:10px 14px; border-top:1px solid var(--dsw-alias-border-l1); cursor:pointer; }
      .adz-item:first-child { border-top:none; }
      .adz-item:hover { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
      .adz-item input { margin:3px 0 0; accent-color:var(--dsw-alias-brand-primary); flex:none; }
      .adz-name { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
      .adz-source { margin-left:6px; color:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-size:11px; font-weight:400; }
      .adz-desc { color:var(--dsw-alias-label-secondary); font-size:12px; margin-top:2px; }
      .adz-empty { padding:16px; color:var(--dsw-alias-label-secondary); font-size:12px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; }
      .adz-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .adz-button { font:inherit; font-size:12px; padding:5px 12px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); cursor:pointer; }
      /* 主题里 brand-primary 是反相底色：浅色主题近黑、深色主题近白，文字必须用底色才算得清。 */
      .adz-button[data-variant="primary"] { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); }
      .adz-button:disabled { opacity:.5; cursor:default; }
      .adz-notice { font-size:12px; }
      .adz-notice[data-kind="error"] { color:var(--dsw-alias-state-error-primary); }
      .adz-notice[data-kind="ok"] { color:var(--dsw-alias-state-success-primary); }
      .adz-notice[data-kind="dirty"] { color:var(--dsw-alias-state-warn-primary); }
      .adz-fields { display:flex; flex-wrap:wrap; gap:10px 16px; align-items:flex-start; }
      .adz-field { display:flex; flex-direction:column; gap:4px; min-width:180px; }
      .adz-field-label { color:var(--dsw-alias-label-secondary); font-size:12px; }
      .adz-select { font:inherit; font-size:12px; max-width:320px; padding:5px 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
      .adz-select:disabled { opacity:.55; cursor:default; }
    `

    /** 取文案：先用界面语言，语言没覆盖时退回中文。 */
    function translate(translateText) {
      return (key, params) => {
        const injected = typeof translateText === 'function' ? translateText(key, params) : undefined
        const template = typeof injected === 'string' && injected !== key ? injected : (zh[key] ?? key)
        if (params === undefined || typeof template !== 'string') return template
        return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
      }
    }

    /** 读取 JSON 接口；非 2xx 时抛出带服务端说明的错误。 */
    async function getJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.message ?? `HTTP ${response.status}`)
      return body
    }

    /** 润色标记：短时间缓存，避免一次渲染给每条消息都发请求；并发请求合并成一个。 */
    let marksCache = { at: 0, marks: new Map() }
    let marksPending
    async function loadMarks(force) {
      if (!force && Date.now() - marksCache.at < 2000) return marksCache.marks
      if (marksPending === undefined) {
        marksPending = (async () => {
          const body = await getJson(MARKS_URL)
          const marks = new Map()
          for (const item of Array.isArray(body?.messages) ? body.messages : []) {
            if (typeof item === 'string') marks.set(item, {})
            else if (item !== null && typeof item === 'object' && typeof item.id === 'string') {
              marks.set(item.id, {
                ...(Number.isFinite(item.ms) ? { ms: item.ms } : {}),
                ...(Number.isFinite(item.tokens) ? { tokens: item.tokens } : {}),
                ...(item.deep === true ? { deep: true } : {}),
              })
            }
          }
          marksCache = { at: Date.now(), marks }
          return marks
        })()
        marksPending.then(() => { marksPending = undefined }, () => { marksPending = undefined })
      }
      return marksPending
    }

    /** 正在润色的会话：键是会话 id，值是该次润色的开始时间和子会话地址。 */
    let polishingPending
    async function loadPolishing() {
      if (polishingPending === undefined) {
        polishingPending = (async () => {
          const body = await getJson(POLISHING_URL)
          const sessions = new Map()
          for (const item of Array.isArray(body?.sessions) ? body.sessions : []) {
            if (item !== null && typeof item === 'object' && typeof item.id === 'string') {
              const target = item.target
              const validTarget = target !== null && typeof target === 'object'
                && typeof target.parentSessionId === 'string'
                && typeof target.childSessionId === 'string'
                && (target.mode === 'one-shot' || target.mode === 'continuable' || target.mode === 'unknown')
              sessions.set(item.id, {
                startedAt: Number.isFinite(item.startedAt) ? item.startedAt : undefined,
                ...(validTarget ? { target } : {}),
              })
            }
          }
          return sessions
        })()
        polishingPending.then(() => { polishingPending = undefined }, () => { polishingPending = undefined })
      }
      return polishingPending
    }

    /** 已润色回答的标签样式：贴在操作栏最右边。 */
    const TAG_STYLE = {
      order: 9999,
      marginLeft: 'auto',
      alignSelf: 'center',
      padding: '0 6px',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: '999px',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: '11px',
      lineHeight: '16px',
      whiteSpace: 'nowrap',
    }

    /** 千位以上的 token 缩成 1.2k，标签一行放得下。 */
    function formatTokens(value) {
      return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)
    }

    /** 复制润色模型选择，避免把 state 对象直接改掉。 */
    function cloneModel(value) {
      if (value === null || typeof value !== 'object') return null
      return {
        provider: value.provider,
        model: value.model,
        ...(typeof value.reasoningEffort === 'string' && value.reasoningEffort !== ''
          ? { reasoningEffort: value.reasoningEffort }
          : {}),
      }
    }

    /** 从接口状态生成本地草稿。 */
    function draftOf(data) {
      return {
        skills: Array.isArray(data.skills) ? [...data.skills] : [],
        tools: data.tools !== false,
        model: cloneModel(data.model),
      }
    }

    /** 比较两份润色模型选择是否一致。 */
    function sameModel(left, right) {
      if (left === null || right === null) return left === right
      return left.provider === right.provider
        && left.model === right.model
        && (left.reasoningEffort ?? '') === (right.reasoningEffort ?? '')
    }

    /** 下拉选项用的稳定模型键。 */
    function modelKey(provider, model) {
      return JSON.stringify([provider, model])
    }

    /** 给润色过的最终回答加一个小标签；没有标记就不渲染。 */
    function PolishedTag(props) {
      const t = translate(props.t)
      // null 表示还没确认润色；结果带上 messageId，只在同一条消息上显示。
      const [result, setResult] = React.useState(null)
      const messageId = props.messageId
      React.useEffect(() => {
        if (typeof messageId !== 'string' || messageId === '') return undefined
        let active = true
        let timer
        const check = async (force) => {
          try {
            const marks = await loadMarks(force)
            if (!active) return
            if (marks.has(messageId)) {
              setResult({ messageId, mark: marks.get(messageId) ?? {} })
              return
            }
            // 标记可能刚写下，稍后重取一次；历史消息重取也只是一次请求。
            if (!force) timer = setTimeout(() => { void check(true) }, 1200)
          } catch {
            // 拿不到标记就按未润色处理，不影响阅读。
          }
        }
        void check(false)
        return () => {
          active = false
          if (timer !== undefined) clearTimeout(timer)
        }
      }, [messageId])
      const polished = result !== null && result.messageId === messageId ? result.mark : null
      if (polished === null) return null
      const parts = []
      if (Number.isFinite(polished.ms)) parts.push(t('tagTime', { seconds: (polished.ms / 1000).toFixed(1) }))
      if (Number.isFinite(polished.tokens)) parts.push(t('tagTokens', { tokens: formatTokens(polished.tokens) }))
      const label = parts.length === 0 ? t('tag') : parts.join(' · ')
      const title = polished.deep === true ? t('tagTitleDeep') : t('tagTitle')
      return h('span', { style: TAG_STYLE, title }, label)
    }

    /** 润色状态条：沿用宿主 Goal 条的尺寸和层次，整条可点开这次润色的子会话。 */
    const POLISHING_CSS = `
      .adz-polish-dock {
        box-sizing:border-box;
        width:calc(
          100% -
          var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) -
          var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) -
          var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset)
        );
        margin:0 auto;
      }
      .adz-polish-bar {
        --dsw-elevation-stroke-color:var(--dsw-alias-border-l1);
        position:relative;
        isolation:isolate;
        box-sizing:border-box;
        display:flex;
        align-items:center;
        gap:10px;
        width:100%;
        max-width:calc(
          var(--dsh-composer-card-max-width) -
          var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) -
          var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset)
        );
        height:36px;
        margin:0 auto;
        padding:4px 6px 4px 12px;
        border:0;
        border-radius:var(--dsw-radius-md);
        box-shadow:var(--dsw-elevation-panel);
        background:transparent;
        color:var(--dsw-alias-label-primary);
        font:inherit;
        text-align:left;
        cursor:default;
      }
      .adz-polish-bar::before {
        position:absolute;
        z-index:-1;
        inset:0;
        border-radius:inherit;
        background:var(--dsw-specific-menu);
        backdrop-filter:var(--dsw-menu-backdrop-filter);
        content:'';
        pointer-events:none;
      }
      .adz-polish-bar::after {
        position:absolute;
        inset:0;
        border-radius:inherit;
        box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2);
        content:'';
        opacity:0;
        pointer-events:none;
        transition:opacity .12s ease;
      }
      .adz-polish-bar:not(:disabled) { cursor:pointer; }
      .adz-polish-bar:not(:disabled):hover::after { opacity:1; }
      .adz-polish-bar:focus-visible {
        outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset:-2px;
      }
      .adz-polish-spinner {
        box-sizing:border-box;
        flex:none;
        width:14px;
        height:14px;
        border:1.5px solid color-mix(in srgb, var(--dsw-alias-label-deep-diving, var(--dsw-alias-brand-primary)) 24%, transparent);
        border-top-color:var(--dsw-alias-label-deep-diving, var(--dsw-alias-brand-primary));
        border-radius:50%;
        animation:adz-polish-spin .9s linear infinite;
      }
      .adz-polish-copy {
        display:flex;
        align-items:baseline;
        gap:8px;
        flex:1 1 auto;
        min-width:0;
        white-space:nowrap;
      }
      .adz-polish-label {
        overflow:hidden;
        font-size:13px;
        font-weight:500;
        line-height:24px;
        text-overflow:ellipsis;
      }
      .adz-polish-elapsed {
        flex:none;
        color:var(--dsw-alias-label-secondary);
        font-size:12px;
        line-height:18px;
        font-variant-numeric:tabular-nums;
      }
      .adz-polish-action {
        display:inline-flex;
        flex:none;
        align-items:center;
        gap:2px;
        height:28px;
        padding:0 8px;
        border-radius:var(--dsw-radius-sm);
        color:var(--dsw-alias-label-secondary);
        font-size:13px;
        line-height:24px;
        white-space:nowrap;
        transition:background .12s ease,color .12s ease;
      }
      .adz-polish-action-icon { transition:transform .12s ease; }
      .adz-polish-bar:not(:disabled):hover .adz-polish-action {
        background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
        color:var(--dsw-alias-label-primary);
        text-decoration:underline;
        text-underline-offset:3px;
      }
      .adz-polish-bar:not(:disabled):hover .adz-polish-action-icon { transform:translateX(2px); }
      .adz-polish-sr {
        position:absolute;
        width:1px;
        height:1px;
        margin:-1px;
        padding:0;
        overflow:hidden;
        border:0;
        clip:rect(0 0 0 0);
        white-space:nowrap;
      }
      @keyframes adz-polish-spin { to { transform:rotate(360deg); } }
      @keyframes adz-polish-enter { from { opacity:0; transform:translateY(2px); } }
      @media (prefers-reduced-motion:no-preference) {
        .adz-polish-dock { animation:adz-polish-enter .16s cubic-bezier(.2,.8,.2,1); }
      }
      @media (prefers-reduced-motion:reduce) {
        .adz-polish-spinner { animation:none; }
        .adz-polish-action-icon { transition:none; }
      }
    `

    /** 润色进行中的状态条：秒数每秒递增，整条点开这次润色的子会话。 */
    function PolishingNotice(props) {
      const t = translate(props.t)
      const sessionId = props.sessionId
      // null 表示这个会话没在润色；有值表示正在润色，带开始时间和可选的子会话地址。
      const [polishing, setPolishing] = React.useState(null)
      const [now, setNow] = React.useState(0)
      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        let active = true
        let timer
        const tick = async () => {
          try {
            const sessions = await loadPolishing()
            if (!active) return
            setPolishing(sessions.get(sessionId) ?? null)
            setNow(Date.now())
          } catch {
            if (active) setPolishing(null)
          }
          if (active) timer = setTimeout(() => { void tick() }, 1000)
        }
        void tick()
        return () => {
          active = false
          if (timer !== undefined) clearTimeout(timer)
        }
      }, [sessionId])
      if (polishing === null) return null
      const startedAt = polishing.startedAt
      const seconds = Number.isFinite(startedAt) && now > 0
        ? Math.max(1, Math.round((now - startedAt) / 1000))
        : undefined
      const canOpen = polishing.target !== undefined && typeof props.openTarget === 'function'
      return h('div', { className: 'adz-polish-dock' },
        h('style', null, POLISHING_CSS),
        h('button', {
          type: 'button',
          className: 'adz-polish-bar',
          disabled: !canOpen,
          ...(canOpen ? {
            title: t('polishingOpenHint'),
            'aria-label': t('polishingOpenLabel'),
            onClick: () => { props.openTarget(polishing.target) },
          } : {}),
        },
          h('span', { className: 'adz-polish-spinner', 'aria-hidden': 'true' }),
          h('span', { className: 'adz-polish-copy' },
            h('span', { className: 'adz-polish-label' }, t('polishing')),
            seconds === undefined
              ? null
              : h('span', { className: 'adz-polish-elapsed', 'aria-hidden': 'true' },
                t('polishingElapsed', { seconds }))),
          canOpen
            ? h('span', { className: 'adz-polish-action', 'aria-hidden': 'true' },
              t('polishingOpen'),
              h('svg', {
                className: 'adz-polish-action-icon',
                width: 14,
                height: 14,
                viewBox: '0 0 16 16',
                fill: 'none',
              }, h('path', {
                d: 'M6 3.5 10.5 8 6 12.5',
                stroke: 'currentColor',
                strokeWidth: 1.5,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              })))
            : null),
        h('span', {
          className: 'adz-polish-sr',
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
        }, t('polishing')))
    }

    /** 设置页组件：本地草稿 + 一次保存。 */
    function ConfigPage(props) {
      const t = translate(props.t)
      const [state, setState] = React.useState({ status: 'loading', data: null, error: null })
      const [draft, setDraft] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const loadSeq = React.useRef(0)

      const applyData = React.useCallback((data) => {
        setState({ status: 'ready', data, error: null })
        setDraft(draftOf(data))
      }, [])

      const load = React.useCallback(async () => {
        const seq = ++loadSeq.current
        setState(current => ({ ...current, status: 'loading', error: null }))
        try {
          const data = await getJson(STATE_URL)
          if (seq === loadSeq.current) applyData(data)
        } catch (error) {
          if (seq !== loadSeq.current) return
          setState({ status: 'error', data: null, error: String(error?.message ?? error) })
          setDraft(null)
        }
      }, [applyData])

      React.useEffect(() => {
        void load()
      }, [load])

      const data = state.data
      const loading = state.status === 'loading'
      const canEdit = draft !== null && data !== null && data.canSave === true && !saving && !loading
      const max = data !== null && Number.isSafeInteger(data.maxSkills) ? data.maxSkills : 3
      const dirty = data !== null && draft !== null
        && (draft.tools !== (data.tools !== false)
          || !sameModel(draft.model, data.model ?? null)
          || draft.skills.length !== data.skills.length
          || draft.skills.some((name, index) => name !== data.skills[index]))

      const save = async () => {
        if (draft === null || data === null || !canEdit) return
        setSaving(true)
        setNotice(null)
        try {
          const response = await fetch(STATE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ skills: draft.skills, tools: draft.tools, model: draft.model }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok) throw new Error(body?.message ?? `HTTP ${response.status}`)
          applyData(body)
          setNotice({ kind: 'ok', text: t('saved') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveError', { message: String(error?.message ?? error) }) })
        } finally {
          setSaving(false)
        }
      }

      const toggleTools = () => {
        if (!canEdit) return
        setDraft(current => ({ ...current, tools: current.tools !== true }))
        setNotice(null)
      }

      const toggleSkill = (name) => {
        if (!canEdit || draft === null) return
        if (draft.skills.includes(name)) {
          setDraft({ ...draft, skills: draft.skills.filter(item => item !== name) })
          setNotice(null)
          return
        }
        if (draft.skills.length >= max) {
          setNotice({ kind: 'error', text: t('limit', { max }) })
          return
        }
        setDraft({ ...draft, skills: [...draft.skills, name] })
        setNotice(null)
      }

      const reset = () => {
        if (data === null) return
        setDraft(draftOf(data))
        setNotice(null)
      }

      /** 一行开关：标题、说明和一个开关按钮。 */
      const switchRow = (title, hint, checked, onToggle) => h('div', { className: 'adz-row' },
        h('div', null,
          h('div', { className: 'adz-title' }, title),
          h('div', { className: 'adz-hint' }, hint)),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': title,
          className: 'adz-switch',
          disabled: !canEdit,
          onClick: onToggle,
        }, h('span', { className: 'adz-knob' })))

      const toolsRow = draft === null
        ? null
        : switchRow(t('tools'), t('toolsHint'), draft.tools === true, toggleTools)

      const models = data !== null && data.models !== null && typeof data.models === 'object'
        && !Array.isArray(data.models) ? data.models : null
      const modelGroups = Array.isArray(models?.groups) ? models.groups : []
      const modelFailures = Array.isArray(models?.failures) ? models.failures : []
      const selectedDefinition = draft === null || draft.model === null
        ? undefined
        : modelGroups.find(group => group.id === draft.model.provider)
          ?.models?.find(item => item.id === draft.model.model)
      const selectedEfforts = Array.isArray(selectedDefinition?.reasoning?.efforts)
        ? selectedDefinition.reasoning.efforts
        : []

      /** 换模型时丢掉旧模型的推理强度，让新模型用自己的默认值。 */
      const chooseModel = (value) => {
        if (!canEdit || draft === null) return
        if (value === '') {
          setDraft({ ...draft, model: null })
          setNotice(null)
          return
        }
        let parsed
        try {
          parsed = JSON.parse(value)
        } catch {
          return
        }
        if (!Array.isArray(parsed) || parsed.length !== 2) return
        const [provider, modelId] = parsed
        const target = modelGroups.find(group => group.id === provider)?.models?.find(item => item.id === modelId)
        if (target === undefined) return
        setDraft({ ...draft, model: { provider, model: modelId } })
        setNotice(null)
      }

      /** 改推理强度；选「模型默认」时去掉这个字段。 */
      const chooseEffort = (value) => {
        if (!canEdit || draft === null || draft.model === null) return
        const next = { provider: draft.model.provider, model: draft.model.model }
        if (value !== '') next.reasoningEffort = value
        setDraft({ ...draft, model: next })
        setNotice(null)
      }

      let modelSection = null
      if (data !== null && draft !== null) {
        const active = draft.model
        const missingRoute = active !== null && selectedDefinition === undefined
        const savedEffort = active?.reasoningEffort
        const missingEffort = typeof savedEffort === 'string'
          && !selectedEfforts.some(effort => effort.id === savedEffort)

        const modelOptions = [h('option', { key: '__follow', value: '' }, t('followMain'))]
        if (missingRoute) {
          modelOptions.push(h('option', {
            key: '__missing',
            value: modelKey(active.provider, active.model),
          }, t('modelUnavailable', { provider: active.provider, model: active.model })))
        }
        for (const group of modelGroups) {
          const items = Array.isArray(group.models) ? group.models : []
          if (items.length === 0) continue
          modelOptions.push(h('optgroup', { key: group.id, label: group.name ?? group.id },
            items.map(item => h('option', { key: item.id, value: modelKey(group.id, item.id) }, item.name ?? item.id))))
        }

        const modelSelect = h('label', { className: 'adz-field' },
          h('span', { className: 'adz-field-label' }, t('modelField')),
          h('select', {
            className: 'adz-select',
            value: active === null ? '' : modelKey(active.provider, active.model),
            disabled: !canEdit,
            onChange: event => chooseModel(event.target.value),
          }, modelOptions))

        let effortField = null
        if (active !== null && (selectedEfforts.length > 0 || typeof savedEffort === 'string')) {
          const effortOptions = [h('option', { key: '__default', value: '' }, t('modelDefault'))]
          for (const effort of selectedEfforts) {
            effortOptions.push(h('option', { key: effort.id, value: effort.id }, effort.name ?? effort.id))
          }
          if (missingEffort) {
            effortOptions.push(h('option', { key: '__missing', value: savedEffort },
              t('effortUnavailable', { effort: savedEffort })))
          }
          effortField = h('label', { className: 'adz-field' },
            h('span', { className: 'adz-field-label' }, t('effort')),
            h('select', {
              className: 'adz-select',
              value: typeof savedEffort === 'string' ? savedEffort : '',
              disabled: !canEdit,
              onChange: event => chooseEffort(event.target.value),
            }, effortOptions))
        }

        const failureMessage = modelFailures
          .map(item => `${item.name ?? item.id ?? ''} · ${item.message ?? ''}`)
          .join('；')

        modelSection = h('div', { className: 'adz-section' },
          h('div', { className: 'adz-section-title' }, t('model')),
          h('div', { className: 'adz-hint' }, t('modelHint')),
          models === null
            ? h('div', { className: 'adz-notice', 'data-kind': 'error' }, t('modelListError'))
            : null,
          modelFailures.length > 0
            ? h('div', { className: 'adz-notice', 'data-kind': 'dirty' },
              t('modelFailures', { message: failureMessage }))
            : null,
          models !== null && modelGroups.length === 0 && modelFailures.length === 0
            ? h('div', { className: 'adz-hint' }, t('modelEmpty'))
            : null,
          h('div', { className: 'adz-fields' }, modelSelect, effortField),
          !sameModel(draft.model, data.model ?? null)
            ? h('div', { className: 'adz-notice', 'data-kind': 'dirty' }, t('modelUnsaved'))
            : null,
          missingRoute
            ? h('div', { className: 'adz-hint' }, t('modelMissingHint'))
            : null,
          effortField !== null
            ? h('div', { className: 'adz-hint' }, t('effortHint'))
            : null)
      }

      let body
      if (state.status === 'loading' && data === null) {
        body = h('div', { className: 'adz-empty' }, t('loading'))
      } else if (state.status === 'error') {
        body = h('div', { className: 'adz-section' },
          h('div', { className: 'adz-notice', 'data-kind': 'error' }, t('loadError', { message: state.error ?? '' })),
          h('button', { type: 'button', className: 'adz-button', disabled: saving, onClick: () => { void load() } }, t('refresh')))
      } else if (data !== null && draft !== null) {
        const available = Array.isArray(data.available) ? data.available : []
        const missing = draft.skills
          .filter(name => !available.some(item => item.name === name))
          .map(name => ({ name, description: '', missing: true }))
        const rows = [...available, ...missing]
        body = h('div', { className: 'adz-section' },
          h('div', { className: 'adz-section-head' },
            h('div', { className: 'adz-section-title' }, t('skills')),
            h('button', { type: 'button', className: 'adz-button', disabled: saving || loading, onClick: () => { void load() } }, t('refresh'))),
          h('div', { className: 'adz-hint' }, t('skillsHint', { max })),
          data.canSave === false
            ? h('div', { className: 'adz-notice', 'data-kind': 'error' }, t('noSave'))
            : null,
          rows.length === 0
            ? h('div', { className: 'adz-empty' }, t('empty'))
            : h('div', { className: 'adz-list' }, rows.map(item => {
              const selected = draft.skills.includes(item.name)
              const sourceLabel = item.missing === true
                ? t('unavailable')
                : t(SOURCE_LABELS[item.source] ?? 'srcOther')
              return h('label', { key: item.name, className: 'adz-item' },
                h('input', {
                  type: 'checkbox',
                  checked: selected,
                  disabled: !canEdit,
                  onChange: () => { toggleSkill(item.name) },
                }),
                h('div', null,
                  h('div', null,
                    h('span', { className: 'adz-name' }, item.name),
                    h('span', { className: 'adz-source' }, sourceLabel)),
                  item.description === undefined || item.description === ''
                    ? null
                    : h('div', { className: 'adz-desc' }, item.description)))
            })),
          h('div', { className: 'adz-actions' },
            h('button', {
              type: 'button',
              className: 'adz-button',
              'data-variant': 'primary',
              disabled: !canEdit || !dirty,
              onClick: () => { void save() },
            }, saving ? t('saving') : t('save')),
            h('button', { type: 'button', className: 'adz-button', disabled: !canEdit || !dirty || saving, onClick: reset }, t('reset')),
            h('div', { className: 'adz-hint' }, t('selected', { count: draft.skills.length, max }))),
          h('div', { className: 'adz-hint' }, t('reloadHint')))
      } else {
        body = null
      }

      const noticeNode = notice !== null
        ? h('div', { className: 'adz-notice', 'data-kind': notice.kind }, notice.text)
        : (dirty ? h('div', { className: 'adz-notice', 'data-kind': 'dirty' }, t('dirty')) : null)

      return h('div', { className: 'adz' },
        h('style', null, CSS),
        modelSection,
        toolsRow,
        body,
        noticeNode)
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ai-deflavor: 文案')
        // 用当前界面语言取词条；绑定不到时页面退回中文。
        let translateText
        try {
          translateText = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : undefined
        } catch {
          translateText = undefined
        }
        const configPage = props => h(ConfigPage, { ...props, t: translateText })
        // 插件页的组合包设置里直接显示同一份表单，不用再进入组件。
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-showshowwei',
          locale: NS,
        }, configPage))
        // 注册设置分区；插件管理器会自动把同一页挂到对应的插件行上。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'ai-deflavor',
          order: 30,
          label: () => (typeof translateText === 'function' ? translateText('nav') : '去 AI 味'),
          locale: NS,
        }, configPage))
        // 每条最终回答的操作栏里加「已润色」标签。
        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'ai-deflavor',
          order: 5,
        }, props => h(PolishedTag, { ...props, t: translateText })))
        // 润色期间在输入框上方给一句提示，避免看起来像断连。
        const uiWorkspace = ctx.get('uiWorkspace')
        const openTarget = typeof uiWorkspace?.openSession === 'function'
          ? (target) => {
            try {
              uiWorkspace.openSession(target)
            } catch (error) {
              console.warn('[ai-deflavor] 打开润色子会话失败：', error)
            }
          }
          : undefined
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'ai-deflavor',
          order: 10,
        }, props => h(PolishingNotice, { ...props, t: translateText, openTarget })))
      },
    }
  },
})
