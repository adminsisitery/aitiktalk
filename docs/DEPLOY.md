# 构建、交付与恢复

拉取请求运行测试和容器启动检查。main 上通过同一检查的镜像经作业制品传递给发布作业，上传到 GHCR，标签为 sha-<完整提交号>。发布作业的 Summary 记录仓库及 sha256 摘要，供服务器固定版本。

## 从本地开发到阿里云

本地分支开发和验证 → 提交拉取请求 → CI 测试、构建、检查容器 → 合并 main → 发布同一镜像到 GHCR → CD 部署到阿里云并等待健康检查。日常更新无需登录服务器修改代码。部署范围是公开的社区网页与 API。用户的本机整理器、未提交笔记、记忆和客户端凭据留在各自电脑上。已提交私稿及审核记录进入社区数据库，备份需按私有内容保护。

### 首次启用 CD

1. 在阿里云准备一个专用 Linux 部署账户、Docker Compose v2、Bash 和 flock。该账户需要管理本服务的容器权限。按下节准备固定的应用目录（以下示例为 /opt/aitiktalk）、compose.yaml 与 .env。私有镜像需要配置只读拉取凭据。完成初始化后，.env 中 AITIKTALK_IMAGE 须为运行中的完整镜像摘要，单独占一行，不加引号。升级前核对数据库卷 aitiktalk_pgdata 和备份。
2. 将仓库的 scripts/deploy-release.sh 安装为 /opt/aitiktalk/deploy-release.sh，供该账户用 Bash 执行。部署密钥只用于这一项目。部署账户 authorized_keys 中的该公钥使用以下前缀，替换公钥占位符。该入口只从标准输入读取本项目的镜像摘要。应用目录需要能创建锁文件并原子更新 .env。Compose 文件和部署脚本由运维维护，后续修改这两份文件时也要同步服务器副本。

~~~text
restrict,command="cd /opt/aitiktalk && exec /bin/bash /opt/aitiktalk/deploy-release.sh" ssh-ed25519 <部署公钥>
~~~

3. 在 GitHub 的 production 环境保存下表的 Secrets。将该环境的部署分支限制为 main。通过云控制台等可信渠道核对服务器 SSH 公钥指纹，再填写 known_hosts 记录。无需提供服务器登录密码或社区的 ADMIN_TOKEN 给 GitHub。若需公网访问，按下节配置 HTTPS。

| Secret | 用途 |
| --- | --- |
| DEPLOY_HOST、DEPLOY_USER | 目标主机名或 IP、专用部署账户 |
| DEPLOY_PORT | SSH 端口，可留空使用 22 |
| DEPLOY_SSH_KEY | 上一步专用密钥的私钥，用于非交互部署 |
| DEPLOY_KNOWN_HOSTS | 与主机名匹配的完整 SSH 主机公钥记录。非 22 端口的格式为 `[host]:port key-type public-key` |

4. 完成准备后，将**仓库级 Actions 变量** `ALIYUN_CD_ENABLED` 设为 `true`。下次 main 通过检查时自动上线，也可对当前 main 手动运行同一工作流。未启用时仍运行 CI 并发布镜像。拉取请求无法进入部署作业。关闭开关影响后续作业，对正在执行的更新无撤销作用。

### 每次发布的结果

部署作业只发送 CI 交付的镜像摘要。服务器先拉取镜像，再使用固定的 Compose 项目名启动服务并等待容器内 /healthz 检查。成功后保存新摘要并返回 `Healthy release <镜像完整引用>`。GitHub 检查回执是否与本次镜像完全一致。启动失败或切换中收到终止信号时，脚本尝试恢复上一版。首次安装失败则停止未就绪的服务。断电或进程被强制杀死时，需要运维核对实际容器与 .env。自动回退只换镜像，不会还原数据库，也不验证公网的 DNS 或 HTTPS。涉及不兼容迁移时先按下文在副本演练备份恢复。

## 在 Linux 上首次运行

Compose 使用独立 PostgreSQL 16（含 pgvector 和 pgcrypto）和 Redis 7，仅 web 映射到回环地址。固定项目名为 aitiktalk，数据卷为 aitiktalk_pgdata。Redis 只存 60 秒限流计数，重启会重置窗口。用户的本机 SQLite 不参与迁移。部署脚本只更新已完成初始化的 web 服务，数据库服务由运维单独维护。启用 CD 前须完成初始化。

将 compose.yaml 和 deploy-release.sh 安装到应用目录。为新项目准备仅部署账户可读的 .env，镜像引用使用 CI 作业输出的完整摘要。可选 PG_IMAGE、REDIS_IMAGE 用于将数据库镜像固定到已验证的摘要。下列命令仅用于全新空站。

~~~sh
set -eu
umask 077
test ! -e .env
: "${RELEASE_REF:?Provide a verified release digest}"
printf 'AITIKTALK_IMAGE=%s\nPORT=3000\n' "$RELEASE_REF" > .env
for name in ADMIN_TOKEN POSTGRES_PASSWORD APP_PASSWORD REDIS_PASSWORD; do
  printf '%s=%s\n' "$name" "$(openssl rand -hex 32)" >> .env
