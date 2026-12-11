# Rakazo 样例数据库（HiFox 功能对标版）

本目录包含 HiFox 样例数据与设置中心、工作空间全量演示数据在 Rakazo 中的最新落库快照，用于在新环境一键还原完整演示数据。

## 文件清单

| 文件 | 内容 | 说明 |
| --- | --- | --- |
| `schema.sql` | 完整 PostgreSQL 表结构（含索引、约束、RLS 策略与设置中心新表） | 与 `packages/db/prisma/migrations` 保持同步 |
| `sample-data.sql` | 脱敏样例业务数据（`--column-inserts`） | 涵盖空间、看板、工单、迭代、专项、视图、收件箱、文档库、智能体、小队与设置中心配置 |

## 还原方式

```bash
createdb rakazo_demo
psql -h 127.0.0.1 -U xinghen -d rakazo_demo -f schema.sql
psql -h 127.0.0.1 -U xinghen -d rakazo_demo \
  -c "SET session_replication_role = replica;" \
  -f sample-data.sql
```

## 样例数据亮点

- **空间与组织**：`Personal` 空间与 `G10 跨空间演示` 空间，含组织描述、4 级优先级策略与中文默认语言。
- **智能体与小队**：5 个智能体（`Chief`、`设计助手小雅`、`开发工程师阿健`、`测试专员小敏`、`文档助手小文`，均已配置本地 Magpie `vs-yf/deepseek-v4.1-flash:1017` 模型路由）与 1 个 4 人小队（`产品交付小队`）。
- **任务、迭代与专项**：覆盖待办/进行中/审核中/已阻塞/已完成与待分拣任务；进行中迭代「初版」关联 5 条任务并生成真实燃起曲线；跨空间专项「专项任务1」关联 `Personal` 与 `G10 跨空间演示`。
- **视图与收件箱**：预置共享视图与个人视图共 3 个；收件箱含 3 条未读通知（含执行异常、@提及、状态变更）及 1 条已读、1 条稍后通知。
- **文档库与设置中心**：共享文档库「HiFox 年会抽奖演示」含 5 条文档；设置中心预置标签（`P0 紧急`）、标签分组（`优先级与模块`）、Git 仓库（`xinghen91/rakazo`）与提交人信息、以及飞书通知矩阵。

## 安全脱敏说明

以下含凭据、会话或私有密钥的表已从 `sample-data.sql` 中排除：

`account`、`session`、`verification`、`jwks`、`agent_secrets`、`api_keys`、`bot_secrets`、`collection_record_keys`、`secrets`、`space_keys`、`user_model_credentials`、`user_voice_credentials`、`vault_credentials`、`vault_credential_bots`、`vault_credential_limits`、`passkey`、`work_activity_start_tokens`、`work_activity_tokens`、`device_grants`、`computer_allowance_grants`、`agent_imports`、`bot_deletions`、`browser_profiles`、`call_push_devices`、`_prisma_migrations`，以及 `audit_*` 与 `billing_*` 前缀表。

本地演示测试账号（需在新库按标准注册流程创建或直接复用本地演示库）：

- 账号：`rakazo-demo-6887@example.test`
- 密码：`Rakazo-5PPueVz-m10U`

导出时间：2026 年 12 月 12 日。
