# 商品目录与购买意向

默认工作台从 WX_MCP_DATA_DIR/workspace/<账号>/products/<当前绑定 epoch>/catalog.json 读取目录。独立表单服务以 config.directory 为起点，省略 workspace。管理员从本机 channel.sqlite 的 accounts 表只读查询 active=1 的 id 和 epoch。新绑定需要单独配置。首次添加目录后重启表单服务，之后原子替换目录文件即可更新报价。目录错误不影响普通表单。

参照[即页 0.9.0 示例](https://github.com/joinwell52-AI/instant-page-mcp/tree/v0.9.0/examples/product)复制 catalog.json 和 media 子目录。scope.principal 改为账号 ID，workspace 为 weixin-codex，task 为 mobile-forms。媒体须匹配摘要，价格为人民币分。变更规格、价格或可售状态时更新 revision。只使用有权展示的资料，持有链接的人可在有效期内访问，请勿转发私人链接。

1. 个人微信发来需求后，用 weixin_create_form 传入 event 和 list_products:true，仅列目录。
2. 用同一 event 和选定的 product_ref 调用同一工具。每条来信只能发一个页面。用户选择规格、数量，预览并确认。变价后用新来信生成新页。
3. 用 weixin_get_form_result 传入同账号 event 和 page_id。submitted 的 values 含规格，product_selection 含商品版本、SKU、数量、单价和合计。仅记录意向，不扣款。

仓库启用 Dependabot 后每天检查即页。升级 PR 由 Instant Page compatibility 测试实际安装包。合并前核查历史链接、图片、登记修改、账号隔离及真机回读。通过后发布微信桥，用户升级微信桥即可。保留旧包和数据备份供回退，Windows 专用安装版开启自动更新后可独立更新 0.10.x 正式补丁，跨系列升级随微信桥发布。

## English

Place the [example catalog and media](https://github.com/joinwell52-AI/instant-page-mcp/tree/v0.9.0/examples/product) under WX_MCP_DATA_DIR/workspace/<account>/products/<active epoch>/ using the active accounts row in channel.sqlite. Use the account ID as scope.principal, weixin-codex as workspace and mobile-forms as task. Restart the publisher after initial setup. Replace the catalog atomically and bump revision for changes. Prices are in CNY minor units. Keep private links confidential.

Call weixin_create_form with event and list_products:true. Use the same event with product_ref to send one page. After confirmation, pass event and page_id to weixin_get_form_result for values and product_selection. This records interest only. Dependabot checks daily once enabled. Test the locked package and verify on WeChat before releasing the bridge. Managed Windows installations with auto-update enabled can take stable 0.10.x patches independently. New minor versions ship with a compatible bridge release.
