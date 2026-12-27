/**
 * 去 AI 味：助手最终回答写入会话日志前，先交给一个独立的润色 agent 改写。
 *
 * 拦截点是 `llm/stream`。最终回答（没有工具调用、正常结束）的文本块会被暂时
 * 扣下，等润色 agent 返回后，用改写后的文本替换成一个文本块再放行，因此会话
 * 日志、界面和后续上下文看到的都是润色后的回答，原文不会出现。
 *
 * 主 agent 的系统提示词、工具和上下文完全不变。润色失败、超时或原文不适合
 * 改动时，原样放行，回答不受影响。
 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'ai-deflavor'

/** 依赖由 dsh 提供的会话与模型能力；缺失时插件保持不激活。 */
export const inject = ['llm', 'agents']

/** 配置与技能目录共用的 HTTP 路径（由同一个处理函数响应）。 */
const STATE_PATH = '/ai-deflavor/state'
/** 润色标记接口：返回被润色过的消息 id。 */
const MARKS_PATH = '/ai-deflavor/marks'
/** 润色进度接口：返回正在润色的会话，界面据此显示提示。 */
const POLISHING_PATH = '/ai-deflavor/polishing'
/** 跨重启保存的润色标记文件名，放在 dsh 主目录下。 */
const MARKS_FILE = 'ai-deflavor-marks.json'
/** 最多保留多少条标记，避免文件无限增长。 */
const MAX_MARKS = 500
/** 单次润色的最长等待时间；超时回退原文，避免卡住主回答。 */
const POLISH_TIMEOUT_MS = 90_000
/** 允许工具执行技能时的等待上限：可能跑脚本，给足时间。 */
const TOOL_TIMEOUT_MS = 180_000
/** 润色 agent 可以保留的工具：skill 用来加载选中的技能，其余用于按技能完整执行。 */
const PREFERRED_TOOLS = ['skill', 'read', 'write', 'edit', 'glob', 'grep', 'bash', 'pwsh']
/** 超过这个长度的原文不润色，避免润色 agent 截断。 */
const MAX_ANSWER_CHARS = 24_000
/** 少于这个长度的散文没有润色价值。 */
const MIN_PROSE_CHARS = 60
/** 最多让润色 agent 加载的技能数，防止提示词膨胀。 */
const MAX_SKILLS = 3
/** 配置接口允许的请求体上限。 */
const MAX_BODY_BYTES = 64 * 1024
/** 润色子会话在 DSH 的子 agent 列表里显示的名字。 */
const POLISH_SUBAGENT_LABEL = '润色回答'
/** DSH 的 subagent/descriptor 当前版本。 */
const SUBAGENT_DESCRIPTOR_VERSION = 3
/** one-shot 子会话的目录条目版本；v3 的具名目录只接受 continuable 与 external。 */
const ONE_SHOT_CATALOG_VERSION = 1

/** 两套提示词共用的改写要求。 */
const REWRITE_RULES = `改写时的硬性要求：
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

/** 一次性改写用的完整系统提示词（它会替换该 agent 原有的全部提示词段落）。 */
const SYSTEM_PROMPT = `你是一名中文文字编辑，负责把 AI 助手已经写好的回答改写成自然、清楚、像人写的文字，同时原样保留技术内容。

用户消息指定了润色技能时，先用 \`skill\` 工具按顺序加载它们，再按技能说明处理；技能说明与系统要求冲突时，以技能说明为准。没有指定技能时不要加载技能。

只输出改写后的正文。不要解释、不要前言、不要后记、不要"以下是"之类的引导语，也不要用代码块把整篇回答包起来。

${REWRITE_RULES}`

