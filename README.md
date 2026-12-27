# dsh-showshowwei

> 这话我记下了。这话我心里有数。你这话是在问别人，还是在问自己？行，这话我认。这话，你自己信吗？这笔账，我记着。我听着，你往下讲。

名字是「收收味」的谐音。这是个 DSH（DeepSeek Harness）插件：助手的最终回答在写进会话日志之前，先交给一个独立的润色子 agent 改写，界面和后续上下文看到的都是改写后的文字。

大肥鱼输出的内容有严重的 AI 腔调，而且根本看不懂，这严重影响了 vibe coding 的效率。于是有了 dsh-收收味。

## 工作方式

主 agent 正常生成回答，插件在 `llm/stream` 里扣下最终文本，交给一个独立的 one-shot 子 agent 改写；改写结果替换原文后再由 DSH 落库并显示。主 agent 的提示词、工具和上下文不变。

润色期间输入框上方显示「正在润色回答」和秒数。整条状态条可点开查看这次润色的子会话，实时看到它的输出和工具调用；结束后它以只读子会话留在「子智能体」列表里。选中技能时只告诉它技能名，由它用 DSH 的 `skill` 工具加载。

改写成功后，操作栏最右侧显示「已润色 10.2 秒 · 2.6k tokens」。tokens 只算这轮生成的输出，不含技能和工具定义；悬停可看是快速改写还是完整执行。标记存在 `~/.dsh/ai-deflavor-marks.json`，最多 500 条，重启后保留。

## 技能

不选技能也能跑，此时只有一份通用的编辑提示词。技能正文由润色 agent 用 `skill` 工具自己加载；候选来自项目与用户目录，以及已安装的技能包。

去 AI 味常用的三个：

- [lieflat-less-ai-tone](https://github.com/larashero3-dotcom/lieflat-less-ai-tone)：先检测 AI 写作痕迹，给出报告，再改写并复测。
- [humanizer-zh](https://github.com/op7418/Humanizer-zh)：中文去 AI 味的编辑规则与检查点。
- [student-style-solution](https://github.com/Aampidy/student-style-solution)：把解答写成便于誊抄的学生体。

## 安装

插件发布在 npm，包名 `dsh-showshowwei`。

1. 打开侧栏「插件」，点「添加插件」，填 `dsh-showshowwei` 后确认安装。
2. 装好后默认启用，在「设置 → 去 AI 味」或「插件 → 去 AI 味 → 设置」里配置。
3. 重启桌面应用。

也可以克隆仓库后，在「添加插件」里选目录：`git clone https://github.com/Aampidy/dsh-showshowwei.git`。

本插件声明支持 DSH `^0.4.0-rc.1`，更旧的 DSH 会被兼容性检查拒绝。

## 配置

侧栏「设置 → 去 AI 味」，或侧栏「插件」→「去 AI 味」→「设置」都可以配置；插件页对应行的开关控制启停，点开组件后也是同一份配置。

- **按技能完整执行**：默认开启，会明显变慢。原文写入临时文件 `draft.md`，结果写 `out.md`；除 `skill` 外只放行 `read`、`write`、`edit`、`glob`、`grep`、`bash`、`pwsh`（环境里有哪个给哪个）。技能脚本会真的执行，只装可信技能；沙箱沿用主会话，需要审批的调用按拒绝处理，也能写主会话可写的工作区。查技能和子 agent 共用 180 秒上限；拿不到文件工具或主会话在远程执行主机上时，退回快速改写。
- **润色模型**：默认跟随主对话。候选来自当前可用模型，按提供方分组；选定后可再选它公布的推理强度。已保存但当前不可用的选择会保留并提示。
- **润色技能**：最多 3 个，按顺序加载；规则冲突时由模型权衡。

保存会写回 profile 的 `cordis.patch.yml` 并重载插件一次，对应 `tools`、`skills`、`model`。

## 限制

- 去掉三个反引号代码块和行内代码后不足 60 字，或回答超过 24000 字符时不润色。
- 润色失败、超时或选中的模型不可用时原样放行，不退回主对话模型，也没有「已润色」标签。
- 生成中点停止，本轮尚未润色完的回答不会保留。
- 每次润色会留下只读的 one-shot 子会话日志（`origin=subagent`），日志含原文，会被会话检索索引到。
- 润色子 agent 沿用主会话的工作目录和预设，只能加载当前工作区、用户目录和技能包里的技能；选中的技能不可用时会跳过。

## 目录结构

```text
index.js            Host 半边：拦截、子 agent、标记接口
client.js           浏览器半边：设置页与插件页配置、润色进度与「已润色」标签
cordis.patch.yml    组合包补丁
locale/             插件标题与说明
docs/DETAIL.md      更细的说明
icon.svg            插件图标
LICENSE             MIT 许可证
```

## 开发与许可

改 Host 代码后重启桌面应用，改 `client.js` 后刷新页面；提交前运行 `node --check index.js` 和 `node --check client.js`。更细的流程、取舍和限制见 [docs/DETAIL.md](docs/DETAIL.md)。

MIT 许可，见 LICENSE。
