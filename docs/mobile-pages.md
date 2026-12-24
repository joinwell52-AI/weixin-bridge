# 微信手机表单的固定 HTTPS 入口

用户从原微信会话点击 `https://pages.example.com/p/<页面ID>`，直接打开本次要填的表单。各表单共用一个固定域名，每次操作有独立页面。`pages.example.com` 是部署示例。

## 请求怎么走

1. CodeFlowMu 适配器调用即页生成页面。宿主登记页面、用户、工作区和任务的对应关系，返回该页的 HTTPS 地址。微信桥把链接发回原会话。
2. 固定域名反向代理到独立的手机页网关。网关接收一次性页面和已授权登记册的浏览器路由，并分别对查看与提交调用宿主鉴权。浏览器地址始终使用公开域名。
3. 即页渲染、校验并保存提交。适配器读取提交，将操作交给 CodeFlowMu。正式业务回执到达后，原微信会话收到结果。

用户点开表单即可办理，无需安装应用。表单读取和提交保存由本机的手机页网关与即页处理，公网服务器只负责转发。

## 连续录入并生成列表

产品、车辆等持续登记使用即页 `open_work_package`。一次登记册定义同时生成录入页、列表和单条详情。手机提交后直接打开更新过的列表，列表提供「新增录入」。同一授权范围用同一个 `package_ref` 重开，继续读取原来的记录。宿主可以把列表入口发回原微信会话供下次打开。

一次性审批继续使用 `/p/<页面ID>` 和 `/p/<页面ID>/submit`。登记册使用 `/w/<登记册ID>/form`、`/w/<登记册ID>/records` 和 `/w/<登记册ID>/records/<记录ID>`，只有 `form` 可以提交。即页接收并保存登记数据，CodeFlowMu 如需正式归档，仍由宿主读取获准记录并办理。

## 在 Codex 当前对话生成并发出新表

常驻服务为每个获准绑定保持一个即页实例。收到微信里的录入请求后，Codex 调用 `weixin_create_form`，传本条微信的 12 位 WXBR 标记、标题和字段。服务匹配原事件，调用即页生成登记册，再通过微信桥投递。手机保存后直接进入列表。同一事件重试且规格相同会复用原投递。工具返回投递状态，手机端显示须单独确认。

已有识别结果时，可同时传 `initial_record`，按字段的 `ref` 提供字符串值，例如日期用 `YYYY-MM-DD`。微信桥先通过即页校验并保存一条记录，再发送直接打开列表的链接。复跑相同请求会复用同一条记录和投递。

需要用户修改并确认识别结果时，改传 `initial_values`。即页用 `generate_interaction_page` 预填字段，用户编辑后主动提交，页面显示最终保存内容。微信桥按原事件分发独立链接并返回 `page_id`。公开网关也需转发 `/p/<页面ID>` 和 `/p/<页面ID>/submit`。

微信表单需要逐行收集文档时，在 `weixin_create_form` 的 `table` 字段下把附件列设为 `type: "image"`、`accept: "images_and_documents"`，并使用即页 0.8.3 或更新版本。用户可以上传图片、PDF、Markdown、TXT、CSV、DOCX、XLSX 和 PPTX。需要每行上传多个文件时设置 `multiple: true` 和 `max_files`。已创建的表单沿用原来的附件规则，要放开格式时需生成新表。

Codex 用 `weixin_get_form_result` 检查是否保存。传生成表单时的 `event`，或传同一微信绑定的后续消息 `event` 加创建时返回的 `page_id`。`open` 表示还未提交，`submitted` 返回实际提交的 `values` 和 `submitted_at`。结果回读只通过本机 MCP；手机入口到期后，原绑定仍可读回已保存的结果。

安装微信桥和即页后，复制[配置示例](../examples/forms.config.json)。每个 `channelEnv` 指向已绑定通道的本机环境文件，内含 `WX_MCP_PORT`、`WX_MCP_TOKEN` 和 `WX_MCP_DATA_DIR`。公网代理将 `/open/<访问码>`、`/p/<页面ID>/…` 和 `/w/<登记册ID>/…` 转发到 `publicPort`。`apiPort` 只供本机 MCP 客户端调用。

