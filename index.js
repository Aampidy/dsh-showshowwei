/**
 * 去 AI 味：助手最终回答写入会话日志前，先交给一个独立的润色 agent 改写。
 *
 * 拦截点是 `llm/stream`。最终回答（没有工具调用、正常结束）的文本块会被暂时
 * 扣下，等润色 agent 返回后，用改写后的文本替换成一个文本块再放行，因此会话
 * 日志、界面和后续上下文看到的都是润色后的回答，原文不会出现。
 *
 * 主 agent 的系统提示词、工具和上下文完全不变。润色失败、超时、原文不适合
 * 改动或配置关闭时，原样放行，回答不受影响。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'ai-deflavor'

/** 依赖由 dsh 提供的会话与模型能力；缺失时插件保持不激活。 */
export const inject = ['llm', 'agents']

/** 配置与技能目录共用的 HTTP 路径（由同一个处理函数响应）。 */
const STATE_PATH = '/ai-deflavor/state'
/** 润色标记接口：返回被润色过的消息 id。 */
const MARKS_PATH = '/ai-deflavor/marks'
/** 跨重启保存的润色标记文件名，放在 dsh 主目录下。 */
const MARKS_FILE = 'ai-deflavor-marks.json'
/** 最多保留多少条标记，避免文件无限增长。 */
const MAX_MARKS = 500
/** 单次润色的最长等待时间；超时回退原文，避免卡住主回答。 */
const POLISH_TIMEOUT_MS = 90_000
/** 超过这个长度的原文不润色，避免润色 agent 截断。 */
const MAX_ANSWER_CHARS = 24_000
/** 少于这个长度的散文没有润色价值。 */
const MIN_PROSE_CHARS = 60
/** 最多交给润色 agent 的技能数，防止提示词膨胀。 */
const MAX_SKILLS = 3
/** 配置接口允许的请求体上限。 */
const MAX_BODY_BYTES = 64 * 1024

/** 润色 agent 的完整系统提示词（它会替换该 agent 原有的全部提示词段落）。 */
const SYSTEM_PROMPT = `你是一名中文文字编辑，负责把 AI 助手已经写好的回答改写成自然、清楚、像人写的文字，同时原样保留技术内容。

只输出改写后的正文。不要解释、不要前言、不要后记、不要"以下是"之类的引导语，也不要用代码块把整篇回答包起来。

改写时的硬性要求：
1. 保留原文的全部事实、数字、单位、结论和确定程度，不新增、不删减、不夸大。
2. 原样保留 Markdown 结构：标题层级、列表、表格、链接、引用、代码块和行内代码；代码块里的内容一个字都不改。
3. 原样保留文件名、路径、命令、URL、接口名、变量名和专有名词。
4. 保持原文语言：中文回答仍是中文，英文回答仍是英文。
5. 不要给原文添加它没有的标题、导语或结尾总结。
6. 只调整散文部分；原文几乎不需要改时，原样输出。

散文改写目标：
- 删掉空泛的套话、客套和总结性废话。
- 去掉机械排比、同构三连和"首先/其次/最后"式模板。
- 少堆抽象名词，多写具体动作和事实。
- 句子长短交错，不要每句一个模子。
- 把"我们可以""建议您"改成直接说做什么。
- 少用冒号、"——""值得注意的是""总的来说"。`

/** 把用户选中的技能和原文拼成润色 agent 的输入。 */
function buildUserPrompt(answer, skillText) {
  const parts = []
  if (skillText.length > 0) {
    parts.push('先按下面的技能说明处理。技能说明与系统要求冲突时，以技能说明为准：', '', skillText, '')
  }
  parts.push('下面是需要改写的助手回答，只输出改写后的正文：', '', '<<<<<<< 回答原文开始', answer, '>>>>>>> 回答原文结束')
  return parts.join('\n')
}

/** 构造一条可写入会话的用户消息。 */
function userMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  })
}

/** 读取插件配置并给出稳定默认值。 */
function normalizeSettings(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const skills = Array.isArray(source.skills)
    ? [...new Set(source.skills.filter(name => typeof name === 'string' && name.trim() !== '').map(name => name.trim()))]
    : []
  return { enabled: source.enabled !== false, skills }
}

