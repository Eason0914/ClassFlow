# ClassFlow 交接说明（Windows）

这份文档分两部分：

- **第一部分：给使用的人。** 在 Windows 上打开、日常怎么用、怎么把数据搬过来。
- **第二部分：给维护的人。** 在 Windows 上从源码运行、打包、改代码，以及哪些地方还没验证过。

---

## 第一部分 · 使用

### 1. 打开应用（不需要装 Node）

1. 从 GitHub 下载 `ClassFlow-1.0.0-win-x64.zip`：<https://github.com/Eason0914/ClassFlow/releases>。解压到一个固定位置，例如 `D:\Apps\ClassFlow`。不要在压缩包里直接运行。
   - 如果是从网上下载的 zip，解压前先右键 → 属性 → 勾选「解除锁定」。
2. 双击 `ClassFlow.exe`。
3. 第一次运行会出现「Windows 已保护你的电脑」，这是因为应用没有付费签名。点「更多信息」→「仍要运行」，之后就不会再问。
4. 想要桌面图标：右键 `ClassFlow.exe` →「发送到」→「桌面快捷方式」。Win11 要先点「显示更多选项」。

第一次打开时，里面是演示数据：IB 课表、ManageBac 作业 DDL、SAT 课、近 6 周的成绩。熟悉完之后，去「设置 → 日历导出 & 数据」清空或重置。

### 2. 日常怎么用

在右侧「对话框」里，像发消息一样用一句话说要做的事。一句话里可以说好几件，用逗号隔开：

| 你说 | 系统会做什么 |
| --- | --- |
| `周三前写 Econ IA 评论初稿 3 小时` | 加任务，判断 P0–P3，超过 90 分钟会自动拆成几块，排进空闲时间 |
| `背单词半小时` | 没写截止时间时，截止 = 下一节同科课前 15 分钟（有 ManageBac DDL 时按 DDL） |
| `SAT 阅读刷完了，用了 70 分钟` | 标记完成，记录实际耗时，以后估时会按这个校准 |
| `物理测验拿了 6/7`、`SAT 模考考了 1520 分` | 记成绩；考得差的科目，相关任务的优先级会自动调高 |
| `这周六下午 2 点到 5 点加一节 SAT 模考课` | 加一节校外课，排程会避开这段时间 |
| `数学作业推迟到明天`、`今天有什么安排`、`先做什么` | 推迟、查询 |

在色块上点一下，可以看为什么排在这里，也可以移动、锁定、完成、删除，或者开始专注计时。

### 3. 设置要做的几件事

- **接 ManageBac：** 设置 → 课表订阅，粘贴 ManageBac 的日历订阅链接（https 或 webcal 开头都可以）。
  - 课表和作业 DDL 各加一条，类型分别选「校内课表 Timetable」和「作业 / 考试 DDL Calendar」。
  - 之后会定时自动刷新，也可以手动点「同步」。
- **校外课：** 设置 → 校外课，或者直接在对话框里说。
- **AI 解析（可选）：** 设置 → AI 解析与额度。
  - 填 Gemini API Key，设每月预算（默认 10 美元），页面上有本月用量进度条。
  - 不填也能用，会用本地的中英文规则来解析。
  - 在中国大陆连不上 Gemini 时，可以选「OpenAI 兼容接口」，填国内服务商的兼容地址、模型名和 Key。
- **放进手机或电脑日历：** 设置 → 日历导出 → 下载 .ics，再导入日历软件。每个任务块都带 15 分钟提醒。

### 4. 把已有的数据搬过来

1. 在原来用的地方，可以是 claude.ai 的页面版，也可以是 Mac 上的本地版：设置 → 日历导出 & 数据 →「导出备份」，会得到一个 `.json` 文件。
2. 在 Windows 版里：设置 → 日历导出 & 数据 →「导入备份…」，选这个文件。

任务、课表、成绩、耗时记录、对话和涂鸦都会搬过来。**导入会替换当前所有数据。**

### 5. 数据在哪、怎么备份

- 所有数据都在 `%APPDATA%\ClassFlow\classflow.db`。菜单「帮助 → 打开数据文件夹」可以直接打开。
- 建议每隔一段时间「导出备份」一次，把 `.json` 存到网盘。
- 升级时，用新版本的文件夹替换旧文件夹就行，数据不受影响。

### 6. 常见问题

| 现象 | 处理 |
| --- | --- |
| 双击没反应 | 看任务栏是否已经开着一个，应用只允许开一个窗口。还不行就重启一下电脑 |
| 字体和截图里不一样 | 字体从 Google Fonts 加载，连不上时会换成微软雅黑或 Impact，功能不受影响 |
| AI 没反应，回复里显示「规则解析」 | Key 没填、本月预算用完，或者连不上 Gemini。会自动用规则解析，不会丢消息 |
| 课表订阅同步失败 | 在浏览器里打开那条链接，看能不能下载；ManageBac 链接过期的话，需要重新复制 |

---

## 第二部分 · 维护

### 1. 在 Windows 上从源码运行

