# ClassFlow Cloud 部署与运维说明（`cloud` 分支）

本分支面向阿里云香港 2核 1GiB ECS（Ubuntu 22.04 + Node 22+ + Caddy），采用单进程多用户独立 SQLite 架构，与同机运行的其他服务完全隔离。

## 架构要点

- **零构建部署**：GitHub Actions 在 Runner 上完成测试、Vite 构建和 `esbuild` 单文件打包，只向 ECS 上传约 2.4MB 的 `dist-server/`（`server.cjs` + `web/`），ECS 无需 `node_modules` 或构建步骤。
- **用户隔离与鉴权**：`data/auth.db` 存用户名与 `scrypt` 密码哈希，每位用户拥有独立 `data/users/u_xxx.db`；使用邀请码注册与 30 天签名 `HttpOnly; Secure; SameSite=Lax` Cookie。
- **AI 混合模式**：服务端 `.env` 默认配置 DeepSeek 兼容接口（香港直连）+ 每人每月硬性上限（默认 `$2`）；用户也可在设置页填写自己的 API Key 解锁自定义接口与预算（服务端共享 Key 绝不会发往用户自定义 Base URL）。
- **每日热备**：每天 `03:30` 自动调用 `node server.cjs --backup /opt/classflow/backups 14` 通过 SQLite `VACUUM INTO` 在线热备，滚动保留 14 天。

## 常用运维命令（在 ECS 上执行）

```bash
# 查看服务状态与日志
systemctl status classflow.service
journalctl -u classflow.service -n 50 --no-pager

# 填写或修改 DeepSeek API Key / 邀请码后重启
nano /opt/classflow/.env
systemctl restart classflow.service

# 查看已注册用户
sudo -u classflow env CLASSFLOW_DATA_DIR=/opt/classflow/data node /opt/classflow/current/server.cjs --users

# 帮同学重置忘记的密码（会立刻失效旧登录态）
sudo -u classflow env CLASSFLOW_DATA_DIR=/opt/classflow/data node /opt/classflow/current/server.cjs --reset-password <用户名> <新密码>

# 手动立刻做一次 SQLite 热备
sudo -u classflow env CLASSFLOW_DATA_DIR=/opt/classflow/data node /opt/classflow/current/server.cjs --backup /opt/classflow/backups 14
```

## 后续合并 `main` 分支新功能

```bash
git checkout cloud
git merge main
npm test && npm run typecheck
git push origin cloud   # 自动触发 GitHub Actions 构建并部署到 ECS
```
