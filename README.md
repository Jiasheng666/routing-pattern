# 路由模式演示

交互式中文网页，演示 Antonio Gullì《Agentic Design Patterns》（Springer, 2025）第 2 章的 **Routing** 模式。

两种架构与书中 DeepSeek 改编示例保持一致：

- **LangChain**：系统提示词把请求分类为 `booker` / `info` / `unclear`，再由 `RunnableBranch` 交给对应 handler。
- **Google ADK**：`Coordinator` 调用 `transfer_to_agent`，把请求转给 `Booker` 或 `Info`，子 Agent 再调用 `booking_handler` / `info_handler`。

未配置 `DEEPSEEK_API_KEY` 时自动进入演示模式。配置该环境变量后，服务端会调用 `https://api.deepseek.com` 的 `deepseek-chat`（`temperature=0`）。页面也可临时填入自定义 DeepSeek API Key；该密钥只保存在浏览器会话中，并由请求头传给后端，不会写入服务器磁盘。

参考脚本见 `reference/`。
