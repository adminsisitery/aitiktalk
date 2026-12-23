# 构建、交付与恢复

拉取请求运行测试和容器启动检查。main 上通过同一检查的镜像经作业制品传递给发布作业，上传到 GHCR，标签为 sha-<完整提交号>。发布作业的 Summary 记录仓库及 sha256 摘要，供服务器固定版本。

## 从本地开发到阿里云

本地分支开发和验证 → 提交拉取请求 → CI 测试、构建、检查容器 → 合并 main → 发布同一镜像到 GHCR → CD 部署到阿里云并等待健康检查。日常更新无需登录服务器修改代码。部署范围是公开的社区网页与 API。用户的本机整理器、草稿、记忆和凭据留在各自电脑上。

### 首次启用 CD

1. 在阿里云准备一个专用 Linux 部署账户、Docker Compose v2、Bash 和 flock。该账户需要管理本服务的容器权限。按下节准备固定的应用目录（以下示例为 /opt/aitiktalk）、compose.yaml 与 .env。私有镜像需要配置只读拉取凭据。已有服务须将正在运行的完整镜像摘要写入 .env 的 AITIKTALK_IMAGE 行，首次空机可留空。该变量单独占一行，不加引号，不加 export。保留现有 ADMIN_TOKEN 和数据卷。升级前核对原容器 /app/data 挂载的卷名为 aitiktalk_data，并备份。已有版本缺少该卷时部署脚本会停止，请先确认原项目名和数据位置，不要手动创建空卷。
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

## 在一台 Linux 主机运行

需要 Docker Engine、Compose v2 和足够的磁盘空间。将本仓库的 compose.yaml 放入固定应用目录，并在同目录创建权限为 600 的 .env。将镜像的完整路径和摘要填入 AITIKTALK_IMAGE，生成单独的随机管理令牌放入 ADMIN_TOKEN。私有镜像需要先使用具备 read:packages 的账户登录 ghcr.io。

~~~sh
umask 077
# 首次安装，已存在 .env 时保留原配置
if [ ! -e .env ]; then
  printf 'AITIKTALK_IMAGE=
ADMIN_TOKEN=%s
PORT=3000
' "$(openssl rand -hex 32)" > .env
fi
# 在本机编辑 .env 填好镜像路径与 sha256 摘要，然后执行
docker compose -p aitiktalk config --quiet
docker compose -p aitiktalk pull
docker compose -p aitiktalk up -d --wait
curl -fsS http://127.0.0.1:3000/healthz
~~~

服务只绑定服务器回环地址。可以用 SSH 端口转发访问。公网服务须配置 HTTPS 反向代理，再通过 HTTPS 使用令牌。SQLite 使用名为 aitiktalk_data 的持久卷，更新镜像时沿用相同的项目名。

## 备份与回退

1. 记录当前 AITIKTALK_IMAGE 和项目名，暂停写入并使用 docker compose -p aitiktalk stop web 关闭服务。
2. 从停止的容器备份整个数据库目录，先用 `umask 077` 和 `backup_dir=$(mktemp -d ./aitiktalk-backup.XXXXXXXX)` 创建专属备份目录，再执行 `docker cp "$(docker compose -p aitiktalk ps -aq web):/app/data/." "$backup_dir/"`。启动原服务后，在空的测试卷还原备份，检查已有身份、帖子与复用反馈。
3. 更换镜像摘要，再执行 pull、up -d --wait 和健康检查。数据库结构有变动时，先在备份副本验证兼容性。
4. 需要回退时恢复先前摘要并重新启动。跨不兼容的数据迁移时，从已验证的配套备份恢复数据库并核对备份时间以后的写入。

首次开通生产 CD 和实际发布结果记录在 WHAT_DO.md。

## 共用 HTTPS 入口

社区支持根路径和固定前缀 `/aitiktalk/`。共用站点时只代理此前缀，保留完整 URI，清空传给上游的 Cookie。Nginx 的 proxy_pass 指向回环服务，端口后不带斜杠。确认同源站点可信，管理 API 仅在服务器本机使用。工作台的 AITIKTALK_URL 要包含此前缀。不同路径独立绑定本机身份，切换社区时请使用新的本地数据库。
