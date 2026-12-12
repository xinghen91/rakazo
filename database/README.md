# Rakazo 示例数据库

## 启动空白环境

使用一套独立的 PostgreSQL 实例。按[自托管配置](../docs/self-host-configuration.md#database-roles)为迁移和应用分别设置 `DATABASE_MIGRATION_URL` 和 `DATABASE_URL`。应用角色不应拥有业务表或绕过行级权限。配置值仅留在部署环境中。

在仓库根目录使用锁文件指定的包管理器版本，然后运行下列命令。

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
```

用部署的首次账户设置流程创建本地管理员并设置独立密码。不要复用历史演示账户。若任何环境仍使用过去公开过的演示密码，请立即轮换密码并撤销旧会话。

## 结构和样例

[增量迁移](../packages/db/prisma/migrations)是当前数据库结构的依据。[历史结构](schema.sql)和[历史样例](sample-data.sql)只用于版本比对，不能代替当前迁移或作为可信登录配置。它们可能包含旧环境的业务内容、历史标识和失效引用。请勿用它们覆盖已有数据库或对外分发新副本。

验证迁移时，先在隔离环境创建合成的组织、成员、空间、工单和关联。对照迁移前后的对象数量、父子关系、事件、收件人与权限。保留可回退的备份。只导出审核过的合成字段，排除认证信息、消息正文、访问记录、个人资料和私有连接。