/** 取一条消息里的纯文本，用来和润色结果比对。 */
function messageText(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('\n\n')
}

/**
 * 记录哪些回答是润色 agent 改写的，供界面打标签。
 *
 * 润色结果先按会话暂存，等这条回答真正写进会话日志时再换成消息 id；
 * 标记落盘到 dsh 主目录，重启后历史回答的标签还在。
 */
function createMarks(ctx) {
  const pending = new Map()
  const ids = []
  const known = new Set()
  const file = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), MARKS_FILE)
  let timer

  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(saved)) {
      for (const id of saved) {
        if (typeof id === 'string' && !known.has(id)) {
          known.add(id)
          ids.push(id)
        }
      }
    }
  } catch {
    // 没有历史记录或文件损坏时从空开始。
  }

  /** 延迟合并写入，避免每次回答都动一次磁盘。 */
  function save() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      try {
        writeFileSync(file, JSON.stringify(ids), 'utf8')
      } catch (error) {
        ctx.logger.warn(`[ai-deflavor] 写入润色标记失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }, 500)
    timer.unref?.()
  }

  return {
    /** 记下这次润色的结果，等回答落进会话日志后换成消息 id。 */
    expect(sessionId, text) {
      const list = pending.get(sessionId) ?? []
      list.push(text)
      if (list.length > 4) list.shift()
      pending.set(sessionId, list)
    },
    /** 会话里出现和润色结果一致的回答时，记下它的消息 id。 */
    settle(sessionId, messageId, text) {
      const list = pending.get(sessionId)
      if (list === undefined) return
      const target = text.trim()
      const index = list.findIndex(item => item.trim() === target)
      if (index === -1) return
      list.splice(index, 1)
      if (known.has(messageId)) return
      known.add(messageId)
      ids.push(messageId)
      while (ids.length > MAX_MARKS) known.delete(ids.shift())
      save()
    },
    /** 全部标记，最新的在最后。 */
    list() {
      return [...ids]
    },
  }
}

/** 把技能渲染成与 dsh 内置技能工具一致的 `<skill_content>` 结构。 */
function renderSkill(skill) {
  const lines = [`<skill_content name="${escapeAttribute(skill.name)}">`, '<skill_resources>']
  const base = skill.resourceBase
  if (base !== undefined) {
    if (base.kind === 'directory') {
      lines.push(`- Skill directory: ${base.path}`, '  (relative paths in this skill are relative to this directory)')
    } else if (base.kind === 'url') {
      lines.push(`- Skill resources: ${base.url}`)
    } else if (base.kind === 'opaque') {
      lines.push(`- ${base.description}`)
    }
  }
  lines.push('</skill_resources>', '', '<skill_instructions>', skill.content, '</skill_instructions>', '</skill_content>')
  return lines.join('\n')
}

/** 转义技能名，避免破坏 `<skill_content>` 的属性。 */
function escapeAttribute(text) {
  return String(text).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** 去掉代码块和行内代码后，剩下的散文长度。 */
function proseLength(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').trim().length
}

/** 从被扣下的文本块里拼出完整原文。 */
function collectText(chunks) {
  const order = []
  const text = new Map()
  for (const chunk of chunks) {
    if (chunk.type === 'text-delta') {
      if (!text.has(chunk.index)) {
        text.set(chunk.index, '')
        order.push(chunk.index)
      }
      text.set(chunk.index, text.get(chunk.index) + chunk.text)
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
      if (!text.has(chunk.index)) order.push(chunk.index)
      text.set(chunk.index, chunk.block.text)
    }
  }
  return order.map(index => text.get(index) ?? '').filter(part => part.length > 0).join('\n\n')
}

/** 判断一次请求是否是需要润色的主 agent 最终回答。 */
function shouldIntercept(ctx, settings, options, polishing) {
  if (!settings.enabled) return false
  if (options === null || typeof options !== 'object') return false
  const sessionId = options.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') return false
  // 标题生成、压缩摘要等内部调用都带 purpose，agent loop 构造的请求不带。
  if (options.purpose !== undefined) return false
  // 正在润色的子会话不能再进入润色流程。
  if (polishing.has(sessionId)) return false
  const agents = ctx.get('agents')
  const agent = agents === undefined ? undefined : agents.get(sessionId)
  if (agent === undefined) return false
  // 子 agent（含润色 agent 之外的委派）不润色，避免破坏结构化返回值。
  if (agent.session?.header?.origin === 'subagent') return false
  return true
}

/**
 * 包装一次模型流：扣下文本块，最终回答交给润色 agent；其余情况原样放行。
 * @param ctx 插件上下文。
 * @param settings 当前配置。
 * @param marks 润色标记记录。
 * @param polishing 正在润色的子会话 id 集合。
 * @param options 模型请求。
 * @param inner 下游流。
 */
function wrapFinalAnswer(ctx, settings, marks, polishing, options, inner) {
  return (async function* generate() {
    const held = []
    const heldIndexes = new Set()
    let heldChars = 0
    let holding = true
    let finishChunk

    /** 放行扣下的文本块，并清空记录（之后出现的文本块重新计数）。 */
    function* releaseHeld() {
      if (held.length === 0) return
      for (const chunk of held) yield chunk
      held.length = 0
      heldIndexes.clear()
      heldChars = 0
    }

    for await (const chunk of inner) {
      if (chunk.type === 'block-start' && chunk.blockType === 'text' && holding) {
        heldIndexes.add(chunk.index)
        held.push(chunk)
        continue
      }
      if (chunk.type === 'block-start' && chunk.blockType === 'tool-call') {
        // 出现工具调用说明这是工作步骤而不是最终回答：立即放行，后续内容也直接透传。
        holding = false
        yield* releaseHeld()
        yield chunk
        continue
      }
      if (chunk.type === 'text-delta' && holding) {
        heldIndexes.add(chunk.index)
        held.push(chunk)
        heldChars += chunk.text.length
        // 超过可润色长度就放弃润色，边生成边显示，不让界面干等到结束。
        if (heldChars > MAX_ANSWER_CHARS) {
          holding = false
          yield* releaseHeld()
        }
        continue
      }
      if (chunk.type === 'block-end' && chunk.block?.type === 'text' && heldIndexes.has(chunk.index)) {
        held.push(chunk)
        continue
      }
      if (chunk.type === 'finish') {
        finishChunk = chunk
        continue
      }
      yield chunk
    }

    if (finishChunk === undefined) {
      yield* releaseHeld()
      return
    }

    const original = collectText(held)
    const isFinalAnswer = holding && finishChunk.reason?.kind === 'stop' && original.trim() !== ''
    if (isFinalAnswer && original.length <= MAX_ANSWER_CHARS && proseLength(original) >= MIN_PROSE_CHARS) {
      const polished = await polishAnswer(ctx, settings, polishing, options, original).catch((error) => {
        ctx.logger.warn(`[ai-deflavor] 润色失败，保留原文：${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      const accepted = polished === undefined ? undefined : acceptableRewrite(original, polished)
      if (accepted !== undefined) {
        // 先登记这次改写，等回答写进会话日志后客户端就能打上标签。
        marks.expect(options.sessionId, accepted)
        const index = heldIndexes.size > 0 ? Math.min(...heldIndexes) : 0
        yield { type: 'block-start', index, blockType: 'text' }
        yield { type: 'text-delta', index, text: accepted }
        yield { type: 'block-end', index, block: { type: 'text', text: accepted } }
        // 内容已被替换，丢弃原始 replay 状态，避免回放与消息不一致。
        yield { type: 'finish', reason: finishChunk.reason }
        return
      }
    }

    yield* releaseHeld()
    yield finishChunk
  })()
}

