# oh-my-cc

本地自用的 Windows 桌面客户端：用独立安装的界面驱动本机 Claude Code，参照 Claude Code 官方桌面端改版后的 Code 页签做减法与中文化。

- **本机会话为主**，另提供 SSH 远程运维工作台；没有云端账号体系或遥测。
- **Agent SDK 路线**：Electron 主进程通过 `@anthropic-ai/claude-agent-sdk` 驱动本机原生 `claude.exe`，不自己实现 agent loop，也不解析终端。
- **界面全简体中文**；Claude 的回复、代码和命令保持原文。
- 当前版本 `0.1.0`：第一版核心会话闭环已跑通。

## 运行

环境：Windows 10/11 x64、Node.js ≥ 20.19（开发时用 24.16）、pnpm 11、已安装并登录的 Claude Code（原生 `claude.exe`）。

```powershell
pnpm install
pnpm dev          # 开发模式，带热更新
# 或
pnpm build
pnpm start        # 运行构建产物
```

> 如果从某些 IDE/代理环境启动时窗口没有出现，检查是否继承了 `ELECTRON_RUN_AS_NODE=1`；正常从终端或开始菜单启动不会遇到。Electron 的二进制若因网络未下载，可设置镜像后执行 `node node_modules/electron/install.js`。

应用不保存 Claude 凭据。登录、模型、MCP、skills、plugins、hooks、`CLAUDE.md` 都继续由本机 Claude Code 管理；界面显示的实际模型来自 SDK 的 `init` 事件（本机配置了什么就显示什么）。可在左下角“设置”里手动指定 `claude.exe` 路径；留空会自动探测原生安装位置或 npm 全局包里的 `claude.exe`，不会走 `claude.cmd`。

## 已实现

