# 支持豆包和 DeepSeek 的 Codex 加载器

在安装了官方 Codex 的 Windows x64 电脑上，打开独立的原生 Codex 窗口，并在模型下拉框里选择 **豆包（火山方舟）** 或 **DeepSeek**。打开项目后，模型可以调用 Codex 的本地工具读写项目文件并运行命令。便携包内含 Node.js，可以单独运行。

[下载 Windows ZIP](https://github.com/joinwell52-AI/weixin-bridge/releases/download/codex-launcher-v0.1.0/Codex-MultiModel-Windows-x64.zip) · [独立发布页](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/codex-launcher-v0.1.0)

## 使用

1. 完整解压到固定目录，例如 `D:\Tools\Codex-MultiModel`。
2. 将 `.env.example` 复制为 `.env` 并用记事本编辑。也可以先双击 `Start-Codex-MultiModel.cmd` 生成配置文件。每个字段一行，用半角 `=`。

   ```dotenv
   DEEPSEEK_API_KEY=你的DeepSeek_API_Key
   ARK_API_KEY=你的方舟推理_API_Key
   ARK_ACCESS_KEY_ID=你的火山引擎AK
   ARK_SECRET_ACCESS_KEY=你的火山引擎SK
   ```

3. 保存后双击 `Start-Codex-MultiModel.cmd`。启动器检查配置与本机端口，读取两家的官方模型目录，再打开独立 Codex。豆包下拉框显示已开通、推理 Key 可见且支持文本对话的模型。

Key 留在本机 `.env`，聊天与独立配置保存在 `.picker-profile`。更换 Key 或开通新型号后，退出独立窗口及其启动器，再从原目录启动。

## 本地工具

打开项目目录后，可以要求模型读取指定文件、用 `apply_patch` 修改内容或运行测试。工具由 Codex 在 Windows 上执行，文件内容和命令结果会发给当前选中的模型。默认写入范围是打开的工作区，额外权限由 Codex 审批。

Windows 实测使用 **DeepSeek V4.1 Flash** 和 **豆包 Seed 2.1 Lite** 执行列目录、读文件、应用补丁和命令验证。云任务、插件、浏览器和电脑操作各自有独立的接入要求。

[解压后的快速说明](00-先看这里.txt) · [详细配置](多模型Codex使用说明.md)

## 从源码打包

获取官方 `node-v24.24.0-win-x64.zip`。在本目录运行打包脚本，脚本会核对上游 ZIP 的 SHA-256，并生成 `dist/Codex-MultiModel-Windows-x64.zip`。[Node.js 官方发布页](https://nodejs.org/en/blog/release/v24.24.0)

```text
python package-windows.py C:\Downloads\node-v24.24.0-win-x64.zip
```