/**
 * 校验并清理润色结果，防止截断、丢链接或丢代码块。
 * @returns 可信的润色文本，或 undefined 表示应保留原文。
 */
function acceptableRewrite(original, polished) {
  const next = cleanPolished(polished, original)
  if (next === '') return undefined
  if (next.length < original.length * 0.4) return undefined
  const urls = original.match(/https?:\/\/[^\s)>\]]+/g) ?? []
  if (urls.length >= 3) {
    const kept = urls.filter(url => next.includes(url)).length
    if (kept < urls.length * 0.7) return undefined
  }
  const fences = (original.match(/```/g) ?? []).length
  if (fences > 0 && (next.match(/```/g) ?? []).length === 0) return undefined
  return next
}

/** 清掉润色 agent 偶尔加上的整体代码块和引导语。 */
function cleanPolished(text, original) {
  let next = text.trim()
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(next)
  if (fenced !== null && !original.trimStart().startsWith('```')) next = fenced[1].trim()
  const firstLine = next.split('\n', 1)[0]
  if (!original.trimStart().startsWith(firstLine)
    && /^(好的|当然|没问题)[，,]?.{0,24}(如下|以下是|改写后|润色后).{0,12}[：:]$/.test(firstLine.trim())) {
    next = next.slice(firstLine.length).trim()
  }
  return next
}