- **三栏中文界面**：左侧按项目分组的会话列表、搜索、重命名、归档；中间会话工作区；右侧可折叠的侧边栏只展示“变更”和“任务”两张卡片（其他卡片暂时移除），打开会话时默认隐藏，可点击标题栏右侧按钮显示。会话“…”菜单里的“删除”在二次确认后会**物理删除**本机 Claude Code 的会话转录（含子代理记录）、应用元数据和事件日志，不可撤销。运行中的会话需要先点击停止，等状态变为空闲后才能删除。
- **DSH 风格浅色主题**：整体配色参考 DSH 的浅色设计令牌：白色主画布、浅冷灰侧栏/悬浮面、深色中性文字、淡灰描边，打开的文件夹、链接、主按钮和选中态使用蓝色强调色；成功/未读用绿色、错误用红色、审批用蓝色/紫色，toast 仍为深色浮层。Shiki 代码高亮使用 `github-light` 主题，系统配色声明为 `light`。
- **DSH 风格会话面板**：会话标题栏右上角的列表按钮打开浮动“会话面板”（默认隐藏，独立于侧边栏开关），按 DSH 分为三个模块：**环境**显示当前工作目录（文件夹名 · 父目录，点击打开目录）、当前 Git 分支与“项目目录”标记、以及“本地变更”（点击打开右侧“变更/任务”边栏；有变更时显示文件数和新增/删除行数）；**子智能体**从 Claude Code 的 `Task` / `Agent` 工具事件和 SDK 运行中的 `local_agent` 后台任务聚合（同一子智能体按 `toolUseId` 去重），带数量徽标，显示名称、运行中/已完成/失败状态、运行时长或相对时间，运行中的后台子智能体可停止；**后台任务**只展示 `background_tasks_changed` / `task_started` / `task_updated` / `task_notification` 中除子智能体外的后台任务（后台命令、工作流、监控等），带数量徽标、描述、运行时长与停止按钮，主轮次结束后只要任务仍在运行就会保留，CLI 进程重启/退出时自动清空。两个活动分组沿用 DSH 的折叠规则：可见条目合计超过 10 时，按隐藏条目权重自动折叠可折叠的分组，折叠状态默认最多显示 4 个运行中条目，并在分组下方提供“展开 / 收起”。支持分节折叠、点击外部关闭、按 `Esc` 关闭；打开/关闭状态与按钮 `aria-expanded`/`aria-controls` 同步。
- **输入框上下文用量**：续聊输入框的附件按钮左侧有 DSH 风格上下文圆环按钮（已知用量时旁边显示百分比）。点击后在输入框上方弹出用量详情：标题“上下文已用 N%”、`~已用 / 窗口`、按“系统提示词 / 工具定义 / 对话消息”着色的分段条与各类估算 token 数（如 `~19.4K / 1M`）；数据来自本机 Claude Code SDK 的 `getContextUsage({ detail: 'summary' })`，初始化、每轮完成和压缩边界后自动刷新，打开面板时也会刷新；旧会话的只读查询使用短命恢复查询，查询后即关闭，不会留下常驻进程。点击外部或按 `Esc` 关闭，读取失败时可在面板内重试。
- **Token 用量**：续聊输入框的上下文圆环左侧有数据库图标按钮（DSH 统计控件位置），打开或切换会话后自动加载并直接显示紧凑总用量与缓存命中率（如 `446K tok · 缓存命中 87%`），无需点击。点击后弹出 DSH 风格详情：标题“Token 用量”和精确总数（如 `446,128 tok`），下方列出缓存命中、未缓存输入、缓存读取、（非零时）缓存写入、输出；每个回复完成后由 SDK 的 `result.modelUsage` 自动累加更新，历史会话在本次进程尚无读数时从本机 Claude Code 转录按 assistant message id 去重汇总；无用量时显示空态。支持点击外部/`Esc` 关闭与失败重试。
- **新建会话 Git 分支与工作树**：新建会话在输入框上方外侧显示一行工具栏，依次为工作区选择器、当前分支名称和“新建工作树”复选框（工作区不是 Git 仓库时只显示工作区选择器）；工作区下拉向下展开，模式/模型选择仍留在输入框底部。未勾选时仅展示当前分支；勾选后分支按钮变为下拉“基于 …”，可搜索并选择当前分支、其他本地分支、按远程分组的远程跟踪分支（显示 remote 名和从 URL 解析出的 `owner/repo`，不自动 fetch），也可点“指定新分支名称…”输入自定义名称或选择“自动命名”；非法/已存在的本地分支名会在面板内提示。发送时主进程基于所选基础分支执行 `git worktree add -b <新分支>`，工作树位于仓库内的 `.agents/worktrees/<分支名>`（由自忽略 `.gitignore` 排除，不污染原仓库），新会话的 cwd 为该工作树且原仓库仍停留在原分支；未指定名称时自动分支为 `oh-my-cc-<会话 ID 前 8 位>-<4 位随机十六进制>`。未勾选时按原行为在当前工作区、当前分支直接创建会话。
- **左侧会话按工作区分组**：搜索框下方有“工作区”标题，下面按工作区展示会话分组。同一工作区只显示一个分组，即使会话的 `cwd` 大小写或末尾斜杠不同（例如 `E:\Projects` 与 `e:\Projects`）。分组显示路径优先采用工作区设置中的规范拼写，组内会话按更新时间排序。
- **工作区可折叠**：点击工作区标题可折叠/展开组内会话；展开时文件夹图标为打开状态（主题强调色），折叠时为关闭状态。折叠状态保存在本地 `localStorage`，renderer 重载后保持；选中某会话或新会话落到某工作区时会自动展开该工作区。
- **DSH 风格会话搜索**：工作区标题右侧的放大镜按钮点击后，整行标题替换为自动聚焦的搜索输入框（占位“搜索会话名称”），输入会即时按标题/工作区路径过滤会话；按 `Esc` 或点击输入框右侧的 × 会清空搜索并收起到标题行。输入框为空时失焦会自动收起；输入框仍有字符时失焦会保留搜索框、查询和筛选结果，不会自动收起或清空。
- **左侧会话状态指示**：会话前的小圆点区分已读/未读——灰色为已读，绿色为运行完成后未读；运行中（含等待审批）显示旋转的加载图标。后台会话完成时变绿；选中该会话，或在它作为当前会话时回到窗口，会自动标记为已读。未读状态保存在本地 `localStorage`，重载/重启后保持。
- **会话元数据以本机 Claude Code 为准**：自定义标题、归档标记来自 SDK 的会话记录；所选模型（`requestedModel`）与权限模式读取本机 Claude Code 转录里每条 assistant / 用户消息记录的最近值（SDK 暂未通过会话信息 API 暴露这两个字段）。在终端里改名、归档或切换模型后，应用重新读取会话列表即可显示原生值。应用自己的 `sessions.json` 只保留尚未被 Claude Code 记录的临时选择（刚选好模型/模式但还没发消息）、未开始会话的草稿标题和兜底值。费用功能已移除，不再展示或保存费用。
- **设置（左侧一级菜单）**：设置弹窗改为左侧导航 + 右侧内容的布局，一级菜单为“本机设置”和“归档管理”。
  - **本机设置**：保留 Claude Code 可执行文件、版本、手动路径、权限开关和关于信息。
  - **归档管理**：展示已归档会话列表（标题、所属工作区、归档时间），每项提供“还原”和“删除”。还原会取消归档并回到左侧工作区（必要时自动展开所在工作区）；删除沿用物理删除流程并二次确认，不可撤销。归档后的会话只在这里显示，不再出现在左侧工作区；侧栏底部原来的“已归档”入口已移除。