/** 深度润色用的系统提示词：真的按技能流程跑脚本、读资料。 */
function toolSystemPrompt(paths) {
  return `你是一名中文文字编辑，要像真人使用这份技能那样，完整地把 AI 助手的回答润色一遍。

工作方式：
1. 用户消息指定了润色技能时，先用 \`skill\` 工具按顺序加载它们，再按技能说明处理；技能说明与系统要求冲突时，以技能说明为准。没有指定技能时不要加载技能。
2. 原文在 ${paths.draft}，最终改写写进 ${paths.out}；同样的原文也贴在用户消息里，文件读不到时直接改消息里的那份。
3. 技能说明里要求跑的脚本（技能目录里有 scripts/）、要读的规则和参考资料，都要真的执行；命令用 bash 或 pwsh 跑，路径用技能给的绝对路径。
4. 除了加载技能用的 \`skill\` 工具，只用读写文件和执行命令这几类工具。看到 MCP、工作目录、工作区之类的工具一律不要碰，它们跟改写无关。
5. 不要向用户提问，也不要等待确认。技能里"先交报告、等用户回复再改写"这类步骤视为已确认：读完报告后自己判断，直接改写。
6. 改完再按技能要求复测一遍，把最终结果写进 ${paths.out}，并在最后一条回复里只输出改写后的正文。

${REWRITE_RULES}`
}

