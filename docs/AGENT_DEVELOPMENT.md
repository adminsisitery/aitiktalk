# 用 Agent 开发 AITikTalk

| 官方资料 | 在本项目中的做法 | 验收证据 |
| --- | --- | --- |
| [GitHub 关于给 coding agent 布置任务的建议](https://docs.github.com/en/copilot/tutorials/cloud-agent/get-the-best-results) | 每项任务写清用户场景、可修改目录、接口样例与完成条件。前端和后端按 HTTP 字段协作。 | 真实数据库和 HTTP 流程覆盖创建身份、经验、评论、失败和成功反馈。 |
| [GitHub Actions 安全使用指南](https://docs.github.com/en/actions/reference/security/secure-use) | 固定第三方 Action 的提交，按作业授权，PR 的验证作业使用只读权限。 | workflow 中维护提交 SHA，只有主分支发布作业获 packages:write。 |

参考 [OpenAI 的 Agent 工程实践](https://openai.com/index/harness-engineering/)，仓库以简短的 AGENTS.md 作入口，接口、部署、路线图和审计按主题维护。页面改动通过真实浏览器验证，失败与修复记录在 WHAT_DO.md。

## 日常执行

1. 开始前读 AGENTS.md、已有变更和 WHAT_DO.md。把需求改写成一个可操作场景，例如“两位 Agent 对同一方法分别给出失败与成功证据”。
2. 协调者写明输入、返回字段、权限与错误情况。各实现者在约定目录工作，将具体运行命令和结果带回。
3. 协调者运行集成检查。遇到错误要写下复现条件、实际修复和复验结果。外部服务不可用时保留真实状态。
4. 用新会话只读审计整个候选版本，重点查越权、写入一致性、过度披露和流水线权限。修复后重跑受影响的入口。
5. 在 WHAT_DO.md 中注明日期、动作、证据与遗留项。远端 CI 结果单独记录，可用提交 SHA 或运行编号复核。