**准备：**
- 安装 [Node.js](https://nodejs.org) 24 LTS（最低 22.13，因为用到了内置的 `node:sqlite`）。
- 源码在 GitHub：`git clone https://github.com/Eason0914/ClassFlow.git`。不要直接从 Mac 拷 `node_modules`：里面有 macOS 专用的二进制文件，在 Windows 上用不了。

在 PowerShell 里：

```powershell
cd D:\Code\ClassFlow
npm install
copy .env.example .env      # 可选：改端口、时区、Key
npm test                    # 28 个测试应全部通过
npm start                   # 构建网页并启动服务器 → http://127.0.0.1:3460
```

在中国大陆 `npm install` 很慢，或者 Electron 下载失败时，先设置镜像：

```powershell
npm config set registry https://registry.npmmirror.com
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm install
```

| 命令 | 作用 |
| --- | --- |
| `npm start` | 构建网页，启动本地服务器（端口 3460，浏览器 / PWA 版） |
| `npm run dev` | 开发模式：前端热更新，打开 http://localhost:5180，接口转发到 3460 |
| `npm run desktop:dev` | 构建后直接用 Electron 打开桌面版，不打包 |
| `npm run desktop:win` | 打免安装的 zip，输出到 `release/` |
| `npm run desktop:win:installer` | 打安装程序 `ClassFlow-Setup-1.0.0.exe` 和单文件便携版，**只能在 Windows 上做** |
| `npm test` / `npm run typecheck` | 单元测试、类型检查 |
| `npm run build:artifact` | 重新打包 claude.ai 页面版（单个 HTML 文件） |

**两种运行方式的区别：**

| | 端口 | 数据位置 | 微信 webhook |
| --- | --- | --- | --- |
| 浏览器版（`npm start`） | 3460 | `data\classflow.db` | 开着 |
| 桌面版（`ClassFlow.exe` / `npm run desktop:dev`） | 38460（被占用时自动换） | `%APPDATA%\ClassFlow\classflow.db` | 关掉 |

两边数据不通，要互相搬就用「导出备份 / 导入备份」。

### 2. 代码地图

```
shared/types.ts           领域类型（CalEvent / Task / Block / Grade / Intent …）
server/scheduler.ts       确定性排程：忙碌区间 → 空闲槽，隐式截止，紧急度 0–100 → P0–P3，>90 分钟拆块，黄金时段
server/nlp/rules.ts       本地中英文规则解析（AI 不可用时的兜底）
server/ai.ts              Gemini / OpenAI 兼容接口：一条消息一次 JSON 调用，记录费用，超预算就停
server/ics.ts             拉取、解析 .ics（展开 RRULE），导出 .ics（带 VALARM）
server/store.ts           node:sqlite 存储：docs 表（JSON 文档）+ usage 表（AI 用量）；ServerConfig 和默认单价
server/service.ts         NotebookService：所有修改串行执行
server/app.ts             Express 路由；features.wechat / features.desktop 两个开关
desktop/main.ts           Electron 主进程：把服务器嵌进应用，加载 http://127.0.0.1:38460
artifact/src/engine.ts    对话 → 意图 → 修改数据 → 重新排程（页面版和服务器共用）；AI_INSTRUCTIONS 提示词
artifact/src/ops.ts       所有界面操作（完成、移动、锁定、删除、导入 …）的统一入口
artifact-riso/src/        孔版印刷界面；backend.ts 区分页面内运行（artifact）和走服务器（server）
web/                      浏览器 / PWA 入口
tests/                    vitest（TZ 固定为 Asia/Shanghai）
```

常改的地方：
- **排程规则**（睡眠、三餐、缓冲、黄金时段）：在应用里的设置页改；默认值在 `artifact/src/model.ts`。
- **优先级阈值和拆块长度：** `server/scheduler.ts`。
- **科目和别名：** `server/subjects.ts`。
- **AI 提示词：** `artifact/src/engine.ts` 里的 `AI_INSTRUCTIONS`。
- **记考试（`add_exam` 意图）：** 「月考：物理周五 P5，数学周四」→ 记成考试 DDL（`source: 'manual'`，`ddlType: 'exam'`），并把课表里那节课标成「· 物理月考」。没给时间就用那天这门课的上课时间。节次时间存在 `settings.periods`（P1、P2…），会放进 AI 的上下文里；设置页里还没有编辑入口，目前要通过 `/api/op` 的 settings 操作写入。AI 判断做不了的消息会回 `{"type":"chat","reply":"…"}`，这句会显示在帮助列表前面。实现见 `artifact/src/engine.ts` 的 `addExam`，测试在 `tests/exam.test.ts`。
- **Gemini 思考强度：** 设置 → AI 解析与额度 →「思考强度」（低 / 中 / 高 / 由模型决定，默认低）。对应 `server/ai.ts` 的 `geminiGenConfig`：作为 `thinkingLevel` 发给 Gemini，输出上限按强度给 2048 / 8192 / 16384 token。思考 token 也算在输出上限里，原来固定 900 时 `gemini-4-hydrogen` 会想到上限、返回空内容，对话框就一直「AI 暂不可用，已切到本地规则」。`gemini-4-hydrogen` 不支持 `minimal`。
- **模型单价：** `server/store.ts`，是估算值，请对照实际账单改。
- **配色和网点：** `artifact-riso/src/ink.tsx`（每种色块用哪种油墨、深浅 `TINT`）和 `artifact-riso/src/styles.css`。有考试的课用深海军蓝 `--navy`，并在标题前加「考」字；判断逻辑是 `schedule.tsx` 的 `hasExam`（这节课的时间里有一个 `ddlType: 'exam'` 的 DDL）。P3 和已完成的任务用 `.fill.ht` 网点：网点已经调小调淡（`opacity: .42`），文字加了纸色描边，否则黑字压在黑点上看不清。

### 改完代码之后：安装到本机、发布到 GitHub

```powershell
npm test; npm run typecheck
npm run desktop:win                     # 输出 release\win-unpacked 和 release\ClassFlow-1.0.0-win-x64.zip
# 先关掉 ClassFlow，再用新文件夹替换安装目录（数据在 %APPDATA%，不受影响）
Remove-Item -Recurse -Force E:\Apps\ClassFlow
Copy-Item -Recurse release\win-unpacked E:\Apps\ClassFlow
git add -A; git commit -m "..."; git push
gh release upload v1.0.0 release\ClassFlow-1.0.0-win-x64.zip --clobber   # 替换下载包
```

改动大的时候，把 `package.json` 的 `version` 升一位，用 `gh release create v1.0.1 release\ClassFlow-1.0.1-win-x64.zip` 新建一个版本，同学那边才看得出有更新。

### 3. 验证状态

**已验证（在 Windows 11 上，2026-11-30）：**
- 28 个单元测试和类型检查都通过。
- 在 Windows 上打包、安装、运行 exe；任务栏和桌面快捷方式显示 ClassFlow 图标。
- 真实 ManageBac 作业日历订阅（`.ics`）能同步，75 个事件。
- 真实 Gemini（`gemini-4-hydrogen`，思考强度「低」）能解析对话，包括「记考试」。
- 用 `.ics`（带 RRULE）导入一整学期的学校课表；SAT 课作为校外课录入。

**之前在 Mac 上验证过：**
- 排程不重叠；SAT 课前的隐式截止正确；长任务拆块；按历史耗时校准估时。
- 同一份桌面程序（Electron 45，内置 Node 24.22）能启动，对话框可以正常排程，桌面模式下 webhook 确实返回 404。
- 从 Mac 本地版导出备份、导入桌面版：13 个任务、25 条成绩、421 个日历事件都恢复了。

**没有验证：**
- **模型单价**是估算值，没对过账单。
- **ManageBac 课表（Timetable）订阅：** 只测过作业 DDL 那条；ManageBac 的作业日历里没有课程名，科目靠标题关键词匹配。
- **别人电脑上的首次安装**（同学下载 zip 之后）没有人实际走过一遍。
- **代理：** 应用访问外网走 Node 的 fetch，不会自动用系统代理。从源码运行时，可以试试设 `NODE_USE_ENV_PROXY=1` 加 `HTTPS_PROXY=http://...`（Node 24 支持，但没测过）。

### 4. 已知问题和待办

- 图标：`desktop/electron-builder.yml` 现在用 `signExecutable: false`，会把图标和「ClassFlow」名称写进 exe，只跳过代码签名；`desktop/main.ts` 设了 `setAppUserModelId`，任务栏按 ClassFlow 分组。这一步要在 Windows 上打包。在 Mac 上交叉打包要改回 `signAndEditExecutable: false`，那样 exe 和任务栏显示的还是 Electron 默认图标。
- 没有代码签名，所以会有 SmartScreen 提示。
- 反向订阅地址 `http://127.0.0.1:<端口>/api/calendar/export.ics?token=…` 只有本机能订阅；手机要用下载 .ics 的方式。
- 没有登录系统，服务器只监听 127.0.0.1。要开到局域网或公网前，先看 `docs/WECHAT.md` 的 Phase 2。
- 微信桥接的代码还在（`bridge/`、`docs/WECHAT.md`），只在浏览器版里开着，桌面版关掉了。

### 5. 其他说明

- 代码在公开仓库 <https://github.com/Eason0914/ClassFlow>（分支 `main`），下载包在 Release `v1.0.0`。仓库是公开的，提交前确认没有带上个人数据。
- `.env`、`data/`、`release/`、`desktop/app/` 不要提交，`.gitignore` 里已经写好了。API Key 只存在本机数据库里，不会返回给网页，也不在仓库里。
- 设置里还没有编辑「节次时间」（`settings.periods`）的入口，目前只能通过 `/api/op` 写入。
- 本机自己的数据状态（课表、订阅、备份在哪）记在 `data/MY-SETUP.md`，这个文件不进仓库。
- 相关文档：`README.md`（总览）、`docs/WINDOWS.md`（桌面版安装）、`docs/WECHAT.md`（微信桥接）。
