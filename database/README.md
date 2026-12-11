# Rakazo 样例数据库

本目录包含 HiFox 样例数据在 Rakazo 中的落库结果，用于在新环境快速还原演示数据。

## 文件

| 文件 | 内容 | 大小 |
| --- | --- | --- |
| `schema.sql` | 完整表结构（200 张表，含索引、约束、触发器），由 Prisma 迁移生成 | 472 KB |
| `sample-data.sql` | 样例业务数据，173 张表的 INSERT 语句，使用 `--column-inserts` 逐列写出 | 268 KB |

## 还原方式

```bash
createdb rakazo_demo
psql -h 127.0.0.1 -U xinghen -d rakazo_demo -f schema.sql
psql -h 127.0.0.1 -U xinghen -d rakazo_demo -f sample-data.sql
```

`sample-data.sql` 存在循环外键（`bots` 表自引用等），还原时如遇约束冲突，可临时禁用触发器：

```bash
psql -h 127.0.0.1 -U xinghen -d rakazo_demo \
  -c "SET session_replication_role = replica;" \
  -f sample-data.sql
```

## 样例数据范围

| 表 | 行数 | 说明 |
| --- | --- | --- |
| `spaces` | 2 | Personal 空间与 G10 空间 |
| `boards` | 2 | 每空间一个看板 |
| `bots` | 5 | 设计助手小雅、开发工程师阿健、测试专员小敏、文档助手小文、Chief |
| `chat_groups` | 1 | 产品交付小队，4 名成员 |
| `tickets` | 9 | 覆盖 todo/doing/review/blocked/done，含高低优先级、bot 与小队指派、专项与迭代归属 |
| `ticket_workflows` | 2 | 任务类型配置 |
| `ticket_plans` | 2 | 专项「专项任务1」与迭代「初版」 |
| `ticket_comments` | 5 | 工单评论 |
| `ticket_links` | 1 | 工单关联（blocks） |
| `ticket_events` | 19 | 工单时间线事件 |
| `custom_fields` | 2 | 自定义字段 |
| `task_statuses` | — | 组织级任务状态池 |
| `task_status_types` | — | 类型启用状态关系 |
| `task_link_types` | — | 关联类型，含内置阻塞/相关/重复 |
| `doc_libraries` / `doc_items` | 1 / 5 | 文档库与文档条目 |

## 未包含的表

以下表含凭据或会话信息，已排除：

`account`、`session`、`agent_secrets`、`api_keys`、`bot_secrets`、`collection_record_keys`、`secrets`、`space_keys`、`user_model_credentials`、`user_voice_credentials`、`vault_credentials`、`vault_credential_bots`、`vault_credential_limits`、`passkey`、`work_activity_start_tokens`、`work_activity_tokens`、`device_grants`、`computer_allowance_grants`、`agent_imports`、`bot_deletions`、`browser_profiles`、`call_push_devices`、`_prisma_migrations`，以及 `audit_*` 与 `billing_*` 前缀的表。

还原后需重新创建登录账号。演示环境使用：

- 账号：`rakazo-demo-6887@example.test`
- 密码：`Rakazo-5PPueVz-m10U`

## 说明

导出时间 2026 年 12 月 11 日，源库 `rakazo_demo_g4`。表结构与提交代码中的 Prisma 迁移一致。