/** 读取主 agent 的工作目录，供技能查找使用。 */
function cwdOf(ctx, agent) {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory !== undefined) {
    try {
      const cwd = workingDirectory.get(agent.session)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch {
      // 目录服务读不到时退回会话头。
    }
  }
  const headerCwd = agent.session?.header?.cwd
  return typeof headerCwd === 'string' && headerCwd !== '' ? headerCwd : undefined
}

/** 主 agent 可见的技能注册表（优先使用它所在 preset 的作用域）。 */
function skillRegistryFor(ctx, agent) {
  const presets = ctx.get('agentPresets')
  if (presets !== undefined && typeof presets.serviceFor === 'function') {
    try {
      const scoped = presets.serviceFor(agent, 'skills')
      if (scoped !== undefined) return scoped
    } catch {
      // 没有 preset 绑定时退回全局注册表。
    }
  }
  return ctx.get('skills')
}

/** 读取选中技能的说明文本。 */
async function loadSkillText(ctx, agent, cwd, names, signal) {
  const registry = skillRegistryFor(ctx, agent)
  if (registry === undefined || names.length === 0) return ''
  const signalOption = signal === undefined ? {} : { signal }
  // 候选列表汇总了所有在线会话，别的项目里的技能要用它自己的目录才查得到。
  const cwds = new Set()
  if (cwd !== undefined) cwds.add(cwd)
  for (const other of ctx.get('agents')?.list() ?? []) {
    if (other.session?.header?.origin === 'subagent') continue
    const dir = cwdOf(ctx, other)
    if (dir !== undefined) cwds.add(dir)
  }
  const parts = []
  for (const name of names.slice(0, MAX_SKILLS)) {
    try {
      let skill
      for (const dir of cwds) {
        skill = await registry.get(name, { cwd: dir, scope: agent, ...signalOption })
        if (skill !== undefined) break
      }
      // 用户级技能不依赖目录，最后再按作用域查一次。
      if (skill === undefined) skill = await registry.get(name, { scope: agent, ...signalOption })
      if (skill !== undefined) parts.push(renderSkill(skill))
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 读取技能 ${name} 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return parts.join('\n\n')
}

/** 对一段最终回答执行一次独立的润色 agent 调用；任何失败返回 undefined。 */
async function polishAnswer(ctx, settings, polishing, options, original) {
  const agents = ctx.get('agents')
  if (agents === undefined || typeof options.provider !== 'string' || typeof options.model !== 'string') return undefined
  const parent = agents.get(options.sessionId)
  if (parent === undefined) return undefined
  const signal = options.signal
  if (signal?.aborted) return undefined

  const cwd = cwdOf(ctx, parent)
  const skillText = await loadSkillText(ctx, parent, cwd, settings.skills, signal)
  const prompt = buildUserPrompt(original, skillText)

  const childId = randomUUID()
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new Error('polish timeout')), POLISH_TIMEOUT_MS)
  const onAbort = () => { deadline.abort(signal.reason) }
  signal?.addEventListener('abort', onAbort, { once: true })

  const header = parent.session?.header
  const depth = Number.isSafeInteger(header?.delegationDepth) ? header.delegationDepth + 1 : 1

  // 子 agent 的请求同样经过 llm/stream：先把 id 标记出来，避免递归润色。
  polishing.add(childId)

  let handle
  try {
    const creation = agents.create({
      sessionId: childId,
      meta: {
        ...(cwd === undefined ? {} : { cwd }),
        ...(typeof header?.id === 'string' ? { parentSession: header.id } : {}),
        origin: 'subagent',
        delegationDepth: depth,
      },
      agentOptions: { provider: options.provider, model: options.model },
      setup: (childCtx) => { installEditorAgent(ctx, childCtx) },
      signal: deadline.signal,
    })
    try {
      // 创建过程也必须受超时约束；迟到的 handle 由下面的回调补销毁。
      handle = await Promise.race([creation, whenAborted(deadline.signal)])
    } catch (error) {
      void creation.then(late => late.dispose().catch(() => {}), () => {})
      throw error
    }
    const child = handle.agent
    const captured = await runChildTurn(child, prompt, deadline.signal)
    return captured
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    polishing.delete(childId)
    if (handle !== undefined) await handle.dispose().catch(() => {})
  }
}