- **Git 分支显示**：主会话标题栏和左侧会话项只在工作目录确实位于 Git 工作树、且 HEAD 指向有效命名分支时显示分支。左侧会话项的更新时间（或运行/审批/出错状态）在标题行右对齐，分支图标与名称显示在标题下方左对齐。非 Git 目录和 detached HEAD 不显示；不信任 SDK 元数据里的 `HEAD` 占位值。
- **新建会话**：选择文件夹、权限模式、模型（可跟随本机配置，或从本机枚举中选择）；启动后仍可在输入框下方切换模型。
- **新建会话的工作区下拉**：点击文件夹按钮不再直接弹出目录选择器，而是打开类似 DSH 的工作区菜单：可搜索并切换本机 Claude Code 会话记录里的项目目录（以及当前选择的目录）。最后一项“添加工作区…”会打开目录选择器并设为当前会话目录；产生 Claude 会话后该目录会随会话记录保留，尚未使用的空目录不会持久保存。
- **本机模型枚举选择**：新建会话和会话输入区都从本机 Claude Code 的 `supportedModels()` 读取模型列表（按工作目录查询并缓存），不硬编码模型名。即使历史会话尚未启动 runtime，也可以打开模型菜单选择；选择会持久化为 `requestedModel`，新建会话传给 SDK，已有会话通过 `setModel()` 生效。
- **推理等级**：模型菜单底部固定显示“推理等级”区，是一个从左到右的滑块，刻度直接使用本机 Claude Code 对当前模型返回的 `supportedEffortLevels` 英文枚举值（本机为 `low / medium / high / xhigh / max`），不再翻译成中文；刻度下方的蓝条和圆点表示当前档位。滑块起点取本机 Claude Code 的默认生效等级（`getSettings().applied.effort`，新建会话由 `getDefaultEffort` IPC 读取），拖动/点击/键盘方向键会即时切换并持久化为 `requestedEffort`：新建会话通过 SDK 的 `effort` 选项传入，续聊通过 `applyFlagSettings({ effortLevel })` 生效，切换模型后会自动重新应用；实际生效等级读取自 `getSettings().applied.effort`（含模型默认与钳制），并显示在模型按钮上的等级徽标里（如 `deepseek-v4-1-flash-261214 · max`）。菜单打开时无需滚动即可看到滑块。
- **上传附件**：新建会话和续聊输入框右下角都有回形针按钮，可一次选择多个文件；也可只发附件（自动补一句“请查看以下附件。”）。待发送区域的图片显示无文字的方形缩略图，不展示文件名和大小，点击缩略图在灯箱中查看原图，点击右上角 × 移除；其他附件仍显示文件名、类型和大小。已发送的用户消息里，图片同样显示缩略图并可点击查看原图（优先读取本机原路径的完整分辨率，原文件不可读时回落到缩略图），非图片附件显示文件标签。图片（PNG/JPG/GIF/WebP，≤ 20 MB）作为原生图片内容发送，PDF（≤ 32 MB）作为原生文档内容发送，UTF-8 文本/代码（≤ 256 KB）内联并带文件名标记；其他二进制或过大的文本以本机路径提示由 Claude 用工具读取。事件缓存保存图片的小尺寸缩略图 data URL 与原图本地路径（供历史缩略图与预览）、以及文件名/类型/大小等元数据，不复制原图文件；缺少缓存时会从 Claude Code 转录重建附件列表。
- **输入框 @ 与 / 补全**：在新建会话和续聊输入框输入 `@` 会弹出 `@file` 建议，范围参考 DSH 的本地文件引用实现：以**当前会话工作目录**为根递归扫描文件系统（不使用 `git ls-files`，`.gitignore` 不会缩小范围），排除 `.git`、`node_modules`、`dist`、`build`、`out`、`coverage`、`target`、`.next`、`.nuxt`、`.turbo`、`.venv`、`__pycache__`、`.pytest_cache`、`.mypy_cache`、`.gradle` 等目录；默认隐藏以 `.` 开头的路径，只有查询以 `.` 开头或包含 `/.` 时才出现（例如 `@.env`、`@.tmp/`）。空的 `@` 及包含 `/` 的查询会列出对应目录的实时内容（目录优先），裸查询则在有界索引上做模糊排序，单次最多返回 20 个文件或目录候选。选择目录会插入尾斜杠并保持菜单打开以便继续下钻，选择文件完成 mention；含空格的路径使用 CLI 兼容的 `@"path with space"`，普通路径插入 `@path`，发送后由本机 Claude Code 自动展开被引用文件的内容。输入以 `/` 开头会弹出本机 Claude Code `supportedCommands()` 返回的斜杠命令列表（含参数提示和描述，支持内置/插件/技能/自定义命令及别名筛选）；选中后按 `Enter` 发送，由 CLI 执行，`/context`、`/usage` 等输出会显示在会话时间线里。`Esc` 关闭菜单。
- **会话时间线**：用户消息（可带附件标签）、流式正文、可折叠思考过程、工具调用卡片（读/写/命令/搜索等）、ANSI 终端输出、错误、本轮耗时。发送消息后到首个可见内容（思考或正文）到达前，立即显示“正在思考”占位（星芒呼吸 + 三点波浪，支持 `prefers-reduced-motion`），随后由真实思考块/正文无缝替换；前台工具执行和等待审批期间不显示该占位。思考过程标题与其下方的工具调用卡片左对齐，避免工具卡片比思考过程标题更靠左；助手消息、结果行等保持原来的位置。支持 Markdown、GFM 表格和 Shiki 代码高亮。
- **五种权限模式**：手动批准、接受编辑、计划模式、自动、绕过权限。菜单样式和说明对齐官方；`Shift+Tab` 循环切换；模式由 SDK 真实执行。
  - 新建会话的默认权限取本机 Claude Code 配置：通过 SDK 的设置解析读取 `user / project / local` 合并后的 `permissions.defaultMode`（按官方规则过滤仓库级提权项），没有配置时回落到“手动批准”。用户手动选择后以选择为准；新建会话时若未显式选择，主进程会再解析一次，避免首屏尚未取到默认值时的竞态。
  - “绕过权限”是否可用由本机 Claude Code 配置决定：`skipDangerousModePermissionPrompt` 记录用户是否已确认绕过权限，`permissions.disableBypassPermissionsMode: disable` 表示彻底禁用。应用不再自己保存“允许选择绕过权限”开关；在权限菜单确认会写入 `skipDangerousModePermissionPrompt`，设置 → 本机设置 → 权限 的复选框也会读/写同一字段。
  - 如果本机 Claude Code 默认就是 `bypassPermissions`，但尚未确认绕过权限，新会话会回落到“手动批准”并提示原因。若本机 Claude 配置显式为 `dontAsk`，新会话仍按 `dontAsk` 使用，设置页的触发按钮显示为“仅预批准”，但默认权限菜单只列出会话支持的五个模式，选择其他模式并保存即可覆盖。
  - 设置 → 本机设置 → 权限 下有“默认会话权限”卡片菜单（五个模式：`default`、`acceptEdits`、`plan`、`auto`、`bypassPermissions`，每项带图标与说明）和“保存默认权限”按钮：菜单从触发器下方向下浮出、只遮挡下方文字，不改变后续内容的排版，也不遮挡上方设置；必要时设置内容会按需小幅滚动以完整显示菜单。保存时原子写入本机 Claude Code 用户设置（默认 `~/.claude/settings.json`，尊重 `CLAUDE_CONFIG_DIR`）的 `permissions.defaultMode`，保留文件中其他键，设置文件损坏时拒绝覆盖；未确认绕过权限前不能保存 `bypassPermissions`。主进程监听该设置文件并广播变化，外部修改后设置页、新建会话页默认值和主进程默认权限缓存会同步刷新。
  - 模型未声明支持自动模式、或本机 Claude 设置 `disableAutoMode: disable` 时，菜单中的“自动”置灰并说明原因；后端拒绝切换时会提示错误。
