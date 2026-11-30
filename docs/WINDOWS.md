# ClassFlow Windows 桌面版

桌面版把本地服务器（排程引擎、SQLite、ManageBac 订阅、Gemini）直接装进应用里：双击打开就能用，在右侧「对话框」里打字，不需要微信。

## 安装（拷到 Windows 笔记本）

1. 把 `release/ClassFlow-1.0.0-win-x64.zip` 拷到 Windows 上（U 盘 / 网盘都行）。
2. 如果是从网上下载的：右键 zip → 属性 → 勾选「解除锁定」→ 确定。
3. 解压到一个固定位置，例如 `D:\Apps\ClassFlow`（不要直接在压缩包里运行）。
4. 双击 `ClassFlow.exe`。第一次运行 Windows 会提示「Windows 已保护你的电脑」，因为应用没有付费代码签名：点「更多信息」→「仍要运行」。
5. 想要桌面图标：右键 `ClassFlow.exe` →「显示更多选项」→「发送到」→「桌面快捷方式」。

数据保存在 `%APPDATA%\ClassFlow\classflow.db`（菜单「帮助 → 打开数据文件夹」可以直接打开）。升级时直接用新版本的文件夹替换旧的，数据不受影响。

## 把现在的数据搬过来

- 从 Mac 本地版 / claude.ai 页面版：设置 → 日历导出 & 数据 →「导出备份」，得到一个 `.json`。
- 在 Windows 桌面版：设置 → 日历导出 & 数据 →「导入备份…」，选这个文件。导入会替换当前数据。

## 设置 Gemini

设置 → AI 解析与额度：选 Google Gemini，填 API Key，选模型（`gemini-4-hydrogen` 或更省的 `gemini-3.5-flash-lite`），设月预算。Key 只存在这台电脑的数据库里。不填 Key 也能用，会用本地中英文规则解析。

## 想要正式的安装程序（setup.exe）

在 Windows 上（装好 Node.js 22+ 后）在项目目录运行：

```powershell
npm install
npm run desktop:win:installer
```

会在 `release/` 生成 `ClassFlow-Setup-1.0.0.exe`（可选安装目录、建开始菜单和桌面快捷方式）和单文件的 `ClassFlow-Portable-1.0.0.exe`。在 Mac 上做不了这一步：打包安装程序要用的 NSIS 工具只有 Intel 版。

## 已知限制

- 应用没有代码签名，所以有上面的 SmartScreen 提示；在 Mac 上交叉打包时，`ClassFlow.exe` 在资源管理器里显示的是 Electron 默认图标（窗口和任务栏里是 ClassFlow 图标）。在 Windows 上用 `desktop:win:installer` 打包则没有这个问题。
- 字体从 Google Fonts 加载，没联网时会退回到微软雅黑 / Impact，排版略有不同。
- 反向日历订阅地址是 `http://127.0.0.1:38460/...`，只有这台电脑上的日历软件能订阅；要给手机或 Google Calendar 订阅，请用「下载 .ics」后导入，或者用 Mac / 云端服务器版。
