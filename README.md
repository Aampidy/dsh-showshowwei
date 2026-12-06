# dsh-showshowwei

> 这话我记下了。这话我心里有数。你这话是在问别人，还是在问自己？行，这话我认。这话，你自己信吗？这笔账，我记着。我听着，你往下讲。

名字是「收收味」的谐音。这是个 DSH（DeepSeek Harness）插件：助手的最终回答在写进会话日志之前，先交给一个独立的子 agent 按你选的技能处理一遍，界面和后续上下文看到的都是处理后的文字。

大肥鱼输出的内容有严重的 AI 腔调，而且根本看不懂，这严重影响了 vibe coding 的效率。于是有了 dsh-收收味。后来发现这套机制能做的事不止去味：只要换一个技能，回答就能变成别的样子。

## 工作方式

1. 主 agent 正常生成回答。
2. 插件在 `llm/stream` 里扣下最终回答的文本块，界面不会先闪出原文。
3. 润色期间输入框上方出现「正在润色回答，已 3 秒…」，秒数每秒递增。回答还没出来时，一眼能看出是在改写，不是断连。
4. 代码新建一个一次性子 agent，把原文和选中的技能说明交给它。开启「按技能完整执行」时，它还能用工具跑技能里的脚本。
5. 改写结果替换原来的文本，DSH 照常落库并显示。
6. 这条回答的操作栏最右侧出现「已润色 10.2 秒 · 2.6k tokens」，前一个是这轮润色的耗时，后一个只算这轮生成的 token。输入里的技能说明和工具定义不计入，拿它除以耗时就是生成速度。

主 agent 的提示词、工具和上下文保持不变。润色在独立子会话里进行，不占主对话的上下文。

## 技能

插件只负责拦截和替换，怎么改全看技能。技能就是一份写给润色 agent 的说明，里面写什么，它照做。不选技能也能跑，但只剩一份通用的编辑提示词，改动很轻。

同一套机制能做出完全不同的效果，换技能就行：

- 去 AI 味：删套话、拆排比，把 AI 腔压下去。
- 换口吻：回答变成猫娘，每句话喊一声主人。或者用 GPT 的说话方式重写，也可以换成客服、老教授这类角色的口气。
- 换文体：学生体、文言文，或者产品说明书那种写法。
- 只动格式：统一术语，补上标点和标题。

技能放在全局的 `~/.dsh/skills/` 或项目里的 `.dsh/skills/`，插件会自动列出来。写一个只要求「每句话后面加喵~」的极简技能，就能验证链路通不通：回答每句都带喵，说明技能真的传进去了。

去 AI 味最常用的三个：