- **权限审批**：`canUseTool` 请求渲染为卡片。Bash 显示命令、工作目录和涉及路径；Edit/Write 显示 diff 预览；支持“允许一次 / 始终允许 / 拒绝”。待审批请求不会超时自动允许，renderer 刷新后仍可从 Host 恢复。计划请求（`ExitPlanMode`）渲染为计划卡。
- **运行控制**：停止按钮走 SDK `interrupt()`；运行中可继续输入纠正指令；侧栏和标题栏显示运行中、等待审批、出错等状态。
- **变更审查**：从本会话成功的 Edit/Write 工具调用生成变更列表和 diff 抽屉（当前为工具记录推导，不是 `git diff`）。
- **会话持久化与恢复**：自己维护归一化事件的 JSONL 日志；恢复对话使用 SDK session id / `resume`。也会列出本机 Claude Code 已有、且项目目录仍存在的会话；首次打开时通过 SDK 导入历史消息。
- **本地设置与诊断**：可执行文件路径、版本、MCP 连接数、模型；设置里可手动填写 `claude.exe` 路径。设置 → 本机设置 → 关于 显示当前连接的 Claude Code CLI 版本号（如 `2.1.353`）、安装方式（官方原生 / npm 全局 / WinGet）和更新状态；客户端启动时会自动向 npm registry 的 `@anthropic-ai/claude-code/latest` 检查是否有新版本，并提供“检查更新”按钮，**仅当有更新版本时显示“更新”按钮**。更新会按安装方式选择命令：WinGet 安装运行 `winget upgrade --id Anthropic.ClaudeCode --exact --accept-source-agreements --accept-package-agreements --disable-interactivity`；官方原生、npm 全局或其他路径运行本机 CLI 的 `claude update`。更新输出会显示在关于页并重新解析版本/路径；检查失败（如网络不可用）只显示错误，不影响正常使用。
- **本机 Claude Code 配置为单一来源**：除手动 `claude.exe` 路径外，客户端不再自行维护可被 Claude Code 决定的配置。
  - 默认模型与实际生效 effort 取 SDK `getSettings().applied`；模型范围/顺序/名称/禁用项取 `availableModels`、`deniedModels`、`enforceAvailableModels`、`modelPicker`、`modelOverrides`；effort 可选级别按 `maxEffortLevel` 与 `modelSettings.<model>.maxEffortLevel` 收窄并钳制；`disableAutoMode` 决定自动模式是否可用。
  - 工作树默认基础分支取 `worktree.baseRef`（`fresh` 优先 origin 的 main/master，`head` 用当前分支/HEAD）；创建时应用 `worktree.symlinkDirectories`（目录 junction/symlink）和 `worktree.sparsePaths`（git sparse-checkout）。
  - `@` 文件引用按 `respectGitignore` 过滤（默认 true，遵循 `.gitignore`），配置 `fileSuggestion: { type: 'command' }` 时用该命令输出替代内置候选；`fileSuggestion` 失败时回退内置扫描。
  - 工作区列表与新建会话的默认目录来自本机 Claude Code 会话记录里的 cwd，不再在 `settings.json` 保存 `workspaces / lastFolder`；手动选择但尚未产生 Claude 会话的空目录不会被持久记住。
  - 渲染界面按 Claude `theme` 切换浅色/深色（`auto` 跟随系统），设置 → 本机设置 → 外观 提供 DSH 风格的三张选项卡片（浅色 / 深色 / 跟随系统）：选择会原子写入本机 Claude 用户设置的 `theme`（`light`/`dark`/`auto`）并立即刷新界面，外部修改该文件也会通过监听同步到选中状态与界面。按 `prefersReducedMotion` 关闭动效；`outputStyle`、`language`、`alwaysThinkingEnabled`、`fastMode` 由 Claude Code 运行时直接读取生效，客户端不再覆盖或另存。
