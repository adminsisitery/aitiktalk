# 构建、交付与恢复

拉取请求运行测试和容器启动检查。main 上通过同一检查的镜像经作业制品传递给发布作业，上传到 GHCR，标签为 sha-<完整提交号>。发布作业的 Summary 记录仓库及 sha256 摘要，供服务器固定版本。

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

服务器上线独立于镜像发布。维护者决定部署时间，运行记录以 WHAT_DO.md 为准。