/** 给润色 agent 装配一套只用于改写的运行环境。 */
function installEditorAgent(ctx, childCtx) {
  try {
    // 完整提示词：替换掉宿主编排的全部提示词段落。
    childCtx.systemPrompt.section({
      name: 'ai-deflavor:editor',
      order: 0,
      text: SYSTEM_PROMPT,
      complete: true,
      interpolate: false,
    })
    // 不要 AGENTS.md、时间等运行时上下文，保持输入干净。
    childCtx.systemPrompt.suppressRuntimeContext()
    // 纯文本改写不需要任何工具。
    childCtx.tools.restrict({ allow: [] })
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 配置润色 agent 失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 驱动润色 agent 完成一轮，返回它的文本；只有完整结束的一轮才接受。 */
async function runChildTurn(child, prompt, signal) {
  let captured
  let reason
  const done = new Promise((resolve) => {
    const off = child.ctx.on('session/event', (session, event) => {
      if (session !== child.session) return
      if (event.type === 'assistant/message' && event.data.interrupted !== true) {
        const text = event.data.message.content
          .filter(block => block.type === 'text')
          .map(block => block.text)
          .join('')
        if (text.trim() !== '') captured = text
      }
      if (event.type === 'turn/end') {
        reason = event.data?.reason
        off()
        resolve()
      }
    })
    child.followup(userMessage(prompt))
  })
  try {
    await Promise.race([done, whenAborted(signal)])
  } catch {
    return undefined
  }
  // 被截断、报错或取消的一轮不可信，宁可回退原文。
  if (reason?.kind !== 'completed') return undefined
  return captured
}

/** 信号中止时 reject，用于和子 agent 完成信号赛跑。 */
function whenAborted(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    signal.addEventListener('abort', () => { reject(signal.reason ?? new Error('aborted')) }, { once: true })
  })
}

/**
 * 收集可选的技能：逐个在线主 agent，用它的作用域和工作目录读取。
 *
 * 用户放在 `.dsh/skills`、`~/.dsh/skills` 的技能由预设作用域里的文件系统
 * 提供者发现，不带 `scope` 只能读到全局层（内置技能包），所以必须按 agent 读。
 */