- **主进程日志**：`<数据目录>/logs/main-YYYY-MM-DD.log` 分 `error / warn / info / debug` 四级，默认只写 `info` 及以上；`OH_MY_CC_DEBUG=1`（或 `logger.setLevel('debug')`）时额外写入 `debug`：Claude Code stderr、未处理的 SDK 消息类型、SDK 查询/模型列表读取失败、Git 分支与工作区探测及非超时失败、SSH 命令请求/目录列表等调试细节。`info` 记录：
  - 启动环境（版本、数据目录重定位与迁移的复制/跳过/失败清单、`OH_MY_CC_*` 变量是否生效）、窗口创建与就绪耗时、second-instance、单实例锁退出；
  - 主进程 `uncaughtException` / `unhandledRejection`、渲染进程未捕获异常与未处理 rejection（`[renderer]`）、`render-process-gone`、`unresponsive`、`child-process-gone`、页面加载/预加载失败、IPC handler 异常（通道名、清洗后的错误）与超过 2 秒的慢 IPC 警告；
  - 设置变更（`claudeExecutablePath` 等、本机 Claude 的 `skipDangerousModePermissionPrompt` / `permissions.defaultMode`）、`settings.json` / `sessions.json` 读取失败与 `.bak` 回退、写入/备份/原子 rename 失败、事件缓存读写失败；
  - Claude Code 可执行文件解析（路径、版本、`--version` 读取失败、`OH_MY_CC_CLAUDE_EXE` / 设置覆盖来源、无可用候选）、`safeStorage` 可用性（不可用或加密失败时 warn，提示 base64 回落）、运行时版本与 `--version` 不一致；
  - 会话生命周期（创建、恢复时 `resume: true`、重命名、归档、删除均带 ID 短码/cwd/模型/权限模式）、Claude Code 进程启动与 PID、退出码/信号、运行时长与异常退出、SDK 初始化、每轮开始与完成（耗时、isError、numTurns、token 用量汇总、首字 TTFT）、中断、停止后台任务、权限请求与决定（工具名、allow/allow_always/deny、等待时长）、短命查询失败/超时；
  - 会话列表刷新、模型/斜杠命令目录读取、转录导入耗时；
  - SSH 主机增删改、config 导入数量、连接/认证失败、断开、exec 退出码/耗时/超时、SFTP 失败、隧道端口冲突/断开、终端退出原因、集群汇总、凭据解密失败；Git 工作树创建失败、git 超时。
  单日文件超过 5 MB 自动轮转，启动和跨天时清理超过 30 天的旧日志；字段与文本会脱敏密码、口令、token、Bearer/API key 等，不记录消息正文、工具输入输出和附件内容。设置 → 本机设置提供“打开日志目录”按钮。