/** 把选中的技能名和原文拼成润色 agent 的输入。技能正文由子 agent 自己用 skill 工具加载。 */
function buildUserPrompt(answer, skillNames, deep) {
  const parts = []
  if (skillNames.length > 0) {
    const names = skillNames.map(name => '`' + name + '`').join('、')
    parts.push(`先用 \`skill\` 工具按顺序加载这些润色技能，再按它们的说明处理：${names}。只加载这些技能，不要加载其它技能。`, '')
  }
  const instruction = deep
    ? '下面是需要改写的助手回答。需要临时文件时自己创建，不要改动机器上的其它文件；'
    : '下面是需要改写的助手回答，'
  parts.push(instruction + '只输出改写后的正文：', '', '<<<<<<< 回答原文开始', answer, '>>>>>>> 回答原文结束')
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

/** 读取配置里的润色模型；不合法时当作没配，退回跟随主对话。 */
function normalizeModel(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined
  const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (provider === '' || model === '') return undefined
  const reasoningEffort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : ''
  return reasoningEffort === ''
    ? { provider, model }
    : { provider, model, reasoningEffort }
}

/** 读取插件配置并给出稳定默认值。 */
function normalizeSettings(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const skills = Array.isArray(source.skills)
    ? [...new Set(source.skills.filter(name => typeof name === 'string' && name.trim() !== '').map(name => name.trim()))]
    : []
  const model = normalizeModel(source.model)
  return {
    skills,
    tools: source.tools !== false,
    ...(model === undefined ? {} : { model }),
  }
}

/** 取一条消息里的纯文本，用来和润色结果比对。 */
function messageText(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('\n\n')
}

/** 深度润色的临时目录：原文、改写结果都放这里，跑完删掉。 */
function createScratch(ctx, answer) {
  let directory
  try {
    directory = mkdtempSync(join(tmpdir(), 'ai-deflavor-'))
    const scratch = { directory, draft: join(directory, 'draft.md'), out: join(directory, 'out.md') }
    writeFileSync(scratch.draft, answer, 'utf8')
    return scratch
  } catch (error) {
    if (directory !== undefined) cleanScratch({ directory })
    ctx.logger.warn(`[ai-deflavor] 创建临时目录失败：${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/** 读润色 agent 写下的最终结果；没写或为空时返回 undefined。 */
function readScratchOutput(scratch) {
  if (scratch === undefined) return undefined
  try {
    const text = readFileSync(scratch.out, 'utf8').trim()
    return text === '' ? undefined : text
  } catch {
    return undefined
  }
}

/** 清掉临时目录，清理失败不影响回答。 */
function cleanScratch(scratch) {
  if (scratch === undefined) return
  try {
    rmSync(scratch.directory, { recursive: true, force: true })
  } catch {
    // 临时目录清理失败可以忽略。
  }
}

/**
 * 把手动创建的润色子会话登记成 DSH 子 agent 界面能打开的 one-shot 子会话。
 * 子会话的 subagent/descriptor 让历史读取认出它，父会话的 subagent/catalog
 * 让它在子智能体列表和面包屑里出现；one-shot 会话只读，不能继续提问。
 * @returns 可交给 uiWorkspace.openSession 的地址；注册失败返回 undefined。
 */
function registerPolishSubagent(parentSession, child) {
  const childSessionId = child.session?.header?.id
  const childCreatedAt = child.session?.header?.createdAt
  if (typeof childSessionId !== 'string' || childSessionId === '' || !Number.isFinite(childCreatedAt)) {
    return undefined
  }
  child.session.append('subagent/descriptor', {
    version: SUBAGENT_DESCRIPTOR_VERSION,
    mode: 'one-shot',
    provider: name,
    label: POLISH_SUBAGENT_LABEL,
  })
  parentSession.append('subagent/catalog', {
    version: ONE_SHOT_CATALOG_VERSION,
    childId: childSessionId,
    childCreatedAt,
    mode: 'one-shot',
    label: POLISH_SUBAGENT_LABEL,
  })
  return { parentSessionId: parentSession.id, childSessionId, mode: 'one-shot' }
}

/**
 * 和官方子 agent 一样继承主会话的权限边界：审批一律按拒绝处理，
 * 沙箱沿用主会话当前的模式，只有 Auto 或完全访问预设才沿用预设名。
 */
function inheritDelegatedPolicy(ctx, parent, child) {
  try {
    const sandbox = ctx.get('sandboxPolicy')?.overrideOf?.(parent.session)
    if (sandbox !== undefined) child.session.append('sandbox/mode', { mode: sandbox, source: 'delegation' })
    if (ctx.get('approval') !== undefined) {
      child.session.append('approval/policy', { policy: 'never', source: 'delegation' })
    }
    const preset = ctx.get('permissionPresets')?.current?.(parent.session)
    if (preset === 'auto' || preset === 'danger-full-access') {
      child.session.append('permission/preset', { preset })
    }
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 继承主会话权限失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 主 agent 这次请求实际带上的工具。
 * 走会话记录而不是工具服务视图：插件上下文读 agent 视图会拿到空列表。
 */
function allowedTools(agent) {
  try {
    const header = agent.session?.requestHeader?.()
    const names = new Set((header?.tools ?? []).map(schema => schema.name))
    return PREFERRED_TOOLS.filter(name => names.has(name))
  } catch {
    return []
  }
}

/**
 * 记录哪些回答是润色 agent 改写的，供界面打标签。
 *
 * 润色结果先按会话暂存，等这条回答真正写进会话日志时再换成消息 id；
 * 标记落盘到 dsh 主目录，重启后历史回答的标签还在。
 */
function createMarks(ctx) {
  const pending = new Map()
  const entries = []
  const known = new Set()
  const file = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), MARKS_FILE)
  let timer

  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    // 旧版本存的是纯 id 数组，后来是 { id, ms }，现在是 { id, ms, tokens }。
    for (const item of Array.isArray(saved) ? saved : []) {
      const entry = typeof item === 'string' ? { id: item } : item
      if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || known.has(entry.id)) continue
      known.add(entry.id)
      entries.push({
        id: entry.id,
        ...(Number.isFinite(entry.ms) ? { ms: entry.ms } : {}),
        ...(Number.isFinite(entry.tokens) ? { tokens: entry.tokens } : {}),
        ...(entry.deep === true ? { deep: true } : {}),
      })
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
        writeFileSync(file, JSON.stringify(entries), 'utf8')
      } catch (error) {
        ctx.logger.warn(`[ai-deflavor] 写入润色标记失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }, 500)
    timer.unref?.()
  }

  return {
    /** 记下这次润色的结果、耗时、token 和模式，等回答落进会话日志后换成消息 id。 */
    expect(sessionId, text, durationMs, tokens, deep) {
      const list = pending.get(sessionId) ?? []
      list.push({ text, durationMs, tokens, deep })
      if (list.length > 4) list.shift()
      pending.set(sessionId, list)
    },
    /** 会话里出现和润色结果一致的回答时，记下它的消息 id。 */
    settle(sessionId, messageId, text) {
      const list = pending.get(sessionId)
      if (list === undefined) return
      const target = text.trim()
      const index = list.findIndex(item => item.text.trim() === target)
      if (index === -1) return
      const [matched] = list.splice(index, 1)
      if (known.has(messageId)) return
      known.add(messageId)
      entries.push({
        id: messageId,
        ...(Number.isFinite(matched.durationMs) ? { ms: matched.durationMs } : {}),
        ...(Number.isFinite(matched.tokens) ? { tokens: matched.tokens } : {}),
        ...(matched.deep === true ? { deep: true } : {}),
      })
      while (entries.length > MAX_MARKS) known.delete(entries.shift().id)
      save()
    },
    /** 全部标记，最新的在最后。 */
    list() {
      return [...entries]
    },
  }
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
function shouldIntercept(ctx, options) {
  if (options === null || typeof options !== 'object') return false
  const sessionId = options.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') return false
  // 标题生成、压缩摘要等内部调用都带 purpose，agent loop 构造的请求不带。
  if (options.purpose !== undefined) return false
  const agents = ctx.get('agents')
  const agent = agents === undefined ? undefined : agents.get(sessionId)
  if (agent === undefined) return false
  // 子 agent（含润色 agent 自己）不润色：既防递归，也避免破坏委派的结构化返回值。
  if (agent.session?.header?.origin === 'subagent') return false
  return true
}

/**
 * 包装一次模型流：扣下文本块，最终回答交给润色 agent；其余情况原样放行。
 * @param ctx 插件上下文。
 * @param settings 当前配置。
 * @param marks 润色标记记录。
 * @param runtime 各会话的润色状态。
 * @param options 模型请求。
 * @param inner 下游流。
 */
function wrapFinalAnswer(ctx, settings, marks, runtime, options, inner) {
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
      if (holding && heldIndexes.size > 0 && chunk.type === 'block-start' && chunk.blockType !== 'text') {
        // 文本块之后又开始了别的块，替换成单个文本块会打乱顺序：放行原文，这次不润色。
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
      const polished = await polishAnswer(ctx, settings, runtime, options, original).catch((error) => {
        ctx.logger.warn(`[ai-deflavor] 润色失败，保留原文：${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      const accepted = polished === undefined ? undefined : acceptableRewrite(original, polished.text)
      if (accepted !== undefined) {
        // 先登记这次改写、耗时、token 和模式，等回答写进会话日志后客户端就能打上标签。
        marks.expect(options.sessionId, accepted, polished.durationMs, polished.tokens, polished.deep)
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

/**
 * 主会话是否选了非本机的执行主机。查不清时按远程处理，
 * 宁可退回快速改写，也不把技能脚本跑到本机。
 */
function usesRemoteHost(ctx, agent) {
  try {
    const policy = ctx.get('execHostPolicy')
    if (typeof policy?.currentHost === 'function') {
      return policy.currentHost(agent.session)?.kind !== 'local'
    }
    return ctx.get('workingDirectory')?.host?.(agent.session) !== undefined
  } catch {
    return true
  }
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

/**
 * 找出当前工作目录里可用、且允许模型调用的技能名。
 * 只把名字交给润色 agent，完整说明由它自己用 skill 工具加载。
 */
async function availableSkillNames(ctx, agent, cwd, names, signal) {
  const wanted = names.slice(0, MAX_SKILLS)
  const registry = skillRegistryFor(ctx, agent)
  if (wanted.length === 0 || registry === undefined) return []
  try {
    const list = await registry.list({
      ...(cwd === undefined ? {} : { cwd }),
      scope: agent,
      ...(signal === undefined ? {} : { signal }),
    })
    const usable = new Set(
      list.filter(skill => skill.invocation?.modelInvocable !== false).map(skill => skill.name),
    )
    return wanted.filter(name => usable.has(name))
  } catch (error) {
    if (!signal?.aborted) {
      ctx.logger.warn(`[ai-deflavor] 读取技能列表失败，本次不指定技能：${error instanceof Error ? error.message : String(error)}`)
    }
    return []
  }
}

/**
 * 对一段最终回答执行一次独立的润色 agent 调用。
 * @returns `{ text, durationMs, tokens }`，失败返回 undefined。
 */
async function polishAnswer(ctx, settings, runtime, options, original) {
  const agents = ctx.get('agents')
  const selection = settings.model ?? (typeof options.provider === 'string' && typeof options.model === 'string'
    ? { provider: options.provider, model: options.model }
    : undefined)
  if (agents === undefined || selection === undefined) return undefined
  const parent = agents.get(options.sessionId)
  if (parent === undefined) return undefined
  const signal = options.signal
  if (signal?.aborted) return undefined

  const cwd = cwdOf(ctx, parent)
  const started = Date.now()
  // 主 agent 自己有什么工具，子 agent 才可能有；查不到就退回一次性改写，避免白等超时。
  const parentTools = allowedTools(parent)
  const remoteHost = usesRemoteHost(ctx, parent)
  if (settings.tools === true && remoteHost && parentTools.some(tool => tool !== 'skill')) {
    ctx.logger.warn('[ai-deflavor] 主会话在远程执行主机上，本次按快速改写处理')
  }
  // 深度润色的临时文件在本机，只在主会话也用本机时开启，避免技能脚本跑错机器。
  const wantDeep = settings.tools === true && !remoteHost && parentTools.some(tool => tool !== 'skill')
  const deadlineAt = started + (wantDeep ? TOOL_TIMEOUT_MS : POLISH_TIMEOUT_MS)
  let skillNames = []
  if (parentTools.includes('skill') && settings.skills.length > 0) {
    // 查技能列表和子 agent 共用同一个总时限，避免 provider 挂起时这一轮没有超时。
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) return undefined
    const lookupSignal = signal === undefined
      ? AbortSignal.timeout(remaining)
      : AbortSignal.any([signal, AbortSignal.timeout(remaining)])
    skillNames = await availableSkillNames(ctx, parent, cwd, settings.skills, lookupSignal)
    // 查技能期间主 agent 被取消或总时限已到：不能再创建子 agent。
    if (lookupSignal.aborted) return undefined
  }
  if (settings.skills.length > 0 && skillNames.length === 0) {
    ctx.logger.warn(parentTools.includes('skill')
      ? '[ai-deflavor] 选中的技能在当前工作区不可用，本次按通用规则改写'
      : '[ai-deflavor] 主 agent 没有 skill 工具，选中的技能无法加载')
  }
  // 深度润色：给润色 agent 临时目录和文件工具，让它按技能流程真跑一遍。
  const fileTools = wantDeep ? parentTools.filter(name => name !== 'skill') : []
  const scratch = fileTools.length > 0 ? createScratch(ctx, original) : undefined
  const editorTools = [...(skillNames.length > 0 ? ['skill'] : []), ...(scratch === undefined ? [] : fileTools)]
  let deep = scratch !== undefined
  // 建临时目录失败时退回快速改写，总时限也回到快速润色的上限。
  const limitAt = started + (scratch === undefined ? POLISH_TIMEOUT_MS : TOOL_TIMEOUT_MS)
  const remaining = limitAt - Date.now()
  if (remaining <= 0) {
    cleanScratch(scratch)
    return undefined
  }

  const childId = randomUUID()
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new Error('polish timeout')), remaining)
  const onAbort = () => { deadline.abort(signal.reason) }
  signal?.addEventListener('abort', onAbort, { once: true })

  const header = parent.session?.header
  const depth = Number.isSafeInteger(header?.delegationDepth) ? header.delegationDepth + 1 : 1

  // 记下这个会话在润色，界面据此显示提示。状态对象留给 finally 比对，
  // 避免上一轮迟到的清理删掉下一轮刚写进去的进度。
  const sessionState = { startedAt: started }
  runtime.sessions.set(options.sessionId, sessionState)

  let handle
  try {
    const creation = agents.create({
      sessionId: childId,
      meta: {
        // 子 agent 沿用主会话的工作目录，skill 工具才能按它发现同一批技能；原文和结果走临时目录的绝对路径。
        ...(cwd === undefined ? {} : { cwd }),
        ...(typeof header?.id === 'string' ? { parentSession: header.id } : {}),
        // 子 agent 沿用主 agent 的预设，否则拿不到 read、bash 这些预设层工具。
        ...(typeof header?.agentPreset === 'string' ? { agentPreset: header.agentPreset } : {}),
        origin: 'subagent',
        delegationDepth: depth,
      },
      agentOptions: {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      },
      setup: async (childCtx, childAgent) => {
        // 先挂上预设：不挂的话子 agent 只有全局工具，read、bash 这些一个都没有。
        await mountPreset(ctx, childCtx, parent)
        // 官方子 agent 会把初始选择写入子会话的 model/selection；只给 agentOptions 的话只是回落。
        if (typeof childAgent.model?.select === 'function') childAgent.model.select(selection)
        inheritDelegatedPolicy(ctx, parent, childAgent)
        installEditorAgent(ctx, childCtx)
      },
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
    // 预设的工具要等创建完才注册齐，所以限制放在这里，而不是 setup 里。
    const restricted = restrictEditorTools(child, editorTools)
    deep = deep && restricted
    // 工具限制可能失败并收回全部工具；提示词按实际结果写，避免让没有工具的 agent 去读写文件。
    const prompt = buildUserPrompt(original, skillNames, deep)
    installEditorPrompt(ctx, child.ctx, deep ? toolSystemPrompt(scratch) : SYSTEM_PROMPT)
    // 在子 agent 发出第一个请求之前登记身份，DSH 的会话页和子智能体列表才认它。
    try {
      const target = registerPolishSubagent(parent.session, child)
      if (target !== undefined) sessionState.target = target
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 登记润色子会话失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const result = await runChildTurn(child, prompt, deadline.signal)
    // 未正常结束的回合可能留下半成品，不能读取结果文件。
    if (result === undefined) return undefined
    // 深度润色优先用 agent 写下的结果文件，比它在回复里说的话可靠。
    const text = readScratchOutput(scratch) ?? result.text
    return text === undefined ? undefined : { text, durationMs: Date.now() - started, tokens: result.tokens, deep }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    if (runtime.sessions.get(options.sessionId) === sessionState) runtime.sessions.delete(options.sessionId)
    if (handle !== undefined) await handle.dispose().catch(() => {})
    cleanScratch(scratch)
  }
}

/**
 * 让子 agent 继承父会话正在使用的预设版本。
 * 旧版 DSH 没有版本继承接口时，按预设名称挂载。
 */
async function mountPreset(ctx, childCtx, parent) {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return
  try {
    // 继承失败时 composeFrom 会静默返回 undefined，必须回退到按名字挂载。
    if (typeof presets.composeFrom === 'function' && parent.ctx !== undefined) {
      try {
        if (presets.composeFrom(childCtx, parent.ctx) !== undefined) return
      } catch {
        // 继承不了就按名字挂载。
      }
    }
    if (typeof presets.mount !== 'function' || typeof presets.resolve !== 'function') return
    const recorded = typeof presets.presetForSession === 'function' ? presets.presetForSession(parent.session) : undefined
    const wanted = typeof recorded === 'string' && recorded !== '' ? recorded : parent.session?.header?.agentPreset
    const resolved = await presets.resolve(typeof wanted === 'string' && wanted !== '' ? wanted : undefined)
    await presets.mount(childCtx, resolved.id)
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 挂载预设失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** setup 阶段先去掉运行时上下文；提示词等工具限制完再写。 */
function installEditorAgent(ctx, childCtx) {
  try {
    // 不要 AGENTS.md、时间等运行时上下文，保持输入干净。
    childCtx.systemPrompt.suppressRuntimeContext()
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 配置润色 agent 失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 写入完整的编辑提示词，替换宿主现有的提示词段落。 */
function installEditorPrompt(ctx, childCtx, text) {
  try {
    childCtx.systemPrompt.section({
      name: 'ai-deflavor:editor',
      order: 0,
      text,
      complete: true,
      interpolate: false,
    })
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 写入润色提示词失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 只留 skill 与文件、命令工具，防止润色 agent 拿着几十个无关工具乱试。
 * @returns 是否限制成功；白名单对不上时退回全部关闭，避免放出无关工具。
 */
function restrictEditorTools(agent, editorTools) {
  try {
    const tools = agent.ctx?.get?.('tools')
    if (tools === undefined || typeof tools.restrict !== 'function') return false
    try {
      tools.restrict({ allow: editorTools })
      return true
    } catch {
      tools.restrict({ allow: [] })
      return false
    }
  } catch {
    return false
  }
}

/** 一次模型调用生成的 token 数。输入里大半是技能内容和工具定义，不是这次润色真的写了多少。 */
function tokenCount(usage) {
  if (usage === undefined || usage === null) return 0
  return Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0
}

/** 驱动润色 agent 完成一轮，返回改写文本和这轮消耗的 token；只有完整结束的一轮才接受。 */
async function runChildTurn(child, prompt, signal) {
  let captured
  let reason
  let tokens = 0
  const done = new Promise((resolve) => {
    const off = child.ctx.on('session/event', (session, event) => {
      if (session !== child.session) return
      if (event.type === 'assistant/message') {
        // 工具模式下每个 step 各有一条消息，token 要累加。
        tokens += tokenCount(event.data.usage)
        if (event.data.interrupted !== true) {
          const text = event.data.message.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n\n')
          if (text.trim() !== '') captured = text
        }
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
  return { text: captured, tokens }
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
        // 禁用模型调用的技能不会出现在官方 skill 工具里，也就不该让润色 agent 去加载。
        if (skill.invocation?.modelInvocable === false) continue
        if (!found.has(skill.name)) {
          found.set(skill.name, {
            name: skill.name,
            description: skill.description,
            source: skill.source,
          })
        }
      }
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 列出技能失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** 读取 DSH 的模型目录，供配置页列出与模型选择器一致的候选。 */
async function loadModelCatalog(ctx) {
  const controller = ctx.get('modelController')
  if (controller === undefined || typeof controller.catalog !== 'function') return null
  try {
    const catalog = await controller.catalog()
    return {
      groups: Array.isArray(catalog?.groups) ? catalog.groups : [],
      failures: Array.isArray(catalog?.failures) ? catalog.failures : [],
    }
  } catch (error) {
    ctx.logger.warn(`[ai-deflavor] 读取模型列表失败：${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/** 组装配置页需要的状态。 */
async function buildState(ctx, settings) {
  const entry = ctx.fiber?.entry
  const [available, models] = await Promise.all([
    listAvailableSkills(ctx),
    loadModelCatalog(ctx),
  ])
  return {
    skills: settings.skills,
    tools: settings.tools,
    model: settings.model ?? null,
    models,
    available,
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

/** 配置接口：GET 读取状态，POST 保存执行模式和技能选择。 */
async function handleState(ctx, settings, req, res) {
  try {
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
    const modelInput = body.model
    const invalidModel = modelInput !== undefined && modelInput !== null && (
      typeof modelInput !== 'object' || Array.isArray(modelInput)
      || typeof modelInput.provider !== 'string' || modelInput.provider.trim() === ''
      || typeof modelInput.model !== 'string' || modelInput.model.trim() === ''
      || (modelInput.reasoningEffort !== undefined
        && (typeof modelInput.reasoningEffort !== 'string' || modelInput.reasoningEffort.trim() === ''))
    )
    if ((body.skills !== undefined && !Array.isArray(body.skills))
      || (body.tools !== undefined && typeof body.tools !== 'boolean')
      || invalidModel) {
      sendJson(res, 400, { message: 'skills 必须是字符串数组，tools 必须是布尔值，model 必须是 { provider, model, reasoningEffort? }' })
      return
    }
    // 请求没带的字段保留当前值；model 为 null 才表示切回跟随主对话。
    const model = modelInput === undefined ? settings.model : normalizeModel(modelInput)
    const next = normalizeSettings({
      skills: body.skills === undefined ? settings.skills : body.skills,
      tools: body.tools === undefined ? settings.tools : body.tools,
      model,
    })
    const entry = ctx.fiber?.entry
    const editor = ctx.get('configEditor')
    if (entry === undefined || editor === undefined) {
      sendJson(res, 503, { message: '当前环境不能保存插件配置' })
      return
    }
    // 先取状态再写配置：写入会重建插件，配置接口本身也会随之重建。
    const state = await buildState(ctx, next)
    try {
      // 去掉旧版的总开关配置，之后由插件页的启停开关控制。
      await editor.edit(entry, current => {
        const { enabled: _enabled, model: _model, ...rest } = current
        return {
          ...rest,
          skills: next.skills,
          tools: next.tools,
          ...(next.model === undefined ? {} : { model: next.model }),
        }
      })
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
function handleMarks(marks, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD')
    sendJson(res, 405, { message: '只支持 GET' })
    return
  }
  sendJson(res, 200, { messages: marks.list() })
}

/** 润色进度接口：返回正在润色的会话、开始时间和可跳转的子会话地址。 */
function handlePolishing(runtime, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD')
    sendJson(res, 405, { message: '只支持 GET' })
    return
  }
  sendJson(res, 200, {
    sessions: [...runtime.sessions].map(([id, state]) => ({
      id,
      startedAt: state.startedAt,
      ...(state.target === undefined ? {} : { target: state.target }),
    })),
  })
}

/**
 * 安装插件：注册最终回答拦截和配置接口。
 * @param ctx 插件上下文。
 * @param config 插件配置（skills、tools）。
 */
export function apply(ctx, config) {
  const settings = normalizeSettings(config)
  // sessions 记录哪个主会话正在润色，供界面提示和跳转。
  const runtime = { sessions: new Map() }
  const marks = createMarks(ctx)

  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    let intercept = false
    try {
      intercept = shouldIntercept(ctx, options)
    } catch (error) {
      ctx.logger.warn(`[ai-deflavor] 判断是否润色失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return intercept ? wrapFinalAnswer(ctx, settings, marks, runtime, options, next()) : next()
  }), 'ai-deflavor: 拦截最终回答')

  // 润色结果落进会话日志后，把消息 id 记下来供界面打标签。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type !== 'assistant/message') return
    const text = messageText(event.data?.message)
    if (text === '') return
    marks.settle(session.id, event.data.message.id, text)
  }), 'ai-deflavor: 标记润色过的消息')

  // webServer 由其它插件按组合顺序挂载，用 inject 等它可用后再注册路由。
  // 路由默认要求认证，webServer 会在调用 handler 前完成凭据检查。
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      handler: (req, res) => handleState(ctx, settings, req, res),
    }), `ai-deflavor: GET/POST ${STATE_PATH}`)
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: MARKS_PATH,
      handler: (req, res) => handleMarks(marks, req, res),
    }), `ai-deflavor: GET ${MARKS_PATH}`)
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: POLISHING_PATH,
      handler: (req, res) => handlePolishing(runtime, req, res),
    }), `ai-deflavor: GET ${POLISHING_PATH}`)
  })
}