- [lieflat-less-ai-tone](https://github.com/larashero3-dotcom/lieflat-less-ai-tone)：先跑脚本检测 AI 写作痕迹，给出分级报告，确认后再改写并复测。适合成稿清理。
- [humanizer-zh](https://github.com/op7418/Humanizer-zh)：中文去 AI 味的编辑规则与检查点，适合润色已有文本。
- [student-style-solution](https://github.com/Aampidy/student-style-solution)：把解答写成便于誊抄的学生体，适合题目解答类回答。

## 安装

插件以本地目录链接进 profile，不走 npm。

1. 克隆仓库到任意位置：

   ```bash
   git clone https://github.com/Aampidy/dsh-showshowwei.git
   ```

2. 打开 profile 的 `package.json`，桌面版在 `~/.dsh/profiles/desktop/package.json`。把 `@local/ai-deflavor` 加进 `dsh.profile.bundles` 和 `dependencies`：

   ```json
   {
     "dsh": {
       "profile": {
         "bundles": [
           "@deepseek-ai/dsh-base",
           "@deepseek-ai/dsh-web-app",
           "@local/ai-deflavor"
         ]
       }
     },
     "dependencies": {
       "@local/ai-deflavor": "link:/path/to/dsh-showshowwei"
     }
   }
   ```

   `link:` 后面换成克隆下来的目录。Windows 写成 `link:D:/path/to/dsh-showshowwei`，反斜杠在 JSON 里要转义，正斜杠更省事。

3. 可选：在 profile 的 `cordis.patch.yml` 里加一行，指定默认配置（见下一节）。
4. 重启桌面应用。

桌面版不会热更新 Host 代码，改完源码要重启。浏览器半边刷新页面即可。

## 配置

侧栏「插件」面板 →「去 AI 味」→ 行 `ai-deflavor` 的配置按钮：

- **启用去 AI 味**：总开关。
- **按技能完整执行**：给润色 agent 文件读写和命令工具，让它按技能说明跑脚本。默认开启，回答会明显变慢。
- **润色技能**：最多选 3 个，按顺序塞进提示词。候选来自项目和用户目录下的技能。

保存会写回 profile 的 `cordis.patch.yml`，并重载插件一次。配置文件长这样：

```yaml
- id: ai-deflavor
  name: "@local/ai-deflavor"
  config:
    enabled: true
    tools: true
    skills:
      - humanizer-zh
```

## 已润色标签

标签放在每条回答操作栏的最右边，格式是「已润色 10.2 秒 · 2.6k tokens」。前一个是这轮润色的耗时，后一个只算这轮生成的 token，输入里的技能说明和工具定义不算进去，按耗时一除就是生成速度。工具模式下多个 step 累加。悬停能看到这次走的是「按技能完整执行」还是快速改写。没润色的回答没有标签。

标记存在 `~/.dsh/ai-deflavor-marks.json`，最多保留 500 条，重启后历史标签还在。旧版本只存消息 id，后面才加上耗时和 token。

## 按技能完整执行

开启后，润色 agent 不再只是读一遍技能说明，而是像人一样把技能跑一遍：

- 插件建一个系统临时目录，原文写成 `draft.md`。
- 润色 agent 沿用主 agent 的预设，只放行读写文件、搜索和执行命令这几类工具（`read`、`write`、`edit`、`glob`、`grep`、`bash`、`pwsh`，环境里有哪个给哪个）。
- 系统提示要求它真的跑技能里的脚本、读参考资料，并把「先出报告、等用户确认」这类步骤当成已确认。
- 结果写进 `out.md`，插件优先读这个文件，没写才用它最后一条回复。
- 一次大约 30 秒到 1 分钟，超过 180 秒放弃，原样放行。
- 环境里拿不到工具时，自动退回只读技能说明的一次性改写，回答不会卡住。

技能里写的脚本会真的执行，只装可信的技能。

## 限制

- 回答太短（散文不足 60 字）、以代码为主或者超过 24000 字符时不润色。
- 润色失败或超时，原样放行，界面上没有标签。
- 润色 agent 沿用主 agent 的 provider 和模型，推理强度用模型默认值。
- 每次润色会留下一条子会话日志（`origin=subagent`），里面有原文，会被会话检索索引到。
- 生成过程中点停止，本轮已生成但没润色完的回答不会保留。
- 按技能完整执行需要权限模式允许执行命令，单条回答会晚 30 秒左右。
- 一次最多选 3 个技能，技能之间规则冲突时由模型自己权衡。

## 目录结构

```text
index.js            Host 半边：拦截、子 agent、标记接口
client.js           浏览器半边：配置页与「已润色」标签
cordis.patch.yml    组合包补丁
locale/             插件标题与说明
docs/DETAIL.md      更细的说明
icon.svg            插件图标
LICENSE             MIT 许可证
```

## 开发

改 Host 代码后重启桌面应用，改 `client.js` 后刷新页面。提交前可以用 `node --check index.js` 和 `node --check client.js` 过一遍语法。

更细的流程、取舍和限制写在 [docs/DETAIL.md](docs/DETAIL.md)。

## 许可

MIT