- **SSH 工作台**（参考 DSH 插件 `@linxin666/dsh-ssh`）：左侧“新建会话”下方、“工作区”标题行上方的 **SSH** 入口打开独立工作台，包含「主机 / 终端 / 文件传输 / 隧道 / 集群」五个页签。主机页支持手动添加、编辑、删除、连接测试和从 `~/.ssh/config` 导入（HostName/User/Port/IdentityFile，跳过通配符与 Match）；支持私钥文件（可带口令）、密码与 SSH Agent 认证，密码/口令经 Electron `safeStorage` 加密保存在本机应用数据的 `ssh-hosts.json`，摘要接口不返回凭据。终端页基于 `ssh2` 与 xterm.js，多标签各自持有 PTY，可切换和关闭；文件传输页经 SFTP 浏览远程目录、上传本机多文件、下载远程文件；隧道页创建仅监听 `127.0.0.1` 的本地端口转发并列出/停止；集群页可勾选多台主机并发执行同一命令并分别显示退出码、stdout、stderr 与耗时（最大并发 8）。SSH 功能只用于远程运维终端/文件/隧道，不改变本机 Claude Code 的会话与模型运行位置。
- **Windows 通知**：窗口不在前台时，等待审批、完成或出错会尝试发系统通知。

## 第一版刻意没做的

