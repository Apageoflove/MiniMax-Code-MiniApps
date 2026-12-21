# Ship Check（插件交付体检台）

[English](README.md) | 简体中文

![Preview](docs/preview.png)

一个只读的提 PR 前自查面板：把正在改的插件目录填进来，它逐项检查维护者在评审里反复卡人的交付问题——冲突标记、版本号不一致、版本段位置、禁入文件、图标重复、catalog 缺字段、包内测试和 Git 状态——每条都给出文件与行号证据、原因说明和可复制的修复办法。

它**不决定**能不能合入，更不决定能不能上架——合入以维护者审查和仓库校验为准，上架以官方市场审核为准。本工具只是把「提交后被要求修改」提前到本地。

## 1.0.0 首次发布

- 首次发布：只读体检面板，覆盖仓库校验器、冲突标记、版本号、README 版本段位置、禁入文件、图标、catalog、包内测试与 Git 状态。
- 结论分红/黄/信息三档，每条红黄项都带证据、原因与可复制的修复办法。

## 检查项

判据与仓库规则对齐：仓库有明文规则的地方（SemVer、图标路径、catalog 条目格式）直接沿用仓库的正则与字段约束，不自造宽松版本。

- **仓库校验器**：在目标仓库根目录跑官方脚本 `node scripts/validate.mjs <插件目录>`，错误报红、警告报黄。默认只跑**单包模式**（快）；勾选「同时跑全仓校验」会跑无参全量模式，额外覆盖仓库级检查（插件重名、catalog 条目格式），慢一些。
- **冲突标记**：扫描文本文件（含无扩展名文件、CRLF 换行）中的 `<<<<<<<`、`>>>>>>>`、`=======` 残留。孤立的七等号下划线不算标记，避免误伤 Markdown 标题；超过 8 MiB 的文件不扫，会单列一条提示。
- **版本号**：只对 `.minimax-plugin/plugin.json` 的 `version` 做 SemVer 校验——这正是仓库的要求。`package.json`、`miniapp/miniapp.json` 里若也写了 version 且与清单不一致，报黄档提示统一，不当拦截项。
- **README**：必备小节 `## Tested environment` 与 `## Data & access` 是否齐全；新版本小节必须紧邻 README 里最新的版本段（升序、降序都支持，方向按既有小节推断）。
- **禁入文件**：被 git 跟踪的 `node_modules/`、`.mimosa/`、`.v2c/`、`.video_agent/` 报红；未跟踪的同名本地杂物报黄并提醒勿提交。
- **图标**：路径必须是包内相对路径的 png/jpg/webp（越界路径直接报红，不读取）；与 `examples/hello-miniapp/icon.png` 字节相同报黄。
- **catalog.json**：按仓库的条目规则逐字段检查——en 与 zh-CN 各需非空单行的 title、description、credit，不允许未知字段，`legacyOrder` 必须是正整数。
- **示例提问**：`exampleQueries` 为空报黄。
- **包内测试**：有没有 `tests/*.test.mjs`。
- **包结构**（不在 MiniApps 仓库内、跑不了校验器时的替代检查）：`mcode.miniApp`、`runtime.entry` 指向是否正确，是否有超过 16 MiB 的文件。
- **Git 状态**：当前分支、是否有 merge 提交（维护者要求 rebase，不要用 Update branch 按钮）、按本地 `origin/main` 是否落后与领先多少、相对 main 改动的文件清单，以及改动是否超出本插件目录。git 不可用时整组跳过并给出一条提示，不静默消失。

判定分三档：红＝仓库明文规则，不过不该提交；黄＝维护者惯例项，校验器不拦但提了大概率被要求改；信息＝只报告环境事实。面板顶部按 `红 15 分、黄 5 分` 扣分给一个 0–100 的健康分，权宜之计，不是官方评分。

## 页面

- 体检过程流式分步展示进度（六个阶段）。
- 结论按「仓库校验器 / 清单与版本 / README / 文件与测试 / Git 状态」分组。
- 红黄信息三档可点选筛选，支持搜索、只看阻断项、证据全部展开。
- 每条红黄结论带「为什么」和「修复」，修复说明可一键复制。
- 顶部显示与上次体检同一目录的分数变化。
- 报告可导出为 Markdown；深浅两套主题；快捷键见页面右下说明。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录下的 `ship-check/`（默认是 `~/.minimax/plugins/ship-check/`）。重启 MiniMax Code 后打开页面，或让 Agent 按名字打开。

只用基础 Mini App 合同：未声明 `permissions`、`engines`、`agents`、`fileHandlers` 等任何会抬高最低版本的功能，Node 入口也只使用 Node 内置模块（`node:fs`、`node:child_process`、`node:http`）。

## 使用

1. 在 MiniMax Code 里打开 Ship Check 页面。
2. 填入插件目录的绝对路径，例如 `…/MiniMax-Code-MiniApps/plugins/<你的作者名>/<你的插件名>`，或点「体检本插件」。
3. 点「开始体检」，逐项处理红档与黄档后复跑一遍；也可以直接打开 `/dashboard?path=<目录>&run=1` 自动开始。

## 测试环境

- Node.js 22 上 28 条单元测试全过，覆盖冲突标记（含 CRLF 与孤立下划线）、版本判据、版本段方向、图标越界、catalog 字段、无校验器的 git 仓库、只读性（断言 `.git/index` 不被改写）、HTTP 接口与生命周期。
- 页面用 Playwright + Chromium 实际渲染验证过深浅两套主题、筛选、搜索、弹窗，以及空状态按键与连点防护，控制台无报错。
- **未在真实 MiniMax Code Host 里打开过页面**。页面与 API 按 3.1.x 插件合同的公开形状实现（`start(context)` 进程运行时），但没有在桌面端实测。

## 数据与访问

- **读取**：只读你填入的插件目录内文件；找到 MiniApps 仓库根目录后，只读其 git 元数据，并运行该仓库自带的 `scripts/validate.mjs`（子进程，参数为插件相对路径，无 shell）。这意味着会执行目标仓库提供的脚本，请只对你信任的仓库运行。
- **写入**：不写目标目录里的任何文件。体检是纯只读的，修复要你自己动手（红档/黄档的证据区会给出文件与行号）。读 git 状态时用了 `--no-optional-locks`，git 不会顺手刷新 `.git/index`。
- **网络**：不访问网络。
- **进程**：运行 `git`，以及在仓库内时运行 `node scripts/validate.mjs`。
- **Agent 回合 / 会话 / 工具 / 设备 / Host 导航**：均未使用；清单未声明任何权限。
- **状态**：只存在浏览器 `localStorage` 里——最近体检路径（最多 6 条）、上次分数（最多 20 个目录）和主题（`ship-check-history`、`ship-check-last`、`ship-check-theme`）。

## 开发

- 在插件目录运行测试：`node --test "tests/*.test.mjs"`（无依赖）。
- 检查逻辑在 `miniapp/node/checks.mjs`；HTTP 服务在 `miniapp/node/server.mjs`（`/api/check` 返回 JSON，`/api/check/stream` 返回 NDJSON 进度流）；页面在 `miniapp/client/`。

## 许可

[MIT](./LICENSE)
