# 在 Windows 启动 DeepSeek 和豆包

## 首次启动

1. 在安装了 Windows 版 Codex 的 Windows x64 电脑上，把 ZIP 完整解压到一个固定目录，例如 `D:\Tools\Codex-MultiModel`。压缩包内带 [Node.js 24.24.0](https://nodejs.org/en/blog/release/v24.24.0) 和许可证。
2. 将 `.env.example` 复制为 `.env`，用记事本填写凭据。也可以先双击一次 `Start-Codex-MultiModel.cmd` 生成 `.env`。缺少凭据时终端会显示「请编辑 .env 文件」并列出缺少的字段。每个字段一行，用半角 `=`，保存后双击启动器。
3. 启动器会查询模型并打开独立 Codex 的新聊天入口。首次看到 Codex 的职业选择页时，可点底部**跳过**。随后在原生聊天输入框旁选模型。保持启动终端和目标窗口运行。

以后直接修改 `.env`。保存后退出独立 Codex 及它的启动器，再双击启动器。压缩包只带 `.env.example`，实际 Key 留在你填写的本机 `.env` 中。

独立窗口的首次设置、聊天和配置会保存在解压目录的 `.picker-profile`。再次从同一目录启动时，仍可从侧边栏打开已有聊天。网关优先复用已经保存的端口，首次默认 `127.0.0.1:50529`，如已占用会自动选择空闲端口。终端会显示实际端口。需要手动指定时，可以在启动终端设置 `CODEX_PICKER_PORT`。

| 凭据 | `.env` 字段 |
| --- | --- |
| DeepSeek 查询模型和聊天 | `DEEPSEEK_API_KEY` |
| 火山方舟查询可见版本和聊天 | `ARK_API_KEY` |
| 火山引擎查询账号开通状态 | `ARK_ACCESS_KEY_ID`、`ARK_SECRET_ACCESS_KEY` |

DeepSeek 使用 API Key 查询模型目录。豆包同时用推理 Key 查询可见版本，并用同一个火山账号的 AK/SK 查询已开通的基础模型。下拉框显示两者匹配且支持文本对话的版本，同一个型号只列一个版本。开通查询失败时，启动器会在终端说明原因。参考 [DeepSeek 模型目录](https://api-docs.deepseek.com/api/list-models/) 和 [方舟开通状态接口](https://docs.volcengine.com/docs/ark/list-model-activations-api?lang=zh)。

`DEEPSEEK_MODEL_ID` 和 `ARK_MODEL_ID` 用于在查询结果中优先选择对应型号。`.env.example` 已填入官方地址和优先型号。

## 使用 Codex 的本地工具

在独立窗口打开项目目录，选择 DeepSeek 或豆包，再说明要检查或修改的文件。加载器会转发原生 Codex 的本地命令和 `apply_patch` 调用。Codex 在本机执行，并把文件内容或命令输出作为模型下一轮的上下文。默认允许在打开的工作区内写入，额外权限由 Codex 的审批流程控制。

普通文字聊天和模型支持的图片附件也可以使用。云任务、插件、浏览器和电脑操作属于各自的 Codex 功能，需要分别接入和验证。