- 本机集成终端、内置文件编辑器、内置浏览器/预览、dev server 管理（使用外部工具打开目录/文件）；SSH 工作台提供远程终端与文件传输。
- diff 行内评论、`/code-review` 专用卡片、PR/CI 监控、自动修复。
- 分屏、多窗口、面板自由拖拽/弹出。
- Chat/Cowork 页签、云会话、WSL、账号登录、定时任务、语音通话、侧边聊天、提示词建议、插件/MCP/skills 管理界面。运行时能力仍然继承本机配置。SSH 工作台目前未包含 DSH 插件的“多设备远程项目聚合”和受管密钥库。
- 安装包/自动更新（当前用 `pnpm build && pnpm start` 运行）。
- 尚未完成：图片粘贴/拖拽附件（目前通过附件按钮选择文件）。斜杠命令与 `@` 文件引用均支持直接输入或使用补全菜单。

## 结构

```text
src/
  main/                 Electron 主进程 = 本地 Host
    index.ts            窗口、IPC、通知、单实例
    host/
      claude.ts         原生 claude.exe 探测与版本
      store.ts          设置、会话元数据、事件 JSONL
      SessionRuntime.ts 单会话 SDK query、流式草稿、权限 promise、打断
      SessionManager.ts 会话列表、事件归一化、持久化、恢复、模式/模型
  preload/index.ts      contextBridge 暴露最小 API
  shared/               IPC 类型、事件类型、五种模式与中文文案
  renderer/             React 界面
resources/              应用图标（三色几何星芒）：icon.png / icon.ico
scripts/
  sdk-spike.mjs         Step 0：SDK 原始事件/权限/长连接验证
  host-smoke.ts         Host 级冒烟（真实模型调用）
  ui-smoke.mjs          通过本应用自己的 CDP 端口驱动真实界面
  interrupt-smoke.mjs   审批→运行→停止的界面冒烟
  cdp-eval.mjs          调试辅助：在 renderer 里执行表达式
```

