# ClassFlow · 孔版印刷学生周报

面向 IB + SAT 学生的智能日程规划：接入 ManageBac 课表与作业 DDL、SAT 等校外课，在网页或微信里随口说一句要做的事，系统判断 P0–P3 紧急度，排进真正空闲的时间段，并记录成绩趋势和真实作业耗时，让排程越用越贴合自己的节奏。

界面是一张孔版印刷（Risograph）周报：当天是封面海报，一周印成七栏色条，专色叠印、错版和网点；B 版是成绩与学情。

## 直接下载（Windows）

不想装 Node 的话：到右边 **Releases** 下载 `ClassFlow-1.0.0-win-x64.zip`，解压到任意文件夹（比如 `D:\Apps\ClassFlow`），双击 `ClassFlow.exe` 就能用。

- 没有代码签名，第一次打开 Windows 可能弹「已保护你的电脑」，点「更多信息 → 仍要运行」。
- 首次启动是演示数据：在 设置 → 日历导出 & 数据 里清空，再到 设置 → 课表订阅 贴上你自己的 ManageBac 日历链接（ManageBac → Calendar → 订阅 / Subscribe 里复制）。
- 想用 AI 解析聊天：在 设置 → AI 解析与额度 填你自己的 Gemini API Key（[Google AI Studio](https://aistudio.google.com/apikey) 免费申请）。不填也能用，会走本地规则。
- 数据只存在你自己电脑的 `%APPDATA%\ClassFlow\classflow.db`，不会上传。

## 快速开始（从源码运行）

```bash
npm install
npm run start          # 构建网页 + 启动服务器 → http://127.0.0.1:3460
```

开发模式（前端热更新）：`npm run dev`，打开 http://localhost:5180。

首次启动会自动载入演示数据（IB 课表 + ManageBac DDL + SAT 固定课 + 近 6 周成绩 + 3 周作业耗时），在 设置 → 日历导出 & 数据 里可以一键重置或清空。

手机上用：把 `.env` 里的 `HOST` 改成 `0.0.0.0`，手机连同一个 Wi-Fi 打开 `http://<电脑局域网 IP>:3460`，Safari / Chrome 选「添加到主屏幕」即作为 PWA 使用。

## Windows 桌面版

`npm run desktop:win` 生成 `release/ClassFlow-1.0.0-win-x64.zip`：服务器装在应用里，直接在对话框里输入，不需要微信。安装和数据迁移见 [docs/WINDOWS.md](docs/WINDOWS.md)，交接与 Windows 源码运行见 [HANDOFF.md](HANDOFF.md)。设置 → 日历导出 & 数据 里的「导出备份 / 导入备份」可以在 Mac 本地版、Windows 桌面版和 claude.ai 页面版之间搬数据。

## 功能对照

| 模块 | 位置 |
| --- | --- |
| ManageBac `.ics` 订阅（https / webcal，多条，RRULE / EXDATE / RECURRENCE-ID 完整展开，课表与 DDL 分开，手动同步 + 定时刷新） | `server/ics.ts`、`server/service.ts`、设置 → 课表订阅 |
| 校外课（每周固定 / 聊天里一句话加单次或每周课） | 设置 → 校外课、`artifact/src/engine.ts` |
| 反向订阅 `GET /api/calendar/export.ics?token=…`（任务块带 15 分钟 VALARM，校外课带 RRULE） | `server/app.ts`、设置 → 日历导出 |
| 一条消息一次结构化 JSON 调用（Gemini 默认 `gemini-4-hydrogen`，可选 `gemini-3.5-flash-lite` 或 OpenAI 兼容接口），本月美元额度进度条，超预算 / 无 Key 自动用本地中英文规则引擎 | `server/ai.ts`、`server/nlp/rules.ts`、设置 → AI 解析与额度 |
| 确定性排程：隐式截止（ManageBac DDL → 下一节同科课前 15 分钟）、避让课程 / 校外课 / 睡眠 / 三餐 / 课前课后缓冲 / 锁定块、紧急度 0–100 → P0–P3、弱科自动提权、>90 分钟自动拆块跨天、高负荷进黄金时段、按历史耗时校准 | `server/scheduler.ts` |
| 微信 webhook（`x-classflow-secret` + 发送者白名单），与网页投稿箱共用一套处理 | `server/app.ts`、`bridge/`、[docs/WECHAT.md](docs/WECHAT.md) |
| 成绩卡片 / 走势图（目标虚线）、作业耗时叠印条、35 天打卡、估时校准尺、专注计时 + 体感印章 | `artifact-riso/src/grades.tsx`、`artifact/src/components/Modals.tsx` |

## 目录

```
shared/types.ts            共享类型
server/                    Express + node:sqlite 单文件数据库、排程算法、规则解析、.ics、AI、webhook
artifact/src/              引擎（engine / ops / demo）与两版 UI 共用的组件（设置、弹窗、涂鸦）
artifact-riso/src/         孔版印刷版 UI（本地版与 artifact 版共用）
web/                       本地版入口（Vite + React + PWA manifest / service worker）
bridge/                    微信桥接示例脚本与 webhook 测试脚本
desktop/                   Electron 桌面版（main.ts、打包配置）
tests/                     Vitest 单元测试
```

两个 claude.ai artifact 版本由同一套代码打包：`npm run build:artifact`（手账版 `artifact/dist/`，孔版印刷版 `artifact-riso/dist/`）。artifact 版在页面里运行引擎，用页面自带的 Claude 解析，不能直接访问外部网址（课表需上传 .ics）。

## 测试

```bash
npm test          # 零重叠排程、SAT 课前隐式截止、长任务拆块、黄金时段、深夜顺延、.ics RRULE 往返、微信报分与弱科提权、webhook 鉴权、导出 token
npm run typecheck
```

## 说明

- Gemini 的模型名按需求默认 `gemini-4-hydrogen`；单价是 `server/store.ts` 里的估算值（美元 / 百万 token），请按你的账单核对后修改，额度条据此计算。
- API Key 只保存在本机 `data/classflow.db`，不会返回给网页。
- 孔版印刷效果（叠印、错版、网点、油墨颗粒）用手写 CSS 实现，没有使用 Tailwind。
- 网页和大部分 API 没有登录系统，默认只监听 127.0.0.1；部署到公网前请看 [docs/WECHAT.md](docs/WECHAT.md) 的 Phase 2。