`relayMode` 是数字，决定新表单链接使用哪个入口。支持自动工作台的 Windows 安装在扫码并收到首条微信消息后自动启用模式 `0`。下面的配置适用于自行部署表单服务或接入自有转发服务器。

日常设置通过本机管理员 MCP 的 `weixin_admin_set_relay` 和 `weixin_admin_allow_origin` 操作。保存目录用 `weixin_admin_set_page_directory` 设置，工具会复制已有页面和结果。[管理员工具](tools.md#本机管理员配置)

| `relayMode` | HTTPS 来源 | 用法 |
| --- | --- | --- |
| `0` | `relayOrigins.free` | 免费临时转发。手动部署时运行 `cloudflared tunnel --url http://127.0.0.1:18790`，将 `18790` 换成实际 `publicPort`，然后填入分配的 HTTPS 地址。 |
| `1` | `relayOrigins.official` | 使用自己的服务器和 HTTPS 域名。`https://ai.chedian.cc` 是项目部署实例。 |

地址只填 HTTPS 来源，例如 `https://ai.chedian.cc`，结尾不加斜杠。将要用的地址加入对应微信桥宿主的 `origins`。从 0.1.6 起，通道服务可自动重新读取已获授权宿主的 HTTPS 来源清单，`0.1.5` 及更早版本需重启通道服务。切换 `relayMode` 后重启表单发布服务。模式 1 配好 SSH 参数后，由微信桥发布服务连接和重连。旧配置只有 `publicOrigin` 时继续使用已部署的转发。切换作用于新表单，同一原消息重试仍复用原投递。切换前先办完仍需使用的旧链接。

创建本机 `forms.env`，设置 `WX_FORM_CONFIG` 为配置绝对路径，`WX_FORM_CAPABILITY` 为至少 32 字符的随机凭据。然后启动表单发布服务，并在现有的 `weixin-bridge-mcp` 配置中补充 `WX_CONVERSATION_FORMS_ENV` 指向 `forms.env` 的绝对路径（**只注册一次，表单按需启用**）：

```powershell
$wxFormsEnv = 'E:\wx-install\forms.env'
$wxFormsEntry = 'E:\wx-install\node_modules\weixin-bridge-mcp\adapters\conversation\forms-entry.mjs'
node "--env-file=$wxFormsEnv" $wxFormsEntry serve
```

在 Codex 的 `config.toml` 中，于同一个 `weixin-bridge-mcp` 条目下添加 `WX_CONVERSATION_FORMS_ENV`（路径按实际部署替换）：

```toml
[mcp_servers.weixin-bridge-mcp]
command = 'C:\path\to\node.exe'
args = ['--env-file=C:\path\to\channel.env', 'E:\path\to\weixin-bridge-mcp\core\server.mjs']

[mcp_servers.weixin-bridge-mcp.env]
WX_CONVERSATION_FORMS_ENV = 'C:\path\to\forms.env'
```

配置后重新连接宿主或重开 Codex，即可在 `weixin-bridge-mcp` 下发现全部 12 个工具（原有 6 个微信通信工具 + 6 个表单与文件工具）。当前已运行的旧会话可能仍使用启动时载入的 MCP 定义。若 `WX_CONVERSATION_FORMS_ENV` 指向的文件缺失或配置无效，统一入口会在 `stderr` 输出诊断信息（不含凭据和文件内容）并继续提供 6 个基础通信工具；若表单发布服务暂时离线，工具列表保持不变，调用表单工具会返回 `form_service_unavailable`，待发布服务恢复后可直接重试。

> **兼容用法**：旧独立入口 `weixin-forms`（`codex mcp add weixin-forms -- node "--env-file=$wxFormsEnv" $wxFormsEntry`）继续保留支持，供尚未合并配置的旧宿主使用；新部署建议直接使用统一入口 `weixin-bridge-mcp`。

#### 从双入口迁移到单入口及回滚步骤

1. **备份配置**：先备份宿主的 MCP 配置文件（例如 Codex 的 `config.toml`）以及当前服务启动脚本。
2. **统一版本并重启发布服务**：将 `weixin-bridge-mcp` 升级到包含统一入口的同一版本，确认通道服务与 `forms-entry.mjs serve` 使用该版本启动，继续复用原 `channel.env`、`forms.env` 及数据目录。
3. **切换并验证**：在 `weixin-bridge-mcp` 的 `env` 中补充 `WX_CONVERSATION_FORMS_ENV` 指向现有 `forms.env`。先**禁用**（暂不删除）旧 `weixin-forms` 条目，避免宿主同时发现两组同名表单工具；若宿主有按 MCP 名称绑定的工具授权或工作流，将 `weixin-forms` 下的授权迁至 `weixin-bridge-mcp`。
4. **迁移验收**：重连宿主确认 `weixin-bridge-mcp` 列出 12 个工具，验证微信收发、新建/回读迁移前表单记录、文件分享、「我的文件」和工作台均可正常访问后，再移除旧 `weixin-forms` 条目。
5. **回滚方式**：若需回退，恢复备份的宿主 MCP 配置并切回原启动版本即可，原有微信配对、SQLite、表单记录和个人文件均保持兼容。

### 指定表单保存目录

在 `WX_FORM_CONFIG` 指向的 JSON 里设置 `pageDataDirectory`。例如 `"pageDataDirectory": "D:/微信桥/表单记录"`。填写绝对路径，表单和提交记录按 `<账号别名>/pages` 分开保存。`directory` 仍用于微信桥发布状态和待发文件。已有配置省略 `pageDataDirectory` 时继续从 `directory` 读取即页数据。

提交核对表后，在 `<账号别名>/results` 可直接找到用时间、表名和短编号命名的 JSON，例如 `D:/微信桥/表单记录/codex/results/2026-11-26-205600-驾驶证核对表-a1b2c3d4.json`。`weixin_get_form_result` 会返回这个文件的 `saved_file`。旧核对表回读时也会生成这份便于查找的副本。

已有表单需要一并换目录时，先停止表单发布服务，把每个账号的整个 `pages` 文件夹复制到新根目录对应的账号目录，再设置新路径并启动。旧目录可用于回退，核对旧表单能回读后再决定如何归档。

同一个公网入口可以投递多张表。表单链接默认有效一小时。在表单发布配置中设置 `formLinkTtlSeconds`，也可以通过管理员 MCP 调用 `weixin_admin_set_form_link_ttl`，传 `{"ttl_seconds":86400}` 可设为一天。重启表单发布服务后，新生成的表单使用新设置，已发出的链接沿用原到期时间。记录由即页保存。解除微信连接会使对应的旧访问授权失效。临时隧道需持续运行，已有固定域名网关可用相同方式转发。

### 发图片和文件

直接发微信附件时用 `weixin_send_message`，图片用 `type: image`，PDF、Markdown、Word 用 `type: file`。需要同一个 HTTPS 入口的文件链接时，把文件放在表单发布目录的 `<账号别名>/outgoing` 下，再调用 `weixin_share_file_link`，传原消息的 `event` 和文件名 `name`。例如 `{"event":"0123456789ab","name":"交车说明.docx"}`。

图片支持 PNG、JPG、GIF 和 WebP，图片与 PDF 可以预览，Markdown 和 Word（`.doc`、`.docx`）以附件下载。单文件上限 16 MiB。链接默认有效一小时，发回原微信会话。同一原消息、同一文件名的重试复用原投递。文件被替换或账号解除绑定后，旧链接停止提供原内容。文件会沿用 `relayMode` 选择的入口，服务器只转发字节。

### 我的文件

在微信里请已接入工具的宿主打开「我的文件」。宿主用原消息事件码调用 `weixin_open_my_files`，链接发回原聊天。链接从生成起默认有效 1 小时。点「打开我的文件」后，链接绑定到当前浏览器会话。以后可以在原聊天请求新链接。文件按微信用户保存在 `directory/files` 下，切换 Codex 对话时继续使用原来的个人文件。

手机可上传和下载个人文件。支持的图片、PDF 和文本显示「预览」和「下载」。ZIP、Word 等只显示「下载」。网页单文件默认上限 1 GiB，每人最多 200 个文件、5 GiB。通过管理员 MCP 的 `weixin_admin_set_file_limits` 配置单文件上限和总配额，单位为 MiB。上传以不超过 64 KiB 的块写入本机，完整收齐才显示在列表中。同名文件需改名后上传。下载支持单段 HTTP Range，支持续传的客户端可在授权有效期内继续下载。普通微信附件仍有独立的 16 MiB 上限。

微信用户也可以直接发文件或图片，然后发「保存到我的文件」。通用对话适配器识别这条命令，用同一微信会话最近一条附件消息请求微信桥归档，并在原会话回复实际保存的文件名。启动适配器前，将 `WX_CONVERSATION_FORMS_ENV` 指向发布服务现有的本机 `forms.env`。使用其他 MCP 宿主时，直接调用 `weixin_save_my_file`，传附件原消息的 12 位 `event`。原消息含多个附件时，工具要求指定 `attachment_id`。可传 `account_id` 校验原消息所属账号。

聊天附件沿用微信通道的单件上限和个人文件夹配额。重复保存同一附件时复用原记录。若另一个文件已占用原名，微信桥添加后缀再保存。工具返回实际文件名、字节数和附件 ID。

管理员可用 `weixin_admin_grant_file_folder` 选择本机目录并给指定用户查看和下载权限，再用 `weixin_admin_revoke_file_folder` 撤销。授权文件夹的第一层文件会出现在页面上，上传只写入个人文件夹。

继续使用原 HTTPS 入口。页面打开、上传和下载复用 `/open/…`、`/w/…/form` 和 `/w/…/records/…`。自有 Nginx 上的 `/w/…/form` 示例允许最多 1 GiB 请求体，使用 64 KiB 读取缓冲，并关闭代理请求缓冲、响应缓冲与缓存。转发消耗站点带宽与并发连接，完整文件由 Windows 本机保存。

## 静态工作台

通过已配置的 HTTPS 来源访问 `/workbench`。在原微信会话发「工作台」，点微信桥回复的专属入口，就能直接进工作台。入口仅限首次使用，有效期 10 分钟。打开后，本浏览器可使用固定工作台地址，默认保持登录 10 天，每次主动访问重新计时。主管理端可按账号设置 1 至 365 天，查看已登记的对话和同一个个人文件夹。退出此浏览器会撤销访问。其他 MCP 宿主可用原微信事件码调用 `weixin_open_workbench` 投递入口。

在 `bindings` 中为每个账号指定可选的 `conversationEnv`，指向该账号现有对话适配器的本机环境文件。工作台读取已登记的称呼、实际对话名称和当前选中项，并核对微信账号和原会话。公网代理只按示例开放工作台 HTML、个人会话状态和文件入口对应的路径。

## 使用自有服务器转发

Windows 主动建立 SSH 隧道。公网服务器用现有 HTTPS 站点，把允许的表单和文件请求转到 Windows 的 `127.0.0.1:18790`。公网服务器上，隧道监听端口 `18790` 也只绑定回环地址。MCP 和本机发布 API 分别保留在私有端口。服务器只需接入公网，Windows 可以在普通路由器后面。[OpenSSH 反向转发](https://man.openbsd.org/ssh.1)

已有 Nginx 站点和专用 SSH 转发账号时，在本机管理员 MCP 调用 `weixin_admin_set_official_relay_tunnel` 保存 `host`、`user`、`identity_file` 和 `known_hosts_file`。SSH 端口默认 22，服务器回环端口默认 18790，可用 `ssh_port` 和 `remote_port` 调整。选择转发模式 `1` 并重启微信桥发布服务后，由发布服务启动 OpenSSH。连接中断时会自动重连。配置只记录本机密钥路径和已核验的主机公钥文件路径。

每次向微信投递表单、单文件链接或「我的文件」前，发布服务会通过公开的 `/open/…` 路由发起一次随机探测。只有本机发布服务返回本轮证明才继续发送。502 或转发尚未连通时，MCP 返回 `relay_unavailable`。既有服务器路由可以复用，页面和文件仍由本机提供。

1. CodeFlowMu 部署复用 `ai.chedian.cc` 的现有 Nginx 站点和 HTTPS 证书。将[路由示例](../examples/mobile-pages.nginx.conf)和[代理示例](../examples/mobile-pages.nginx-proxy.conf)分别放到 Nginx 的 `snippets/wxbr-pages.conf`、`snippets/wxbr-pages-proxy.conf`，在现有 HTTPS `server` 段内加入 `include snippets/wxbr-pages.conf;`。先用 `nginx -t` 检查再重载。独立使用 WXBR 且已有 Caddy 时，可使用[示例 Caddyfile](../examples/mobile-pages.Caddyfile)，并用 `caddy validate --config <Caddyfile> --adapter caddyfile` 检查配置。
2. 在服务器创建仅用于转发的 `wxbr-relay` 账号，安装 Windows 专用公钥。将[sshd 配置示例](../examples/mobile-pages.sshd.conf)的 `Match` 段追加到服务器配置末尾，限制远端监听地址和端口。用 `sshd -t` 检查后重载 SSH 服务。首次连接前，在 Windows 核对服务器主机密钥。[sshd 配置](https://man.openbsd.org/sshd_config)
3. Windows 启动表单发布服务后，用 PowerShell 建立隧道。`ssh.example.com` 是服务器 SSH 地址，页面域名可以是不同的 DNS 名称。[OpenSSH 客户端参数](https://man.openbsd.org/ssh_config.5)

```powershell
ssh -NT -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes `
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 `
  -R 127.0.0.1:18790:127.0.0.1:18790 wxbr-relay@ssh.example.com
```

4. 表单发布配置设 `relayMode` 为 `1`，将实际 HTTPS 来源填入 `relayOrigins.official`，并加入需要发链接的微信宿主 `origins`，然后重启对应进程。首次切换前办结仍需使用的旧链接。测试时用手机移动网络打开一张表单和一份文件，再提交表单核对回执。访问 `/v1/forms`、`/v1/forms/result` 和 `/v1/files/share` 应返回 404。

服务器仅流式转发。即页的表单和提交记录、微信桥发布的文件都留在 Windows。Windows 休眠、关机或 SSH 断开时，手机暂时无法访问这些页面和文件。固定服务器方案需用实际域名、证书和手机联调验收。

已有自建转发的部署在升级微信桥时，也要用新版 Nginx 或 Caddy 示例更新路由。升级后用原授权链接验证图片预览、CSV 导出，以及登记册的「编辑修订」打开和保存。取消浏览器授权后，相同资源应返回 403。无需重新创建已保存的表单或重新上传图片。

在微信桥专用的 Nginx 代理规则内关闭缓存、文件保存和磁盘缓冲。用 HTTP/1.1 向本机转发，避免分块上传触发请求缓冲。[Nginx 代理指令](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_request_buffering)

```nginx
proxy_http_version 1.1;
proxy_request_buffering off;
proxy_buffering off;
proxy_ignore_headers X-Accel-Buffering;
proxy_max_temp_file_size 0;
proxy_cache off;
proxy_store off;
```

### 第一版范围与上线顺序

第一版沿用 `https://ai.chedian.cc` 作为固定 HTTPS 入口。微信桥继续生成 `/open/…`、`/p/…` 和 `/w/…` 的链接，由同站 Nginx 只代理获准的路径和方法。复用站点既有的 DNS 和证书，Windows 通过 SSH 连接服务器。普通微信聊天继续通过微信 iLink 连接本机宿主。

| 使用场景 | 路径 | 电脑离线时 |
| --- | --- | --- |
| 微信续聊 Codex | 微信 iLink → 本机微信桥 → Codex | 手机实时回复暂停。已写入本机队列的消息可在恢复后继续处理。 |
| 手机查看和提交即页 | 固定 HTTPS → 公网服务器 → SSH 隧道 → 本机页面网关 | 页面暂不可用，已保存结果留在即页。 |
| 图片和文档 | 固定 HTTPS → 公网服务器 → SSH 隧道 → Windows 本机文件 | 暂不可查看或下载。 |

文件和含业务数据的页面由本机网关授权。表单访问授权到期后，按原微信账号重新发入口。

1. **先验收一台服务器、一个域名。** 配置 HTTPS 与 SSH 转发。用合成表单和公开样本 PDF 核对手机访问、表单保存和查看回执。检查本机 MCP、管理 API 和表单能力接口从公网返回 404。
2. **验证故障恢复再切换。** 短时断开隧道，确认页面暂不可用，恢复后同一测试链接仍能访问。为 Windows 隧道配置断线重连。安排现有临时链接办结后切换新入口，再生成一份新链接投递到原微信。

本机已验证两档。`ai.chedian.cc` 上的 Nginx 和 SSH 转发已验证公网表单打开，微信手机提交结果单独记录。[验收记录](acceptance.md)

### 免费公网与项目官方转发

| 方案 | 怎么接 | 适合什么场景 |
| --- | --- | --- |
| 方案 1 · 免费临时公网 | 用已试用的 Cloudflare Quick Tunnel，把本机页面网关接到临时 HTTPS 地址。 | 本机开发和手机联调。隧道停止后链接失效，重开会分配新地址。 |
| 方案 2 · WXBR 自有服务器转发 | 复用 `ai.chedian.cc` 所在服务器的现有 Nginx，通过固定 HTTPS 入口和 SSH 隧道转发到 Windows。 | 需要长期使用的表单和文件。业务权限由页面网关校验，服务器承担转发流量。 |

`ai.chedian.cc` 的部署由 WXBR 项目方运营，当前只转发到项目的发布服务。其他部署需要配置自己的 HTTPS 入口和 SSH 隧道。腾讯微信的 iLink 通道用于消息和附件传输，手机打开即页表单时使用所配置的 HTTPS 入口。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)

### 资料留在 Windows 时的评估

本机对同一份约 229 KiB 的 PDF 分别测试 5 次。完整下载中位数为 Windows 回环 3 毫秒、现有临时 HTTPS 入口 869 毫秒。测试从 Windows 电脑发起，只能说明现有公网链路在这次测试中的耗时。切换服务器前应用同一部手机、同一网络，分别对比 PDF 完整下载和表单提交耗时。

转发模式的公网服务器负责接收和发出流量，同时占用少量 CPU、内存和连接资源。按约 229 KiB 的说明书估算，下载 1,000 次，服务器向手机发出的正文流量约 224 MiB，另需计协议开销；Windows 向服务器传送同等正文流量。原先的 Quick Tunnel 是试用链路，进程停止后地址失效，重新创建时域名会改变，并发在途请求上限为 200。单次表单授权的有效期由微信桥自己管理。[Quick Tunnel 官方限制](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 提交后的反馈

- 即页保存后显示「提交已保存」和本次提交内容。用户可关闭页面，回到原微信会话继续聊天。
- CodeFlowMu 返回正式回执后，微信发出任务号或审批结果。提交已保存、业务回执暂时取不到时，微信桥先发一次「表单已收到，办理结果确认后会发到这里」，后续用原业务键重试。
- 在链接有效期内重新打开原页，可查看已保存的内容。链接过期时显示明确提示，已提交的数据保留。宿主提供再次查询或补发链接的入口时，应先检查原用户和任务权限，再读取本次记录。

## Windows 部署

1. 在即页宿主进程中使用现有 `createPageService`。由可信的宿主会话或网关验证用户。登录流程如需跳转，应在宿主层完成后返回原表单路径。使用已有 CodeFlowMu 会话时，该会话须能在表单域名上验证。页面 ID 只是查询键。

```js
import { createMobilePageServer } from './node_modules/weixin-bridge-mcp/adapters/codeflowmu/mobile-pages.mjs';

const browser = createMobilePageServer({
  origin: 'https://pages.example.com',
  pageService,
  authenticate: (request, resource) => authorizeMobileSession(request, resource)
});
browser.listen(18786, '127.0.0.1');
```

`pageService` 是生成该页的即页实例。`authorizeMobileSession` 由宿主实现，验证会话身份和当前权限，返回匹配即页授权目录的 `{ principal, workspace, task }` 或 `null`。`resource` 含 `access`（`read` 或 `submit`），一次性页面还含 `pageId`，登记册还含 `packageId`、`view` 和可选 `recordId`。发布前应持久登记资源与授权范围的关联，并在每次打开或提交时校验对应关系。多即页实例由宿主按已登记的资源 ID 定位实例。

2. 参照[自有服务器转发](#使用自有服务器转发)。直接运行上面的 CodeFlowMu 手机页网关时，它默认监听 Windows `127.0.0.1:18786`，对应 SSH 转发参数用 `-R 127.0.0.1:18790:127.0.0.1:18786`。服务器上的 Caddy 仍连接服务器回环端口 `18790`。

3. 把同一 HTTPS 来源填入[适配器 publicOrigin](../examples/bridge.config.json)和[微信桥宿主 origins](../examples/core.codeflowmu.config.json)。宿主 `publish-page` 返回 `https://pages.example.com/p/<页面ID>`。转发配置只包含手机页端口和页面路径，微信桥、MCP、即页私有能力 API 和 CodeFlowMu 业务 API 均使用各自的私有入口。表单读取、提交和错误响应使用 `no-store`，CDN 对这些路径保持不缓存。

## 验收

- Windows 本机使用真实即页 MCP 生成并通过手机页网关渲染表单。校验错误域名、未登录、仅可读身份、预览参数和私有 API 路由，验证提交、重复提交及业务回执恢复。
- 使用 `caddy validate` 校验服务器配置。确认表单提交路径命中手机页网关，私有 API 返回 404。
- 固定域名上线后，在微信内用移动网络打开并提交业务测试表单。确认链接始终显示固定域名，转发链接给无权限账号时不能操作，CodeFlowMu 只写入一次并将正式回执发回原会话。

## 自建转发的接管和恢复

工作站切换宿主时复用配置目录。Windows 优先使用系统 OpenSSH，SSH 进程使用独立的工作目录和环境，不继承编辑器的调试选项或 SSH 代理。自建转发仍验证服务器主机密钥，只绑定远端回环地址。

启动后，微信桥先验证公网能够回到本机，再将工作台标记为可用。运行中每 30 秒验证一次。连续三次验证失败，或 SSH 连续三次在短时间内退出，微信桥自动重建工作台发布服务和转发。失败后逐步延长重试间隔，最长 30 秒。微信账号和对话服务继续运行，不自动切换域名或要求重新扫码。

在数据目录的 service.log 搜索 ssh_relay_disconnected、workspace_rebuild、workspace_relay_retry 或 workspace_relay_ready。日志只记录故障分类、退出码、重试计数等诊断字段。ssh_not_found 表示缺少客户端，host_key_verification_failed 表示主机验证失败，authentication_failed 表示身份验证失败，remote_forward_failed 表示远端未能建立转发（可能为端口占用或服务端配置限制）。永久性配置错误仍需管理员修正。