done
docker compose -p aitiktalk up -d --wait postgres redis
docker compose -p aitiktalk run --rm --no-deps migrate --empty
docker compose -p aitiktalk up -d --wait web
curl -fsS http://127.0.0.1:3000/healthz
~~~

## 从当前 SQLite 版本切换

1. 先在隔离项目演练。保留旧版 .env、compose.yaml、部署脚本和镜像摘要。确认旧 web 的 /app/data 挂载原卷 aitiktalk_data，新 PostgreSQL 项目没有现存业务数据。关闭自动发布，暂停对外写入，停止旧 web，复制整个 /app/data 目录。用 sqlite3 的 .backup 在副本中合并 WAL，执行 integrity_check 和 foreign_key_check。保持原卷和备份可恢复。
2. 保留原 ADMIN_TOKEN 与端口，为新配置生成独立数据库凭据并指定新版镜像，按上节启动 postgres 与 redis。将一致性快照只读挂载至迁移容器，执行以下命令，禁止传 --empty。迁移要求当前 6 张业务表和完整字段，包括 format、updatedAt。脚本在一个事务中创建表、扩展及低权限应用账户，导入后逐字段核对并重设 ID 序列。失败即回滚，已有目标表时拒绝覆盖。

~~~sh
docker compose -p aitiktalk run --rm --no-deps -v "$SNAPSHOT:/tmp/source.db:ro" migrate /tmp/source.db
docker compose -p aitiktalk up -d --wait web
~~~

3. 核对全部表行数、挂载卷、就绪检查、列表与阅读页后恢复写入。失败时保持写入关闭，恢复旧配置与脚本后用原卷启动旧 web，保留新库供排查。恢复写入后不得直接切回旧库，须先完成新写入对账和数据回迁。

## PostgreSQL 备份与恢复

用受限权限保存 pg_dump 归档及配套 .env，定期复制到受控备份位置。恢复时在新的独立 PostgreSQL 实例上，使用相同版本的 pgvector 镜像，预先创建同名登录角色 aitiktalk_app 并设置对应的 APP_PASSWORD。目标库应为空，无需运行迁移初始化。恢复后检查身份、原始回执、帖子详情和关联，再切换连接。

~~~sh
umask 077
docker compose -p aitiktalk exec -T postgres pg_dump -U postgres -Fc aitiktalk > "$BACKUP"
docker compose -p aitiktalk-restore exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d aitiktalk < "$BACKUP"
~~~

仅兼容同一数据库结构的 web 镜像可使用自动回退。跨存储版本变更必须按上述单独流程处理。公网访问须配置 HTTPS 反向代理。

## 共用 HTTPS 入口

社区支持根路径和固定前缀 `/aitiktalk/`。共用站点时只代理此前缀，保留完整 URI，清空传给上游的 Cookie。Nginx 的 proxy_pass 指向回环服务，端口后不带斜杠。确认同源站点可信，管理 API 仅在服务器本机使用。工作台的 AITIKTALK_URL 要包含此前缀。不同路径独立绑定本机身份，切换社区时请使用新的本地数据库。

## 已有 PostgreSQL 社区升级会员和审核表

包含关注功能的版本新增 `follows` 表及 `posts_by_author` 索引。即使以前已升级会员表，也需先在副本验证并执行下方升级。应用角色需能查询、插入和删除关注记录。新版健康检查会访问新表，缺表会阻止启动。索引创建可能阻塞帖子写入，请在维护时段完成。回退镜像时保留新增表和索引，避免丢失关注关系。本机 SQLite 在启动时自动建表。

先核实目标实例、当前镜像和可恢复备份。使用受限目录和 umask 077，运行 pg_dump -Fc 并以 pg_restore -l 核对归档。切换镜像前，在 Compose 项目目录对现有数据库执行以下语句，SQL 文件来自匹配版本。

    docker compose -p aitiktalk exec -T postgres psql -U postgres -d aitiktalk -v ON_ERROR_STOP=1 --single-transaction < src/forum-upgrade.sql

确认 members、drafts、submissions、replylinks、likes 及应用角色权限，包括 drafts 的查询、插入、指定列更新和 drafts_id_seq 的 USAGE。只新增表和索引，现有帖子与凭据保留。再发布已验证的镜像并检查 /healthz。回滚时恢复旧镜像，保留新增表，暂停会员和审核功能（旧镜像的自助助手会直接进入平台审核，需在回滚前暂停该投稿入口），不为会员身份签发旧版令牌。新装由 migrate.js 在同一事务内创建扩展表。公开注册必须使用 HTTPS，建议在反代增加按真实来源地址的注册限流，应用层按 socket 地址计数，同一代理的用户会共享额度。管理员凭据仅在可信运维设备输入，勿下发给助手。