async function listAvailableSkills(ctx) {
  const views = []
  for (const agent of ctx.get('agents')?.list() ?? []) {
    if (agent.session?.header?.origin === 'subagent') continue
    const registry = skillRegistryFor(ctx, agent)
    if (registry !== undefined) views.push({ registry, agent })
  }
  // 没有在线会话时退到全局层，至少还能列出内置技能包。
  const globalRegistry = ctx.get('skills')
  if (views.length === 0 && globalRegistry !== undefined) views.push({ registry: globalRegistry, agent: undefined })

  const found = new Map()
  for (const { registry, agent } of views) {
    const cwd = agent === undefined ? undefined : cwdOf(ctx, agent)
    try {
      const list = await registry.list({
        ...(cwd === undefined ? {} : { cwd }),
        ...(agent === undefined ? {} : { scope: agent }),
      })
      for (const skill of list) {
        if (!found.has(skill.name)) {
          found.set(skill.name, {
            name: skill.name,
            description: skill.description,
            source: skill.source,
            ...(skill.path === undefined ? {} : { path: skill.path }),
          })
        }
      }
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 列出技能失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 组装配置页需要的状态。 */
async function buildState(ctx, settings) {
  const entry = ctx.fiber?.entry
  return {
    enabled: settings.enabled,
    skills: settings.skills,
    available: await listAvailableSkills(ctx),
    canSave: entry !== undefined && ctx.get('configEditor') !== undefined,
    maxSkills: MAX_SKILLS,
  }
}

/** 读取 JSON 请求体，超过上限时报错。 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象')
  return parsed
}

/** 写 JSON 响应。 */
function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** 配置接口：GET 读取状态，POST 保存开关和技能选择。 */
async function handleState(ctx, settings, req, res) {
  try {
    const rejection = ctx.get('connection')?.requestRejection(req)
    if (rejection !== undefined) {
      res.statusCode = rejection
      res.end()
      return
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res, 200, await buildState(ctx, settings))
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, HEAD, POST')
      sendJson(res, 405, { message: '只支持 GET 和 POST' })
      return
    }
    const body = await readJsonBody(req)
    if (typeof body.enabled !== 'boolean' || (body.skills !== undefined && !Array.isArray(body.skills))) {
      sendJson(res, 400, { message: 'enabled 必须是布尔值，skills 必须是字符串数组' })
      return
    }
    const next = normalizeSettings({ enabled: body.enabled, skills: body.skills })
    const entry = ctx.fiber?.entry
    const editor = ctx.get('configEditor')
    if (entry === undefined || editor === undefined) {
      sendJson(res, 503, { message: '当前环境不能保存插件配置' })
      return
    }
    // 先取状态再写配置：写入会重建插件，配置接口本身也会随之重建。
    const state = await buildState(ctx, next)
    try {
      await editor.edit(entry, current => ({ ...current, enabled: next.enabled, skills: next.skills }))
    } catch (error) {
      sendJson(res, 500, { message: error instanceof Error ? error.message : String(error) })
      return
    }
    sendJson(res, 200, state)
  } catch (error) {
    if (!res.headersSent) sendJson(res, 400, { message: error instanceof Error ? error.message : String(error) })
  }
}

/** 标记接口：返回被润色过的消息 id，界面据此显示标签。 */
function handleMarks(ctx, marks, req, res) {
  const rejection = ctx.get('connection')?.requestRejection(req)
  if (rejection !== undefined) {
    res.statusCode = rejection
    res.end()
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD')
    sendJson(res, 405, { message: '只支持 GET' })
    return
  }
  sendJson(res, 200, { messages: marks.list() })
}

/**
 * 安装插件：注册最终回答拦截和配置接口。
 * @param ctx 插件上下文。
 * @param config 插件配置（enabled、skills）。
 */
export function apply(ctx, config) {
  const settings = normalizeSettings(config)
  const polishing = new Set()
  const marks = createMarks(ctx)

  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    let intercept = false
    try {
      intercept = shouldIntercept(ctx, settings, options, polishing)
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 判断是否润色失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return intercept ? wrapFinalAnswer(ctx, settings, marks, polishing, options, next()) : next()
  }), 'ai-deflavor: 拦截最终回答')

  // 润色结果落进会话日志后，把消息 id 记下来供界面打标签。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type !== 'assistant/message') return
    const text = messageText(event.data?.message)
    if (text === '') return
    marks.settle(session.id, event.data.message.id, text)
  }), 'ai-deflavor: 标记润色过的消息')

  // webServer 由其它插件按组合顺序挂载，用 inject 等它可用后再注册路由。
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      handler: (req, res) => handleState(ctx, settings, req, res),
    }), `ai-deflavor: GET/POST ${STATE_PATH}`)
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: MARKS_PATH,
      handler: (req, res) => handleMarks(ctx, marks, req, res),
    }), `ai-deflavor: GET ${MARKS_PATH}`)
  })
}
