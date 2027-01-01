<p align="center"><strong><a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.md">简体中文</a> &nbsp; | &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.en.md">English</a></strong></p>

<p align="center"><img src="./docs/assets/weixin-bridge-logo-final.png" alt="微信桥 · Weixin Bridge" width="144"></p>
<h1 align="center">微信桥 · Weixin Bridge MCP</h1>
## 既然已经有 ChatGPT App 和 Codex Remote，为什么还需要微信桥？

### 1. 微信是团队原本就在使用的工作入口

同事、客户、工作群、文件和日常沟通都在微信里。AI 可以直接参与现有工作流程，减少应用切换。

### 2. 一台工作站，多人共享 AI 能力

电脑上统一配置 AI、项目、工具和权限，团队成员使用自己的微信，按授权参与工作。

### 3. 不局限于 OpenAI 模型

配合 [CodexMM](https://github.com/joinwell52-AI/CodexMM)，DeepSeek、豆包等国产模型也可以使用 Codex 的工作能力。团队还可以通过 `@所有`、`@协作` 组织多个 AI 共同完成任务。

### 4. 手机直接连接电脑的工作成果

通过「我的文件」下载电脑上的文件原件，查看本地报告、经营看板，通过即页填写表单、确认数据、审批操作。

### 5. 微信可以成为企业自己的工作台

接入已有的网页应用、PWA 和业务系统。

---

**我认为，微信桥最有竞争力的定位是：**

> 一台电脑，一个 AI 工作站。  
> 每个人通过自己的微信参与工作。

对于只使用 ChatGPT 的个人用户，官方 App 可能已经足够。

**微信桥真正要服务的是已经在微信里工作的个人和团队。**

<p align="center">
  <a href="https://joinwell52-ai.github.io/weixin-bridge/#demo"><img src="./docs/assets/weixin-bridge-workbench.jpg" width="320" alt="微信桥，你的AI工作台！ (1:00)"></a><br>
  <strong><a href="https://joinwell52-ai.github.io/weixin-bridge/#demo">▶ 微信桥，你的 AI 工作台！(1:00)</a></strong><br>
  <a href="https://joinwell52-ai.github.io/joinwell52/zh/research/2026-12-19-weixin-bridge-workbench">实测图文与附件｜调查报告、Excel 价格表</a> &nbsp; · &nbsp; <a href="#dot-wechat">Dot 接入教程</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/wechat-demo.mp4">▶ 微信桥操作实测 (1:07)</a>
</p>

<p align="center"><strong><a href="#install-with-ai">立即安装</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/wechat-demo.mp4">▶ 67 秒操作实测</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/">团队协作示例</a> &nbsp; · &nbsp; <a href="docs/user-manual.md">使用手册</a></strong></p>

## 在 Codex 中安装微信桥插件

在「插件」中添加市场 `joinwell52-AI/weixin-bridge`，安装 **微信桥 · Weixin Bridge**。新开对话，说「连接微信」。需要 Node.js 22.13+ 和 npm，已有手动配置请避免重复启用。[安装、权限与卸载](plugins/weixin-bridge/README.md)

<a id="install-with-ai"></a>

## 一句话，让 AI 帮你安装

在能够执行本机命令和配置 MCP 的电脑端 AI 助手（如具备相应权限的 Codex）里，复制这句话：

```text
请帮我安装并配置微信桥：https://github.com/joinwell52-AI/weixin-bridge
```

AI 会检查 Node.js 版本、安装 MCP 并配置当前宿主。按提示重新加载 MCP 后，在电脑上要接入的对话里说「连接微信，个人线路」。

### 首次连接，扫码后请先在微信发「你好」

1. 用自己的手机微信扫描电脑浏览器里的二维码，确认授权。
2. **在手机微信里打开刚绑定的 ClawBot 对话，主动发送「你好」。** 微信桥通过这条消息获得回复所需的上下文。<br>
   <sub>为什么要先发「你好」？微信官方 iLink 接口的三个状态需要区分。参见<a href="https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md">腾讯官方协议说明</a>。</sub><br>
   <sub>① <strong>扫码成功</strong>只表示已授权，无法直接确认双向通信正常。</sub><br>
   <sub>② <strong>轮询成功</strong>时，消息列表也可能为空，无法证明实际消息能正常收发。</sub><br>
   <sub>③ <strong>发送成功</strong>也未必代表手机实际收到。腾讯仓库已有<a href="https://github.com/Tencent/openclaw-weixin/issues/264">类似问题反馈</a>。</sub>
3. 在手机上确认收到小桥的欢迎语。默认配置下，小桥还会问怎么称呼你。
4. 回到电脑上发起连接的原对话，确认线路已登记、正在监听。再从微信发「收到请回复 666」，核对原对话收到消息、手机收到对应回复。

<p align="center">
  <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/first-message-zh-CN.png" width="480" alt="微信桥扫码确认后的浏览器提示，等待用户在手机微信发送你好">
</p>

如果你的 AI 不具备本机安装或配置权限，使用[手工安装说明](#manual-install)即可。个人续聊无需另装 CodexMM；电脑和相应宿主需保持在线。不同宿主的能力和接入条件见[接入方式](#选择接入方式)。

**第一次试用：** 在电脑 Codex 对话里写三段编号文字，再从手机微信说「删掉第二段，把剩下的存成 TXT 发我」。核对手机收到的文件只含第一、三段，并回到电脑原对话确认刚才的交流。

团队使用需逐个授权微信账号；协作房间不是原生微信群，AI 订阅和模型使用仍须符合服务商授权。网页、表单和大文件访问需要可用的 HTTPS 转发服务。

遇到问题，请在下方反馈使用的客户端和卡住的步骤。

<p align="center"><em>既然你来过，或是偶然，或是注定。一颗星是我们永远的羁绊。谢谢你，你回眸的一秒。</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/weixin-bridge-mcp"><img alt="npm 版本" src="https://img.shields.io/npm/v/weixin-bridge-mcp?style=flat-square&amp;color=087c62"></a>
  <a href="https://github.com/joinwell52-AI/weixin-bridge/releases"><img alt="GitHub 发布" src="https://img.shields.io/github/v/release/joinwell52-AI/weixin-bridge?style=flat-square&amp;label=release&amp;color=087c62"></a>
  <a href="https://registry.modelcontextprotocol.io/?q=io.github.joinwell52-AI%2Fweixin-bridge"><img alt="官方 MCP Registry 已登记" src="https://img.shields.io/badge/MCP%20Registry-listed-087c62?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-087c62?style=flat-square"></a>
</p>

<p align="center"><strong><a href="https://github.com/joinwell52-AI/weixin-bridge/discussions/new?category=q-a">提问</a> &nbsp; · &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/issues/new">问题反馈</a> &nbsp; · &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/compare">提交 PR</a></strong></p>

<a id="dot-wechat"></a>

## 怎样把 ChatGPT · Dot 接到微信

**第一句话发给 Dot。** 打开你想接入的那段 ChatGPT · Dot 对话，发送 `加入微信`。例如，要在微信里问推广进度，就打开负责推广的 Dot 对话。

第一次使用前，请在 Windows 电脑上安装微信桥并[配对微信](docs/user-manual.md#第一次连接)，授权 Dot 连接这台电脑。电脑要保持联网、唤醒，微信桥要保持运行。已配对的账号可以复用，无需再扫码，也不用配置 Slack。

### 先和 Dot 单独聊

| 在哪里 | 你要做什么 | 看到什么再继续 |
| --- | --- | --- |
| ChatGPT 里的 Dot 对话 | 发 `加入微信`，点「个人聊天」，选择已配对的微信账号 | Dot 确认「正在监听」 |
| 手机微信里的「微信桥」 | 发 `线路`，找到「ChatGPT · Dot」或你接入的工作对话 | 记下它在这次列表中的编号，例如 2 |
| 同一个微信聊天 | 发 `选 2`，把 2 换成实际编号 | 微信桥回复「已切换到『ChatGPT · Dot』」 |
| 同一个微信聊天 | 发 `在吗？今天忙吗？` | 在手机上看到 Dot 的回答 |

以后只要这条线路标着「当前」，直接发消息即可。想接入另一段 Dot 工作对话，就在那段对话里重复以上步骤。每段对话有自己的线路。

### 让 Dot 加入已有的微信桥协作群

1. **在 Dot 里**发 `加入群聊`，点选「项目讨论群」等已有协作群，再选群内昵称，例如 `@Dot`。群主登记后立即生效。其他成员需等群主在目标群里发 `待审批AI`，再按提示发 `批准AI Dot`。
2. **在微信里的「微信桥」**发 `我的群聊`。如果「项目讨论群」排第 1，发 `选 1`。
3. **等微信桥回复「已切换到『项目讨论群』」**，再发 `@Dot 在吗？`。看到回答带有「【项目讨论群 · Dot】」，就说明这次回复来自群聊。

> **「我的群聊」只列出群，不会自动切换。** 如果当前仍是个人线路，输入 `@Dot` 也不会把消息转到群里。群内点名会把问题和近期群聊记录交给 Dot，回答对群成员公开。私人问题请先切回个人线路。

**暂停和恢复**　在原 Dot 对话里说 `退出微信`，按提示确认。以后在同一段对话说 `加入微信` 即可恢复。微信里的「停掉」会移除线路和群助手登记，临时暂停请用「退出微信」。

[查看完整教程和收不到回复时的排查方法](docs/dot-wechat.md)

## 哪里可以找到微信桥

- **开源源码** — [GitHub · joinwell52-AI/weixin-bridge](https://github.com/joinwell52-AI/weixin-bridge)，采用 [MIT 许可证](LICENSE)。
- **本机 MCP** — 从 [npm · weixin-bridge-mcp](https://www.npmjs.com/package/weixin-bridge-mcp) 安装，按 [快速安装与连接](#快速安装与连接) 启动微信通道并扫码。
- **离线安装包** — [下载 0.3.16 安装包](https://github.com/joinwell52-AI/weixin-bridge/releases/download/v0.3.16/weixin-bridge-mcp-0.3.16.tgz) · [发布说明与 SHA-256](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/v0.3.16)。
- **官方 MCP Registry** — [io.github.joinwell52-AI/weixin-bridge](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.joinwell52-AI%2Fweixin-bridge/versions/latest)，登记的是 npm 上的本机 stdio MCP。
- **MCP 目录** — [魔搭 MCP 广场](https://modelscope.cn/mcp/servers/joinwell52/weixin-bridge) · [MCP Servers](https://mcpservers.org/zh-CN/servers/joinwell52-ai/weixin-bridge) · [Glama](https://glama.ai/mcp/servers/joinwell52-AI/weixin-bridge) · [LobeHub](https://lobehub.com/mcp/joinwell52-ai-weixin-bridge) · [MCPBeat](https://mcpbeat.com/mcp-servers/joinwell52-ai/weixin-bridge/) · [MCP Server Hub](https://mcpserver.dev/s/weixin-bridge-wxbr_jid8ing)
- **开源项目清单** — [中国独立开发者项目列表（程序员版）](https://github.com/1c7/chinese-independent-developer/blob/master/.github/pages/README-Programmer-Edition.md#joinwell52---github) · [TensorBlock · Awesome MCP Servers](https://github.com/TensorBlock/awesome-mcp-servers/blob/main/docs/communication--messaging.md) · [Awesome Agent Clients · 移动与远程控制客户端](https://github.com/arach/awesome-agent-clients#mobile--remote-control-clients)
- **项目推荐** — [OpenGithubs · 用微信接续电脑上已有的 AI 对话](https://github.com/OpenGithubs/weekly/blob/main/recommend/weixin-bridge-20261227.md)

## 个人工作台 · 添加自己的应用

在电脑上给 Alex 添加「团队知识库」，手机上就能从「常用工作」直接打开。每个微信账号都有独立首页。下图使用示例账号，点击截图可放大。

<p align="center">
  <a href="./docs/assets/workspace-desktop-zh.png"><img src="./docs/assets/workspace-desktop-zh.png" width="460" alt="电脑端为 Alex 配置团队知识库并预览手机首页"></a>
  <a href="./docs/assets/workspace-mobile-zh.png"><img src="./docs/assets/workspace-mobile-zh.png" width="295" alt="手机端常用工作第一项为团队知识库"></a>
</p>

1. **选账号。** 在主管理端对 AI 说「微信桥设置」，打开「个人工作台」，在「编辑对象」中选择要使用这个应用的微信账号。
2. **添加网页。** 选择「HTTPS 网页 / PWA」，点「＋ 添加应用」。在「我的应用」中找到新入口，填入「团队知识库」。展开「配置」，在「应用网址」填入手机能访问的固定 HTTPS 首页。图中的 `https://example.org/wiki/` 仅作示例，请换成自己的网址，去掉登录凭据、查询参数和 `#` 片段。
3. **安排位置。** 点击图标更换样式，把分组改为「常用工作」，用「上移」「下移」调整顺序。核对右侧预览，点「保存修改」。
4. **手机打开。** 用刚才选的微信账号发送「工作台」，打开返回的链接，点击「团队知识库」。已打开工作台时刷新即可。网站仍按自己的规则登录，在微信里点返回可回到工作台。

**想放一个电脑上的看板？** 在 Windows 上展开「报告来源与授权」，点「登记报告文件」，选择不超过 4 MiB 的静态 HTML，核对路径并为当前账号点「授权」。选择「本机只读报告」和已授权的报告，点「＋ 添加应用」再保存。授权立即生效，隐藏或移除入口仍保留访问权。要停止共享，请点「撤销授权」。

[配置、迁移与回滚指南](docs/personal-workbench.md)

## 版本更新

<details>
<summary><strong>0.3.16 · 云端 Dot 直连微信，独立对话也能加入协作群</strong></summary>

在已连接这台电脑的 Dot 对话里说「加入微信」，选个人聊天和已配对账号。再说「加入群聊」，选已有协作群和昵称。回微信发「线路」，选中群后再 @ 它。[查看接入、退出与恢复步骤](docs/dot-wechat.md)

每个工作对话可以独立监听。微信发「我的群聊」可查群。群内可选择汇报本群工作或个人线路工作，个人摘要由本人审核后才公开。「我的文件」按修改时间倒序排列。

</details>

<details>
<summary><strong>0.3.15 · 「我的文件」显示修改时间，同名文件自动编号</strong></summary>

在微信发送「我的文件」，打开链接就能看到大小和修改时间。上传或归档四份同名的「报告.pdf」，会依次保存为「报告.pdf」「报告-1.pdf」「报告-2.pdf」「报告-3.pdf」。已有文件不会被覆盖，同一次归档重试不会再加一份。

时间取自工作台里这份文件，按电脑当地时间显示。编号只用于区分同名文件，不能判断哪份是定稿。

</details>

<details>
<summary><strong>0.3.14 · 第 9 条提醒、未读红点和待补发数量，微信直达「我的通知」</strong></summary>

**微信里多久没收到通知了？** 发「我的通知」，点开微信桥返回的专属链接，就能直接查看通知的来源和投递状态。想先看有没有新消息，发「工作台」，看首页的「我的通知」。

- **第 9 条提醒。** 同一微信账号使用当前会话凭据连续发出消息时，微信桥会在第 9 条消息末尾附上回复提示。回复任意字符（例如 `1`）即可。提示不单独占一条消息，第 10 条仍会尝试发送。遇到附件或正文空间不足，提示顺延到下一条能放下它的文字消息。9 是提醒阈值，微信实际接受多少条可能变化。
- **红点表示还没在工作台查看。** 升级后有新通知，首页图标右上角会显示红点。打开通知页后，同一账号的红点会消失。直接从微信打开「我的通知」也算查看。升级前的历史记录不会全部点亮红点。
- **待补发数量单独计算。** 如果首页显示「1 条待补发」，打开通知页只会清除红点。回到微信发「我的通知」，微信提供新凭据后，微信桥会尝试补发，平台受理后数量随之减少。仅刷新网页不会更新微信凭据。

**实测**　在 PC 微信连续测试中，第 9 条带提醒，第 11 条收到 `-2` 后排队。发送「我的通知」后，原消息自动补发，工作台待补发数量归零，同时收到通知页入口。

</details>

<details>
<summary><strong>0.3.13 · 主动通知失败自动排队，收到新消息后补发</strong></summary>

**主动通知发送失败后，怎样取回漏掉的消息？**

假设昨晚有几条推广通知没发出去。今天给微信桥发一句「线路」，只要微信带来了新的会话凭据，微信桥就会按原顺序尝试补发。正常聊天也能触发，无需专门发送「继续」，也不会重新运行原任务。

- **明确失败才自动排队。** 普通个人主动通知保留原投递编号和内容，重启后仍可恢复。同一凭据下不会反复重试。补发前重新检查账号绑定、授权和免打扰设置。群聊、审批和定时任务沿用各自的处理规则。
- **结果未知时先核对。** 发送「投递记录」查看状态。若请求可能已送达但回执丢失，微信桥不会盲目重发。「已受理」表示平台已接受请求，不能证明手机已读。
- **排查有据可查。** 通过 `weixin_delivery_status` 查看最近一次主动通知错误的 `last_notification_error`，包括错误码和时间。旧版本未记录的错误码无法追溯，升级不会批量重发旧失败记录。

**PC 微信实测**　将历史失败记录去重后，手动把 9 条不同的通知放回队列。只发了一次「线路」，PC 微信收到了全部 9 条通知和线路列表，逐条核对了原链接。

</details>

<details>
<summary><strong>0.3.12 · 任务监控与 MCP 自动重载</strong></summary>

### 电脑端任务监控

在电脑上对 AI 说 **微信桥设置**，打开 **任务监控**。比如一份个人报表还在生成，群聊里另一项任务正在等审批。点「等待审批」就能找到需要处理的对话，无需逐条切换微信线路。

- 按微信账号和任务状态筛选个人、群聊线路，查看本轮耗时和最近确认时间。状态包括正在执行、等待审批、需电脑确认、排队中、空闲和状态未知。宿主没有提供可靠进度时，页面会显示未知。
- 选择每 5、10、30 秒刷新或手动刷新。打开「本页状态提醒」，可在页面上看到审批和执行结束提醒。微信通知单独配置。
- 「最近异常」从近 24 小时的最近 100 条续聊记录中查找异常。点击「查看续聊诊断」进一步排查。

### MCP 自动重载

首次从旧版升级后，在宿主里重新加载一次微信桥 MCP，让常驻启动器生效。此后在原目录升级时，启动器校验新版工具清单并切换，当前对话保持连接。正在执行的调用由旧版完成，不会重复提交。新版加载失败时继续使用可用的旧版。更换安装路径、更新启动器本身或恢复已断开的连接仍需宿主重载。

</details>

<details>
<summary><strong>0.3.11 · 在工作台查看每个对话的任务状态</strong></summary>

出门前，你让电脑整理报表，又在另一个对话里安排了资料检索。现在打开微信，给微信桥发送 **工作台**，点开返回的链接，进入 **AI 对话**。不用逐个切换，就能看出哪项工作还在跑、哪项正等你决定。

| 对话旁的标记 | 你可以怎么做 |
| --- | --- |
| ● 正在执行 | 电脑正在处理任务。可以切到其他对话，稍后再看。 |
| ◆ 等待审批 | 点 **查看审批**，核对申请后选择「允许一次」或「拒绝」。查看审批不会切换当前对话。 |
| ▲ 需电脑确认 | 电脑已显示原生审批。回到电脑处理，普通微信回复不能批准这项操作。 |
| ◷ 排队中 | 有待处理的消息，无需重复发送。 |
| ○ 空闲 | 已核实当前任务结束，队列里没有待处理消息。 |
| ○ 状态未知 | 暂时无法核实进度。有上次确认时间时，点开可看具体时间。 |

**当前** 标出下一条微信会发往哪个对话，**已就绪** 表示线路可以接收消息。两者都不代表任务正在执行。

例如，微信审批超过 90 秒无人处理，支持回退的请求会转回电脑。微信桥确认电脑已显示审批后，标记变为 **需电脑确认**。只要同一任务仍在等待且状态可核实，标记就会保留。电脑处理后，工作台会依据新的任务进度更新。

对话列表在前台每 5 秒刷新，返回前台时立即刷新。此功能主要适用于 Windows 上的 Codex 和 CodexMM 个人线路。不同宿主可提供的状态有所不同，长时间没有新进度也可能显示未知。[查看状态依据和适用范围](https://github.com/joinwell52-AI/weixin-bridge/blob/v0.3.11/docs/conversation-task-status.md)

</details>

<details>
<summary><strong>0.3.10 · 大附件排队、重试与补发</strong></summary>

电脑在免打扰时段生成了报告，第二天同名文件又被覆盖，微信桥仍会投递排队时保存的那一版。

- 任务通知中达到 **1 MiB** 的附件默认独立保存。排队和重试共用一份快照，发送前核对账号、授权和文件摘要。文件损坏或丢失时停止发送，并在任务记录中说明原因。
- 断网或上传明确失败时按退避策略重试。若微信明确返回 `-2`，任务摘要和附件保留在队列，收到新的个人消息后再试。回执不明时先核对微信，避免重复发送。需要补发时，在原个人线路发送「投递记录」，按提示选择。补发需要原授权和内容一致的可用归档，不会重新执行任务。
- 新增第二个微信账号时，会等旧配对进程退出并释放数据库锁，减少切换时的启动失败。
- 普通聊天和群聊仍按原方式处理。快照不提高微信附件大小上限。升级可继续发送旧队列。设置 `WX_QUEUE_SNAPSHOTS=0` 可停用新快照，降级前先排空引用。[容量、排查与回退说明](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/attachment-queue.md)

</details>

<details>
<summary><strong>0.3.9 · 在微信里用即页审批 Codex 操作</strong></summary>

电脑上的任务等你批准时，点微信消息里的链接，或打开 **工作台 → 我的审批**。核对来源对话、操作和截止时间，点 **允许一次**，Codex 就能继续这项操作。点 **拒绝**，本次操作被阻止。历史记录可以查决定，执行结果请看原对话。

1. 接通 Codex 个人线路，在 **微信桥设置 → 主动通知** 中核对接收账号和电脑审批、微信审批开关。配置允许访问的 HTTPS 转发地址，在微信发送「工作台」并登录。
2. 在 Codex 选择「请求批准」，通过 `/hooks` 核对并信任 PermissionRequest 钩子。只有宿主交给钩子的请求才能在即页决定。文件补丁和 MCP 调用还需要对应的匹配规则。
3. 电脑发起的任务在切换线路后仍按原绑定通知。微信发起的任务需保持选中原个人线路。多条待审批可逐项处理。审批通知遇到 -2 会在约 3 秒后自动重试一次，无需发送「继续」。两次拒收后仍可在原截止时间前打开「我的审批」处理。投递失败会记录错误码，符合条件时在原有 90 秒内重试一次。未处理的原生请求交回 Codex。已弹出的窗口，包括部分浏览器上传下载，只能提醒时仍需在电脑决定。

**手机实测截图** · 操作核对图展示测试时展开原文的界面，图中审批链接已过期。

| 工作台入口 | 微信收到申请 |
| --- | --- |
| <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-1.jpg" alt="工作台入口" width="280"> | <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-2.jpg" alt="微信收到申请" width="280"> |

| 即页核对操作 | 我的审批记录 |
| --- | --- |
| <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-3.jpg" alt="即页核对操作" width="280"> | <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-4.jpg" alt="我的审批记录" width="280"> |

同时修复 [#3](https://github.com/joinwell52-AI/weixin-bridge/issues/3) 的 HTTPS 嵌套链接和报告正文误报。在个人工作台配置本地报告时，可逐项填写过期提醒小时数，填 0 关闭。手机按文件修改时间显示距今多久。

</details>

<details>
<summary><strong>0.3.8 · 跨线路审批提醒</strong></summary>

- 在电脑上打开「微信桥设置 → 主动通知」，为接收账号启用审批提醒和对应个人线路的电脑任务审批。切换微信线路后，已授权的提醒仍私发给原账号，不发到群里。
- Windows 上，微信桥只在识别到 Codex 弹窗事件并核对原对话后发送弹窗提醒。已在 Chrome 本机上传测试中验证，切换线路后 PC 微信收到一条提醒。浏览器上传、下载和 MCP 工具可能共用同一类事件。没有明确事件时不会根据等待时间猜测。
- 收到「电脑审批提醒」请在电脑决定。微信桥直连 Codex 时，已授权且无需填写字段的简单 MCP 确认可在微信按提示逐次处理。需要额外输入或无法安全展示的直连请求会被拒绝。微信发起的任务要在原个人线路上批准。

</details>

<details>
<summary><strong>0.3.7 · 即页独立自动升级</strong></summary>

安装自带即页 0.11.0。Windows 托管版自动测试 npm latest 的更新正式版，跨次版本和主版本均适用。即页升级无需等待微信桥发版。

</details>

<details>
<summary><strong>0.3.6 · 个人线路接通后自动开启审批转发与任务通知</strong></summary>

- **接通即生效**　新建 Codex 个人线路首次上线时，按账号设置自动开启「电脑审批」「微信审批」「自动通知」。无需再次确认。可在微信桥设置 → 主动通知分别关闭。重连保留手动选择，已有线路、群聊和定时任务不变。
- **切换线路也能处理电脑任务**　电脑发起的请求仍发到原绑定微信，微信发起的任务需保持原个人线路选中。转发审批不等于批准操作。
- **核对原请求**　点击即页，逐项选择「允许一次」或「拒绝」。无需再回复编号。
- **帮我批准**　自动审核由 Codex 处理。Windows 上已弹出的请求仅在检测到对应桌面事件后提醒，不保证捕获全部弹窗。

- **继续原对话**　微信个人消息直接进入 Codex 原生 Queue。即使桌面正打开这个对话，微信桥也无需另开写入会话。
- **权限跟随原对话**　选择「完全访问」时，从微信发起的任务也具有完全访问权限。需要逐次审批时，请在 Codex 选择「请求批准」，信任并启用钩子，并核对个人线路的微信审批开关。普通聊天不触发审批。[审批设置](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/command-approvals.md)
- **排查漏回**　在微信桥设置中打开「续聊诊断」，核对提交、执行和投递记录。提交结果不明时只核对原任务，避免重复执行。[恢复说明](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/personal-queue-diagnostics.md)

</details>

<details>
<summary><strong>0.3.4 · 原生看板与即页升级</strong></summary>

微信桥安装时自动带上即页 0.11.0。直接在微信要一份只读看板，手机上就能查看指标、图表和明细表，可选七种主题。无需另装即页。

**自动升级**　Windows 专用安装目录 Weixin-Bridge-App 默认每 6 小时检查一次。微信桥版本不变时，也会检查即页 latest 是否有新版。空闲时在临时目录校验包完整性，测试看板、表单回读、商品核价和账号隔离。测试失败保留当前版本，通过后自动切换，重启健康检查失败会回退。发「微信桥版本」查看，发「更新微信桥」立即请求检查。关闭自动更新、全局 npm 或自行部署的用户需自行更新。

**升级后的 MCP 连接**　首次从旧版本换到常驻启动器时，需要让宿主重新加载一次微信桥 MCP。此后在原目录升级，启动器保持当前连接，校验新版工具清单后自动切换。已开始的工具调用由旧版收尾，不会自动重发。后台重启期间新调用可能短暂等待。新版加载失败会保留可用的旧版。已打开的设置页如失效，请再说「微信桥设置」。更换安装路径、更新启动器本身或恢复已断开的连接仍需宿主重载。

Native dashboards, seven themes and automatic Instant Page patch updates on managed Windows installs. [English guide](https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.en.md).

**原生微信看板示例**

内置即页 0.11.0。收到微信消息后，用 `weixin_create_form` 传入原消息的 `event`、标题和 `dashboard`，链接发回原会话。看板只读，沿用表单链接的有效期。切勿转发含业务数据的链接。

支持 `hero`、`metrics`、`chart`、`section`、`cards`、`link`、`narrative`。明细用 `rows`，每行按列顺序传字符串。主题可选 `default`、`blue`、`mono`、`glass`、`dark`、`neo`、`editorial`。看板与登记、预填、商品参数互斥。

```json
{
  "event": "<WXBR event>",
  "title": "汽车租赁经营看板",
  "dashboard": {
    "purpose": "模拟数据 · 单位为万元",
    "theme": "glass",
    "blocks": [
      {
        "kind": "chart",
        "type": "bar",
        "title": "租金收入",
        "items": [
          {
            "label": "A",
            "value": 32.6
          },
          {
            "label": "B",
            "value": 24.8
          }
        ]
      },
      {
        "kind": "rows",
        "title": "门店明细",
        "columns": [
          "门店",
          "租金"
        ],
        "rows": [
          [
            "A",
            "32.6"
          ],
          [
            "B",
            "24.8"
          ]
        ]
      }
    ]
  }
}
```

</details>

<details>
<summary><strong>0.3.3 · 个人线路投递记录与补发</strong></summary>

**个人线路投递记录与补发**

1. 在微信个人线路发送「投递记录」，查看本线路最近 8 条个人投递。每条显示编号、状态和摘要。「已受理」只表示平台已接收请求，不能证明手机已收到或已读。
2. 结果未知时先检查微信。附件投递失败或未确认时，已启用的个人工作台会尝试保存原件。记录中有文件名时可发「我的文件」下载。工作台离线、空间不足或权限失效时可能无法保存。
3. 确认需要再发时，发送 `补发 1a2b3c4d`，把示例编号换成记录中的 8 位编号。补发可能造成重复收件。同一编号重复确认只创建一次补发，后续请查最新记录。箭头指向上一次投递，原任务不会重新执行。
4. 群聊、审批请求、历史版本未记录来源的消息不通过此入口补发。原件不可用、文件内容变化或权限不符时停止。渠道不支持回查时，原结果保持未知。

排队期间不发送等待提示。开始处理后，耗时超过 10 秒才按需提示一次。升级时保留原数据目录，重启后台并重新加载 MCP。

**个人工作台**

- 在电脑上按账号添加、改名、排序或隐藏内置工具、网页应用和本地 HTML 报告。查看应用来源、更新时间和授权账号。隐藏入口不会撤销访问权限，停止共享请修改授权。
- 在微信发送「工作台」。点击「我的文件」等入口打开详情，点击「返回工作台」回到首页。登录默认有效 10 天，每次访问自动续期，可按账号调整。首次授权链接仍为 10 分钟。
- 自建转发统一使用系统 SSH 环境，记录脱敏的错误原因。连续 3 次 SSH 失败或连续 3 次公网检查失败后自动重建工作台和转发服务，保留微信连接。升级无需初始化。

**链接与线路**

用「链接管理」设置全局或单个账号的权限。被过滤的网址不影响其余正文投递。首次使用数字命令前发送「线路」，列表失效时请重新获取。

**个人 Codex Queue 文件交付**

本轮交付目录内的文件不限格式，包括无扩展名文件。仅放入需要交付的成品。不超过 16 MiB 时直接发原文件。超过 16 MiB 时自动存入当前微信账号的「我的文件」，同一轮只发一个下载入口。默认单文件上限 1 GiB，每个用户总容量 5 GiB。链接失效可发送「我的文件」重新获取。需要本机工作台和公网转发可用。群聊不会自动存入个人目录。

**商品展示与购买意向**

商品页从即页 0.9.0 起提供。个人微信可看商品图、选规格和数量，核对单价及合计后再确认。确认时重新核价，结果可回读和归档。仅登记意向，不下单、不收款。[目录配置及后续同步](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/products.md)

升级时保留原数据目录，重启微信桥后台并重新加载 MCP，无需重新扫码。

</details>

<details>
<summary><strong>0.2.22 · 个人线路审批与任务通知</strong></summary>

- **个人线路审批**　电脑任务、微信任务可分别开启审批。仅有一项时免输编号，多项时按编号确认。
- **任务完成通知**　按线路选择文字或文字加附件，支持定时任务、失败重试、去重和通知记录。升级后重启微信桥后台并重新加载 MCP，保留原数据目录，无需重新扫码。

- **主动通知**　新增全局默认、账号自定义、免打扰和个人工作台「我的通知」。

- **双语上手指南**　GitHub 和 npm 首页提供中英文功能介绍、安装命令和使用手册入口。

- **群聊直接发送**　默认取消每人 10 条的本地上限。微信返回 -2 后，仅暂停该成员的投递。该成员在群里发言或发「继续」，微信桥按顺序补发。其他成员照常接收。
- **后台恢复**　默认配置下，MCP 运行期间会检查已绑定的后台服务是否退出并尝试恢复。Codex 和 CodexMM 接入时会检查聊天 ID。Excel 默认发送原文件。

- **断线恢复**　Codex 和 CodexMM 的个人桌面队列在提交前遇到临时连接异常时，会保留原问题并在后台静默重试，原线路恢复后自动提交，不再推送“桌面检测超时/原问题已保存”一类提示。已开始提交的消息只核对原回合，避免重复执行。
- **连接提示**　区分桌面未打开、检测超时和检测执行失败。单次桌面进程检测最多 15 秒，临时失败再试两次。这个时间仅用于检测连接。
- **长回复**　个人聊天的文字回复超过 4000 个 UTF-16 代码单元时，微信桥会优先按换行拆分并标注序号。每段单独记录投递回执，入队中断后可从未完成的段落继续。微信平台受理不代表手机已读。

- **微信桥设置**　在电脑端对 AI 说「微信桥设置」或「打开微信桥设置」。浏览器会打开本机设置页，可以查看当前转发地址、测试连接、切换免费与自建转发。无需桌面快捷方式。
- **生效时间**　保存后，工作台会在队列空闲且原分享链接到期后切换。微信绑定和聊天线路保留。

- **个人对话**　通过 Codex 或 CodexMM 桌面队列写文章时，电脑端直接显示正文。微信桥在回答完成后另行排版，无需模型把回复写成 JSON。
- **图片与文件**　微信桥自动回传本轮生成的图片和助手放入本轮交付目录的成品，支持一次交付多个文件。超过 16 MiB 走「我的文件」。发「只要文字」可跳过附件。
- **微信阅读**　微信桥排版的文章可作为 HTML 附件保存。工作台转发就绪后，另发在线阅读链接。助手自行生成的普通 HTML 只作为附件发送。
- **群聊**　保留原有分工和授权。发「@协作 问题」由小桥汇总，发「@所有 问题」让各助手分别回答。

</details>

<details>
<summary><strong>0.2.15 · 自动升级与回退</strong></summary>

**首次升级**　0.2.14 及更早版本需要先手动升级一次。请在原来的专用安装目录执行下面的安装命令，保留数据目录，重启微信桥后台。之后可在微信发「微信桥版本」确认自动更新状态。

按 Windows 文档安装在独立的 `Weixin-Bridge-App` 目录后，桌面默认后台启动约 15 秒后检查 npm 稳定版，之后每 6 小时检查一次。微信发「微信桥版本」查看正在运行的版本和更新状态，发「更新微信桥」立即检查。绑定账号只能触发固定包的检查，不能指定安装地址或命令。

后台会等待任务和工作台分享结束，下载并验证候选包，空闲后切换并重启。新服务未通过健康检查时恢复上一版程序。绑定、群聊和线路保存在原数据目录。已打开的 MCP 窗口在下次重新加载时使用新工具。设置环境变量 `WX_BRIDGE_AUTO_UPDATE=0` 并重启后台可关闭更新。全局 npm、源码目录、独立适配器和 CodeFlowMu 内置安装仍由各自的安装方式维护。

</details>

<details>
<summary><strong>0.2.14 · 文件回传与交互式计算</strong></summary>

- **个人线路回传**　Codex 和 CodexMM 桌面队列可将本轮生成的图片和文件发回原微信私聊。不限格式，无法预览时可下载原件。
- **交互式计算**　试着发「生成 HTML 报价单，数量乘单价，加运费，减优惠」。微信桥发送离线 HTML 附件，工作台转发就绪时还会发送在线阅读链接。
- **功能菜单**　个人和群聊都能发「AI能力」看功能，发「AI能力详情」看示例和格式。联网、识图、生图和文档生成取决于宿主工具和模型。
- **个人聊天响应**　用户原文排在前面，追踪编号放在末尾。立即提交给 AI，等待超过 10 秒才异步提示一次，正式回复就绪后立即交给发送队列。

</details>

## 快速上手 · Quick start

| 功能 | Features |
| --- | --- |
| **个人聊天**　在微信里切换电脑上的对话，接着上次的话题聊。 | **Personal chats** — Switch between desktop conversations in WeChat and pick up where you left off. |
| **多模型群聊**　用 CodexMM 给助手分配不同模型，点名提问或让小桥汇总。 | **Multi-model groups** — Assign models in CodexMM, mention an assistant or ask Xiaoqiao to summarize the discussion. |
| **主动通知**　一次授权，同一微信账号的多条线路共用设置。 | **Proactive notifications** — Authorize once per account and view delivery status in the mobile workspace. |
| **操作审批**　在微信确认电脑上的单次命令。只有一项时直接回复「同意」或「拒绝」。 | **Command approvals** — Reply with `/approve` or `/deny` for one request. Add the six-digit code if several are pending. |
| **文件与表单**　收发图片和文件，在手机工作台填写表单。 | **Files and forms** — Exchange images and documents and fill out forms on your phone. |

<a id="manual-install"></a>

**手工安装 · Manual install** &nbsp; Node.js 22.13+

```sh
npm install -g --ignore-scripts weixin-bridge-mcp
```

1. 在 Codex、Cursor、Antigravity IDE 等 MCP 客户端添加本地 stdio 服务，启动命令填 `weixin-bridge-mcp`。<br>
   Add a local stdio server in Codex, Cursor, Antigravity IDE or another MCP client. Set the command to `weixin-bridge-mcp`.
2. 在目标聊天里说「连接微信」，选择个人或群聊线路。首次连接时扫码确认，再在微信里发「你好」。<br>
   Ask the assistant in the chat you want to connect to run `weixin_connect`. Choose a personal or group route. For a new account, scan the QR code, confirm and send “Hello” in WeChat.

[中文使用手册](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/user-manual.md) · [English user guide](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/user-manual.en.md) · [Full installation instructions](https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.en.md#quick-start--installation)

[多模型群聊](#codexmm) · [哪里可以找到微信桥](#哪里可以找到微信桥) · [快速安装](#快速安装与连接) · [功能说明书](docs/user-manual.md) · [验收记录](docs/acceptance.md)

![微信桥 · Weixin Bridge。在微信里与数字员工协作，电脑上通过工作台查看对话和个人文件。](./docs/assets/weixin-bridge-promo.png)

## 在微信里批准或拒绝电脑操作

电脑上的 Codex 等你批准一条命令时，微信桥可以把命令和来源私发到你选定的微信。先在电脑上打开 **微信桥设置 → 主动通知**，选择接收账号，允许主动通知和审批提醒，按需调整个人线路开关。

| 任务从哪里发起 | 打开哪个开关 | 条件 |
| --- | --- | --- |
| Codex 电脑输入框 | 开启电脑任务审批 | 安装并信任 PermissionRequest 钩子，微信可停留在其他线路 |
| 微信个人对话 | 开启微信任务审批 | 使用 Codex Queue，微信保持选中原线路 |

个人聊天始终通过原生 Queue 续聊，沿用原对话权限。完全访问下，微信发来的任务也有同等权限。需要审批时，请先在 Codex 中选择「请求批准」。只有收到真实的操作审批请求、已启用并信任 PermissionRequest 钩子、已授权对应线路时，微信桥才会转发支持的审批。微信任务还需保持该个人线路选中。电脑任务和微信任务分别授权。关闭转发不会降低原对话权限。

新接通的 Codex 个人线路按账号策略默认开启电脑审批、微信审批和自动通知，无需再次确认。可分别关闭。重连不会重新打开手动关闭的开关。自动通知只监听后续任务，附件按账号设置发送。Codex 需处于「请求批准」模式。只会转发支持的单次操作申请，群聊和委托任务不参与。安装 MCP 本身不会自动信任钩子。

- 原生审批在即页逐项处理。若收到仅提醒的消息，请回电脑处理。旧版文字审批只按对应消息提示操作。

[配置 Codex 钩子与检查授权范围](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/command-approvals.md) · [自动发送任务结果与附件](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/task-notifications.md)

## 主动通知

在电脑上说「微信桥设置」，打开「主动通知」。先选微信账号，打开「允许主动通知」并保存。同一账号的所有聊天线路共用一份设置，收到通知不会切换当前对话。

- **全局默认** 初始接收任务完成、定时汇报、异常提醒、审批确认以及图片和文件。任务进度和免打扰初始关闭。
- **按账号调整** 打开「自定义」可单独设置。取消自定义并保存，恢复全局默认。关闭主动通知会保留自定义内容，普通聊天照常收发。升级后原有专用授权保持原范围，直到你主动修改。
- **手机查看** 发「我的通知」直达通知页，查看接收类型、免打扰和最多 20 条通知的投递状态，待补发项优先显示。发「工作台」可先看未读红点和待补发数量。提供来源线路的通知会显示线路名称。权限只在电脑端修改。

先在个人线路发一条消息，再用电脑上的「发送测试通知」核对收件。免打扰按电脑时间计算，期间的通知会排队。定时任务由宿主安排，微信桥负责投递。平台受理后仍需在微信确认收件。

<a id="codexmm"></a>

## 微信桥 + CodexMM｜在微信里和多个 AI 模型聊天

[CodexMM 多模型启动器](https://github.com/joinwell52-AI/CodexMM) 让你在电脑上给不同的 Codex 对话选择不同模型。微信桥把这些对话接到手机上。你可以在同一个微信 ClawBot 窗口里切换私聊，也可以把几个助手请进同一个群，一起讨论。

**比如，租车公司周末要不要降价？** 假设你用 DeepSeek 做「财务助手」，用豆包做「运营助手」。在微信桥群聊里，可以这样问：

| 在微信里发送 | 谁来回答 |
| --- | --- |
| `@财务助手 日租金从 150 元降到 135 元，出租率要提高多少才能保住收入？` | 只请财务助手算账，群成员都能看到答案。 |
| `@所有 周末要不要降价？各说一个理由。` | 小桥和群内已获准参与的助手分别回答，方便比较不同模型的判断。 |
| `@协作 @财务助手 @运营助手 周末要不要降价？请算出保本条件，给出试点方案。` | 两位助手分工分析，小桥汇总成一份答复。发 `协作状态` 可查看分工和进度。 |

### 把两个模型接进同一个群

1. **在电脑上选模型。** [安装 CodexMM](https://github.com/joinwell52-AI/CodexMM/releases/latest)，配置要使用的模型服务，并在 CodexMM 独立配置中[接入微信桥](#快速安装与连接)。新开两个聊天，分别选择模型，各自连接为个人线路。已有微信账号可复用。
2. **另开一个聊天建群。** 连接微信时选择「群聊线路」，填写群名并选择群主微信。手机上发 `线路`，按列表回复 `选 2` 进入群聊（以实际序号为准）。
3. **把个人助手登记到群里。** 在群里发 `登记我的AI`，5 分钟内回复列表编号，如 `1` 使用默认昵称，或 `1 财务助手` 自定昵称。群主直接加入，其他成员由群主发 `待审批AI`、`批准AI 财务助手`。也可在工作台「成员与群聊」点「＋ 添加我的 AI」。被点名后，问题和近期群聊记录会进入该对话，答复公开到群里。
4. **按群分享工作进展。** 线路本人发 `开启汇报 @财务助手` 后，群成员可发 `@财务助手 汇报今天的工作` 或 `@所有 汇报工作`。默认先将草稿私发给本人，按提示在申请后 30 分钟内确认发布或取消。发 `@小桥 汇总工作` 查看今天每位已授权助手最近公开的一份汇报。定时汇报和成果文件默认关闭。

> **群聊范围**　这是微信桥在 ClawBot 中提供的群聊。被点名的助手会收到问题和近期群聊记录，答复会分享给群成员。想单独讨论，请切回个人线路。使用「@协作」需接通群聊的桌面队列。请保持对应的电脑会话在线，模型用量按各自服务商的规则计算。

[下载 CodexMM](https://github.com/joinwell52-AI/CodexMM/releases/latest) · [微信桥群聊指南](docs/user-manual.md) · [旧版 Windows 便携工具](https://github.com/joinwell52-AI/weixin-bridge/tree/main/tools/codex-multimodel-launcher)

<h1 align="center"><a href="https://joinwell52-ai.github.io/weixin-bridge/">微信桥值得用吗？</a></h1>

## 群聊 HTML 文章 · 在线阅读与离线保存

开启默认工作台后，微信桥为每位群成员分别发送 HTML 附件和 HTTPS 在线阅读链接。手机点链接查看图文、图表和试算器，电脑可保存附件离线打开。链接默认有效 1 小时，沿用 `formLinkTtlSeconds`。拿到链接的人可以阅读，请勿转发。免费转发暂不可用时，附件照常排队，链接最多等待 24 小时。

使用 Codex 或 CodexMM 群聊队列线路，直接发「@小桥 把讨论整理成 HTML 文章，带图表和试算器」。助手提供内容和数据，微信桥生成单个 HTML 附件，按群成员分别投递。无需给助手开放电脑文件写入权限。

- **离线阅读**　下载附件后用浏览器打开。文章可以包含内嵌图片、条形图和可修改数值的试算器。离线打开不依赖公网转发。
- **重发文章**　发「@小桥 再发一次 HTML」，取回这位助手在本群分享的最近一篇 HTML 文章。私聊文件不会自动带进群。
- **手机预览**　在「我的文件」中可预览最大 16 MiB 的 HTML。普通网页仅静态展示，禁用脚本和外部资源。只有通过模板校验的微信桥文章可运行内置试算器。下载原件后请只打开可信文件。

### 查询个人和群聊 AI 能力

个人和群聊线路都可以发「AI能力」「助手能力」或 `/capabilities` 查看功能菜单，无需先使用某项功能。群聊也可以发「@小桥 AI能力」，只有查询者收到菜单。

发「AI能力详情」或 `/capabilities details` 查看指令示例和回传格式。联网、看图、生图和文档处理取决于当前模型和宿主工具。在线阅读需要工作台转发就绪。

### 群聊文件和回复恢复

在微信里点名助手，例如「@小桥 把讨论整理成 PDF 发到群里」。使用 Codex 或 CodexMM 队列线路时，宿主需具备相应的文档生成工具。

- **群聊附件** — 每位助手每轮可返回一个文件，最大 16 MiB，支持 HTML、PDF、DOCX、XLSX、PPTX、CSV、MD 和 TXT。微信桥按成员分别排队投递。
- **重发文件** — 发「@小桥 再发一次 PDF」可取回该助手通过此功能在本群分享的最近一份 PDF。私聊文件不会自动进入群聊。
- **迟到的回复** — 桌面会话等待超时后，微信桥继续检查原任务，取回答案后再投递。群消息默认直接投递，不设 10 条上限。微信返回 `-2` 时，仅暂停该成员的投递。成员在群里发言或发「继续」后，微信桥自动补发被拒和排队的消息。

升级请保留原数据目录，无需重新初始化或扫码。

- 个人线路和群聊线路分开管理。群内可用「成员」查看成员，用「@所有」分别提问，或用「@协作」让助手分工汇总。
- 支持群内图片和文件转发，改进附件解析、回复分发与线路名称显示。
- CodeFlowMu 专属线路保留任务授权和专属工作台。切到该线路后发「任务列表」或「工作台」，切回个人线路后再发「工作台」可打开微信桥个人入口。CodeFlowMu 独立安装的微信桥需单独升级。

## 选择接入方式

| 接入方式 | 可以做什么 | 配置入口 |
| --- | --- | --- |
| **按聊天直接接入（默认推荐）** | 在 Antigravity IDE、Cursor、Codex 等宿主的任意聊天窗口直接绑定微信。**一个聊天对应一条独立线路**，多聊天同时在线不撞锁；在微信发「线路」「选 1 / 切到 名称」或在手机工作台点选即可切换当前对话。 | [快速安装](#快速安装与连接) · [工具说明](docs/tools.md) |
| **独立会话 / 后台自动续聊** | 续聊 Codex 指定会话、通过 Cursor CLI 接入 Cursor，或连接支持 ACP、HTTP 会话事件的其他宿主；独立应用也可用 MCP 调用微信收发工具。 | [宿主接入](#通用宿主接入) · [内置宿主](docs/product-design.md#内置宿主接入) |
| **CodeFlowMu 任务接入** | 从微信进入已授权的任务聊天。进度、审批和业务结果由 CodeFlowMu 处理，需要填写或确认时可用即页。 | [CodeFlowMu 配置](docs/codeflowmu-host.md) |

微信桥（**WXBR**）是通用 MCP。扫码绑定、消息收发、按聊天分线路路由、附件和投递回执均由微信桥提供，npm 包名为 `weixin-bridge-mcp`。

**正文链接**　在电脑打开「微信桥设置 → 链接管理」，按全局或微信账号选择禁止、白名单或允许所有 HTTPS 链接（默认）。使用白名单时每行填一个可信来源，例如 `https://github.com`。白名单也保留原有宿主授权。个人、群聊、主动通知及定时消息的正文可包含多条链接，未授权网址替换为 [×]，其他段落保留。禁用链接也会影响工作台等入口。[回执说明](docs/tools.md)

发送「线路」后再用「选 1」或「停掉 1」。编号对应本微信账号最近一次列出的线路，改名或换序不会改变编号指向。列表未经微信受理或原线路已失效时，请重新发送「线路」并核对后再操作。

**一个聊天对应一条线路。** Windows Codex 和 CodexMM 使用 Queue 自动续聊。Cursor 和 Antigravity 当前窗口由宿主按 `weixin_connect` 返回的 `listener_args` 启动本地静默等待，保留配置目录、聊天 ID、微信账号并补充真实标题和宿主名。空等期间不调用模型，处理完消息后需由宿主再次启动等待。仅在明确需要独立会话时选择 CLI。微信发「线路」查看列表，「选 1」切换，「停掉 1」断开。

同一个 ClawBot 也可同时接入已授权的 Codex 与 CodeFlowMu 对话。发「线路」查看线路，再回复「选 1 / 我选 1」切换。进入 CodeFlowMu 后，发「任务列表」查看已授权任务。切换前已发出的消息仍按原线路标注并回复到这个 ClawBot。

## 功能说明

| 功能 | 使用方式 |
| --- | --- |
| 按聊天分线路与双向管理 | 每个绑定微信的聊天窗口对应一条独立线路，内置 `weixin-bridge-service wait` 实现 **0 模型额度消耗**静默等待；微信发「线路」查看、「选 1 / 切到 名称」切换、「停掉 1 / 断开 名称」远程停掉，电脑端断开也即刻下线，消息只投递给当前激活聊天。 |
| 聊天、查进度和续办 | 在微信中续聊已绑定的 AI 聊天或 CodeFlowMu 任务窗口。每个窗口保存自己的对话，回复默认带宿主与对话署名。 |
| 发起任务 | 在微信说「帮我发起一个交车任务」。需要填写资料时，收到一张本次专用的即页，手机点开即可填写。CodeFlowMu 正式创建后，微信收到任务号。 |
| 补材料和办审批 | 查看明细或办理确认时，打开原会话中的即页链接。CodeFlowMu 校验权限和版本，正式办理结果回到原会话。 |
| 通知和投递查询 | 为宿主开通主动通知后，可使用已建立会话的可用上下文发送通知。宿主可以查询微信侧投递状态。 |
| 图片和文件 | 宿主可在自己的授权目录收发图片和文件，单个附件上限 16 MiB。 |
| 个人工作台 | 在原会话发送「工作台」或「我的工作台」，打开可切换的聊天线路列表和个人文件。支持在网页一键切换当前聊天线路，以及批量上传、重命名和下载个人文件。管理员授权的文件夹可查看和下载。[预览工作台](examples/workbench.html) |
| 多账号和通用接入 | 一个桥进程可管理多个已授权的机器人账号，按宿主授权隔离。`weixin_connect` 可传 `account_id`（例如 `weixin2`）再扫一个微信号。其他应用可通过标准 MCP 工具复用微信收发、附件和投递状态查询。 |
| 群聊 | 在 Codex 等宿主中新开独立对话，连接微信时选择「群聊线路」并填写群名。微信工作台不能建群。微信里可以发「拉人」「加群」「退群」「改群名」「解散群聊」「群成员」。群聊内普通消息由本机转发，并带发信人称呼。 |

<details>
<summary>查看工作台实图</summary>

![微信桥个人工作台，显示对话列表和我的文件，使用演示数据](./docs/assets/workbench-preview.png)

</details>

## 多账号接入与群聊

一个微信桥后台可同时接入多个微信号，并把「**每人一条私人线路**」与「**群聊线路**」清晰分开：

1. **多账号一键扫码接入**：在 MCP 宿主调用 `weixin_connect` 时可传 `account_id`（例如 `weixin2` 或 `"new"` 自动分配新编号），直接弹窗扫码加入第二个微信号，后台热加载生效、无需重启主服务。若本机已存在绑定账号且未指定目标，宿主会先列出已有账号供确认，避免误绑。
2. **个人线路与群聊线路**。同一微信号可以绑定多个个人话题，每个话题有独立的对话记录。群聊只能在新对话中创建，同名群聊也各自独立。先选线路类型，再选微信账号或扫码，扫码不属于线路类型。每个人平日在自己的私人聊天线路与 AI 单独对话，上下文完全隔离；需要多人协作时，创建一个群聊线路并拉入其他已绑定成员。成员在微信发送「线路」仅可见「本人私有线路 + 自己加入的群聊」，回「选 序号」即可在私人窗口与群聊之间自由切换。
3. **日常聊天 0 额度本地直转（文字 / 图片 / 文件）**：进入同一群聊且已激活微信会话的成员之间，发送普通文字、图片或文件时，由本机微信桥直接下载并带 `[群名][称呼]：` 标识转发给群内其他在场成员，并回显给发信人自己，**不唤醒 AI、消耗 0 模型额度**。
4. **点名群聊 AI**：用 `@小桥` 或 `@xiaoqiao` 叫默认 AI。配置额外助手后，也可用 `@文档助手` 等名称点名。多个助手可读同一段群聊上下文，署名回复发给在场成员。[配置及运行说明](docs/multi-account-room-spec.md#本地运行方式)
5. **工作台「成员与群聊」面板**：管理已有群聊，邀请成员、配置群聊助手或确认解散群聊。个人线路保留自己独立的聊天记录。

| 微信端群聊命令 | 英文 / 斜杠别名 | 说明 |
| --- | --- | --- |
| `群聊帮助` | `/group help` | 查看群聊命令 |
| `称呼 <名字>` | `Call me <name>` | 设置本账号显示称呼（支持无空格写法，如 `称呼猪猪侠`） |
| `建群 <群名>` | `/group create <name>` | 仅提示在宿主中新开独立对话并选择群聊线路 |
| `拉人 <称呼或账号>` | `/group invite <name>` | 群主邀请其他已绑定微信号加入当前群聊并发送加群通知 |
| `加群 <群名或邀请编号>` | `/group join <name or invite ID>` | 接受有效邀请，再通过 `线路` → `选 序号` 进入 |
| `退群` | `/group leave` | 退出当前群聊 |
| `改群名 <新名称>` | `/group rename <name>` | 群主修改当前群名称 |
| `解散群聊` → `确认解散` | `/group dissolve` → `/group dissolve confirm` | 群主两步解散当前群聊 |
| `群成员` | `/group members` | 查看群主、成员与已登记的 AI |

> **提示**：未发送过入站消息的微信号处于未激活状态，无法接收微信主动下发；新接入成员需先在微信向机器人发送任意一句话激活会话，再接收群聊邀请与直转消息。详见 [多账号与群聊设计文档](docs/multi-account-room-spec.md)。

## 插件如何分工

**微信桥**是本机微信通信插件，提供扫码、收发、账号隔离、队列及投递回执。**CodeFlowMu** 是首发宿主，数字员工身份、任务归属、执行、状态和审批由宿主负责。**即页**按当前任务生成手机可打开的填写或确认页面。

## 首发验收

普通微信真机已验证扫码、文字收发、打开链接、在已有会话中主动通知、接收入站图片，以及同一宿主多聊天窗口按聊天分线路与切换。两个微信账号已接入同一本机 Codex 对话。Windows 安装回归验证了即页预填、修改保存及按原账号回读。CodeFlowMu 接入由项目方确认跑通。[分项验收记录](docs/acceptance.md)

### 微信文件交付

- **Excel** 直接发送可编辑的 `.xlsx` 原文件，在微信里点开预览。只有明确要求 PDF 时才转换。文件分享工具不支持 Excel 链接，不能因此擅自转换格式。
- **Word、PPT、PDF 和图片** 直接发送原文件或原图。
- **HTML 文章** 提供在线阅读链接和离线原文件。在线填写、登记或提交数据优先使用即页表单。

## 快速安装与连接

**Codex / CodexMM 复用微信账号**　同一个微信可以接入多个独立聊天。选择个人线路和已有账号后，微信桥按聊天分别登记。宿主调用 `weixin_connect` 时，`account_id` 指定微信账号，`window_id` 指定目标 Codex 线程。若网关未代填，请在目标聊天的 PowerShell 工具中读取 `$env:CODEX_THREAD_ID`。不要填微信返回的 `conversation_id`、昵称或其他聊天 ID。遇到 ID 错误无需重新扫码。

### 在 MCP 宿主内一键连接（推荐，跨平台）

在 MCP 宿主（Antigravity IDE、Cursor、Codex 等）内可直接连接微信。登记 `weixin-bridge-mcp` 时，首次安装可省略 `WX_MCP_PORT` 和 `WX_MCP_TOKEN`。在宿主聊天里调用 `weixin_connect`，微信桥会打开本机扫码页；手机确认后，微信收发在后台运行。微信要求配对码时，直接在扫码页输入。已经绑定的账号会继续使用原配置，多开聊天窗口共享同一个后台通道，并各自以独立聊天线路在线等待、互不冲突。

新聊天接入时先选 **个人线路**或 **群聊线路**。个人线路仅绑定一个微信。群聊线路需要群聊名称和独立聊天，创建者成为群主。已授权的微信可复用，首次扫码后在宿主完成线路登记。

新建默认配置时，手机确认扫码授权后，在原微信会话发一条「你好」。小桥会回复欢迎语并询问怎么称呼你。微信桥会用随 npm 包安装的即页开通工作台，通过模式 `0` 把入口发回同一会话。Windows x64 找不到 `cloudflared` 时会下载并校验官方客户端。临时转发不可用时，可继续收发微信文字，稍后在微信里发「工作台」重试。已有手工配置继续使用自己的发布服务和转发模式。

也可运行 `weixin-bridge-service setup` 创建默认本机配置并打开扫码页。微信桥会自动分配并保存端口，生成可导入宿主的 `mcp_config.json`。授权失效后，在宿主里重新调用 `weixin_connect`，或运行 `weixin-bridge-service setup --repair` 用同一个微信重新绑定。AI 会话接入和手机表单分别按下文配置。

### 一台电脑，一个工作站

在同一台电脑、同一系统用户下，Codex、CodexMM、Cursor 和 Antigravity 的标准安装共用微信账号、线路列表、工作台、我的文件和转发设置。每个聊天保留自己的上下文。不同电脑各自独立，请勿用网盘同步运行目录或复制微信登录凭据。自定义目录和显式端口、令牌的专用集成保持隔离。

1. **首次接入**　在希望作为主管理端的宿主中先启动微信桥 MCP，打开一个聊天，说「连接微信」。先选个人线路或群聊线路，再选账号。第一次授权时扫码，按提示在微信发「你好」，回到原聊天完成登记。
2. **加入另一宿主**　在同一电脑的 Cursor 等宿主中启用微信桥 MCP，说「连接微信，个人线路，复用已有账号」。按昵称和账号编号选择已有在线账号。无需初始化或重复扫码。在手机发「线路」核对，再按最新列表回复「选 2」切换。
3. **从旧版升级**　只有一套标准配置时自动沿用。发现多套旧配置时，在希望作为主管理端的宿主中说「微信桥设置」，在「宿主管理」选定原来存有账号和线路的目录，重新加载各宿主的 MCP。旧目录保留，数据不会自动合并。授权过期时用原微信续授权。
4. **交接管理权**　在「微信桥设置 → 宿主管理」点击在线目标旁的「设为主管理端」并确认。原主管理端离线后，也可从其他在线宿主打开页面手动交接。后台异常退出时，其他在线宿主可恢复服务，管理权保持不变。已关闭的聊天窗口仍需重新打开才能继续处理消息。

#### 说「初始化微信桥」会发生什么？

调用 `weixin_initialize` 会打开本机确认页。打开页面不会重置任何数据。

| 选择范围 | 哪些宿主可以操作 | 结果 |
| --- | --- | --- |
| 1. 重置当前聊天线路 | 所有宿主 | 仅断开当前聊天，需要真实聊天 ID |
| 2. 重置本宿主的全部线路 | 所有宿主 | 例如在 Cursor 里只断开归属 Cursor 的线路 |
| 3. 初始化整个微信桥 | 仅主管理端 | 点击确认并输入「初始化整个微信桥」后切换为空白配置。所有宿主需重新加载 MCP，再重新扫码 |

前两项保留微信账号、群聊成员、其他宿主的线路和工作台数据。无法确认归属的旧线路不会被批量删除。全局初始化也会保留旧数据目录。详见[管理范围说明](docs/tools.md)。

### 命令行手工安装与联调（PowerShell 示例）

使用 Node.js 22.13 或更新版本。也可以从 [GitHub Releases](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/v0.3.16) 下载 `.tgz`，将下面 `npm install` 命令里的包名和版本换成下载文件的完整路径。

已有绑定升级时，在原安装位置更新 npm 包，使用原来的配置和数据目录重启微信桥服务及对话适配器。CodeFlowMu 用户可在「设置 → MCP 插件」升级微信桥，再重启该宿主的微信接入。原授权仍有效时无需重新扫码。

```powershell
$wxInstall = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App'
New-Item -ItemType Directory -Force $wxInstall | Out-Null
Set-Location $wxInstall
npm install --ignore-scripts 'weixin-bridge-mcp@0.3.16'

$wxPackage = Join-Path $PWD 'node_modules\weixin-bridge-mcp'
$env:WX_MCP_CONFIG = Join-Path $wxPackage 'examples\core.config.json'
$env:WX_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge'
$env:WX_MCP_PORT = '8766'
$env:WX_TRAINING_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:WX_MCP_TOKEN = $env:WX_TRAINING_TOKEN
.\node_modules\.bin\weixin-bridge-service.cmd check
.\node_modules\.bin\weixin-bridge-service.cmd bind training --qr-page
```

在电脑浏览器打开终端输出的本地扫码页，用授权测试微信扫一扫，再在手机确认。若提示配对码，将手机上显示的码输入本机终端。绑定成功时，微信桥立即向扫码账号尝试发送欢迎语，询问怎么称呼并提示如何改机器人备注。扫码页和终端会报告欢迎语是已获平台受理还是发送结果未确认。手机显示需单独核对。同一账号只保留一个轮询进程。绑定成功后，在配置服务环境的终端执行 `.\node_modules\.bin\weixin-bridge-service.cmd serve`。

在另一个注入相同 `WX_MCP_PORT` 与 `WX_MCP_TOKEN` 的 PowerShell 运行：

```powershell
Set-Location (Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App')
.\node_modules\.bin\weixin-bridge-training-app.cmd training https://example.org/
```

在机器人会话发送「我周几上课？」，确认手机收到文字和链接，再点开链接。示例默认投递公共演示页，改用自有地址时，把该 HTTPS 来源加入对应宿主的 `origins`，重启服务。两条 `accepted` 是平台回执，手机显示和页面打开需分别核对。

可在另一个配置了同一端口和宿主能力值的终端运行 `.\node_modules\.bin\weixin-bridge-service.cmd status`，查看该宿主获准的账号及通道状态。`check` 预检服务配置和能力值环境变量，`status` 查询正在运行的桥接服务。

退出常驻服务后运行 `weixin-bridge-service revoke training` 撤销本机绑定。平台侧在微信机器人管理中解除授权。重新扫码会创建新的会话编号。凭据和数据库保存在本机账户受限目录。

## 语言设置

默认使用简体中文。通过本机管理员 MCP 调用 `weixin_admin_set_language`，传 `{"language":"en"}` 切换英文，传 `{"language":"zh-CN"}` 切回中文。用 `weixin_admin_get_settings` 查询当前保存的语言。按回执中的 `restart_required` 重启正在使用的组件，已有账号无需重新扫码。

该设置覆盖扫码页、微信桥默认提示、通用及兼容 MCP 的工具说明和新生成表单的默认界面。宿主回复、自定义欢迎词和表单业务字段原样保留。微信中可用「线路」「对话列表」「选 2」「切到 对话名」「停掉 2」「断开 对话名」，或 `/sessions`、`select 2`、`switch chat name`、`stop 2` 查看、切换和停掉聊天线路；也可用「叫我小林」或 `Call me Alex` 设置称呼。[管理员配置](docs/tools.md#本机管理员配置)

## 通用宿主接入

使用 `weixin-bridge-service connect <账号别名>` 可一步完成绑定与启动。先设置通道配置和数据目录。接入独立桌面对话适配器时再设置 `WX_CONVERSATION_CONFIG` 和 `WX_MCP_TOKEN`，配置里登记要连接的宿主及已有对话，新账号可以省略 `conversation`。执行命令后打开显示的扫码页，在微信确认。扫码页会显示通道上线和欢迎语回执，收发以及已配置的对话同时开始运行。

已有绑定时，同一命令会沿用授权直接启动。授权过期时，停止该数据目录的旧服务，用 `connect <账号别名> --repair` 拉起扫码流程。用原微信确认后继续使用原会话、已登记线路及称呼。欢迎语是否在手机上显示，以原微信会话为准。

**只注册一次，按聊天分线路，表单按需启用。** 在 Antigravity IDE、Cursor、Codex 或其他支持本地 stdio MCP 的宿主里只需注册一次 `weixin-bridge-mcp`（安装目录的 `core/server.mjs`）。每个聊天窗口调用 `weixin_read_events` 时传入各自的 `window_title`（可选 `window_id`）即可注册为独立可切换线路、各自维护游标与等待锁。使用显式 `WX_MCP_PORT` 和 `WX_MCP_TOKEN` 连接通用通道服务时，基础配置提供 7 个微信通信工具，同一服务支持配置多个宿主和账号。

需要即页表单、文件链接、「我的文件」和工作台工具时，按[手机表单文档](docs/mobile-pages.md#在-codex-当前对话生成并发出新表)启动表单发布服务，并在同一个 `weixin-bridge-mcp` 配置中补充 `WX_CONVERSATION_FORMS_ENV` 指向 `forms.env` 的绝对路径。重连宿主后，同一入口即自动列出全部 13 个工具；若未配置或配置无效，仍保留 7 个基础通信工具不受影响。

通用工具以微信账号、会话、消息和附件标识工作。新宿主可先通过 tools/list 读取接口结构，再查询通道状态，按本账号获准的消息类型启用发送或附件操作。宿主自己的聊天 ID、任务 ID、审批规则写在适配器里。独立培训应用的测试覆盖只安装微信桥时的发现、收信、回复与查询回执。

- [通用 MCP 配置示例](examples/mcp.config.json)
- [本机管理员 MCP](docs/tools.md#本机管理员配置)
- [通用服务配置示例](examples/core.config.json)
- [Codex 和其他宿主的对话接入](docs/product-design.md#通用对话接入实施方案)
- [从 Codex 生成新表并发回微信](docs/mobile-pages.md#在-codex-当前对话生成并发出新表)
- [工具、游标与投递合同](docs/tools.md)
- [独立培训应用](examples/training-app.mjs)

## 即页与手机访问

**手机打开工作台、表单、图片预览或文件下载链接需要转发服务。** 默认使用免费的临时转发，首次开通和打开链接可能较慢。有服务器和域名时，可自建转发。普通微信聊天无需配置公网转发，表单记录和图片保存在运行微信桥的电脑上。

**默认安装自动启用工作台与免费临时转发（模式 `0`）。** 扫码后，在微信发一条「你好」。微信桥首次可能要下载转发组件并建立连接，工作台链接准备好后会发回原微信会话。手机用户直接点链接即可。

| 方式 | 什么时候要设置 |
| --- | --- |
| **免费临时转发（模式 `0`）** | 默认安装自动配置。自行部署表单服务时，才需将 Cloudflare 分配的地址填入 `relayOrigins.free` 和宿主允许的 `origins`。使用链接期间保持微信桥和隧道在线。临时地址变化后，在原微信会话重新获取链接。 |
| **自建转发（模式 `1`）** | 团队需要固定入口时，由管理员配置自有 HTTPS 域名、Nginx 或 Caddy 和 SSH 隧道。默认自动工作台只需在数据目录放置 `workspace-relay-config.json`（设置 `relayMode: 1`、`origin` 和 `tunnel`）即可直接切到自有服务器，也可在独立表单配置里填入 `relayOrigins.official`。`ai.chedian.cc` 专供项目当前部署。 |

**微信桥设置**　使用默认配置时，在电脑上让 AI 调用 `weixin_relay_settings`，或运行 `weixin-bridge-service settings`。页面显示当前转发地址和待生效的设置。选择自建服务器，填写 HTTPS 域名、SSH 主机、用户名、端口、服务器转发端口，选择本机私钥和 known_hosts 文件。先测试连接，再保存。服务器需先配置反向代理。切回免费模式会保留自建参数。设置页仅供本机访问，30 分钟后重新打开。

[表单配置示例](examples/forms.config.json) · [手机页部署说明](docs/mobile-pages.md) · [自建转发步骤](docs/mobile-pages.md#使用自有服务器转发)

**表单链接有效期**默认一小时。要设成一天，可调用管理员 MCP 的 `weixin_admin_set_form_link_ttl`，传 `{"ttl_seconds":86400}`，或在表单发布配置中设置 `"formLinkTtlSeconds": 86400`。重启表单发布服务后生效。已发出的链接保留原到期时间，已提交的记录保存在本机。 [管理员工具](docs/tools.md#本机管理员配置)

自建转发升级时，请同时更新微信桥和服务器的路由规则，以便照片预览和 CSV 导出走同一套页面授权。服务器只转发流量，表单记录和图片保存在本机。 [Nginx 示例](examples/mobile-pages.nginx.conf) · [Caddy 示例](examples/mobile-pages.Caddyfile)

## CodeFlowMu 首发接入

独立启动 `weixin-bridge-codeflowmu`，在 CodeFlowMu 注册兼容 stdio 入口 `weixin-mcp/server.mjs`。适配器使用已发布的即页 npm 包。首发验收包含正式 CodeFlowMu 的微信任务续聊、任务创建与审批。详见[适配器及即页接入](docs/codeflowmu-host.md)和[分项验收记录](docs/acceptance.md)。

## 开源参照

cc-connect 提供多宿主接入参考，WeClaw 提供微信端会话接续参考，腾讯 iLink 定义媒体传输协议。[cc-connect](https://github.com/chenhg5/cc-connect) · [WeClaw](https://github.com/fastclaw-ai/weclaw) · [iLink 媒体协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#cdn-媒体流程)