数据位置：

- 应用设置、未发送的模型/权限选择与兜底元数据、界面事件缓存：Electron `userData`，默认 `%APPDATA%\oh-my-cc`。启动前设置 `OH_MY_CC_DATA_DIR` 会把整个 `userData`（含 `Local Storage`、缓存与单实例锁作用域）重定位到该绝对路径；目标目录是全新目录时会从默认位置自动复制设置、会话元数据、事件缓存、SSH 主机配置和 `Local Storage`（旧目录保留作备份），已有数据时不会覆盖。测试也用它指向临时目录做完整隔离。
- 主进程日志：`<数据目录>/logs/main-YYYY-MM-DD.log`（轮转文件为 `main-YYYY-MM-DD.N.log`），保留最近 30 天。
- Claude Code 自己的会话转录 `~/.claude/projects/`、归档记录与自定义标题：由 Claude Code 维护，也是这些元数据的权威来源（模型与权限模式从转录内部字段尽力读取）。

## 验证

```powershell
pnpm typecheck
pnpm test          # Node 内置测试运行器；纯函数与持久化/备份行为，不调用模型
pnpm build
pnpm smoke:host     # 会真实调用本机 Claude Code，产生模型用量，并在 .tmp 下建测试会话
```

UI 冒烟需要先构建，并让应用在隔离数据目录 + 本机调试端口下运行（只监听 `127.0.0.1`，测试专用，正常使用不要设置该变量）：

```powershell
$env:OH_MY_CC_REMOTE_DEBUG_PORT = '9223'
$env:OH_MY_CC_DATA_DIR = 'E:\Projects\oh-my-cc\.tmp\ui-smoke-data'
pnpm exec electron .
# 另一个终端：
pnpm smoke:ui
pnpm smoke:interrupt
pnpm smoke:delete
pnpm smoke:delete:ui
pnpm smoke:model:ui
pnpm smoke:workspace:ui
pnpm smoke:sidebar:ui
pnpm smoke:sidebar:collapse
pnpm smoke:sidebar:read
pnpm smoke:settings:archive
pnpm smoke:meta:native   # 用旧 sessions.json 的隔离副本验证迁移、原生元数据读取与费用清理
pnpm smoke:meta:sync     # 需 .tmp/native-sync-cwd 隔离工作区；先跑 NATIVE_TEST_PHASE=sync，重启后再跑 pending
```

## 环境变量

支持的键名和说明见 [`.env.example`](.env.example)。该文件只有键名与注释，不含真实值；`.env` 和 `.env.*` 已被 `.gitignore` 忽略。应用直接从进程环境读取变量，不会自动加载 `.env`，需要时请通过 shell 或启动脚本注入。

| 变量 | 用途 |
|---|---|
| `OH_MY_CC_CLAUDE_EXE` | 显式指定原生 `claude.exe` |
| `OH_MY_CC_DATA_DIR` | 启动前设置，把整个 Electron `userData` 重定位到该绝对路径（支持首次自动迁移；测试也用它隔离） |
| `OH_MY_CC_DEBUG` | 输出 Host/SDK stderr 调试信息 |
| `OH_MY_CC_REMOTE_DEBUG_PORT` | 仅本机 UI 测试：打开 Electron CDP 端口 |
| `OH_MY_CC_DEVTOOLS` | 开发时打开 DevTools |

## 后续优先级

1. 输入体验：图片粘贴/拖拽附件。
2. 把变更面板升级为真实 `git diff`（非 git 目录再退回工具记录）。
3. 完善重命名/归档的界面冒烟与设置路径校验。
4. `electron-builder` 打包安装程序（原生二进制用 `asarUnpack`/`extraResources`，不要放进 asar）。
5. 再根据实际使用决定是否加回集成终端等被砍掉的能力。
