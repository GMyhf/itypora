# iTypora

Electron + TypeScript + Milkdown Crepe 实现的类 Typora 所见即所得 Markdown 编辑器，支持 macOS（Apple 芯片）和 Windows（x64）。

下载：[GitHub Releases](https://github.com/GMyhf/itypora/releases)（macOS 用 `.dmg`，Windows 用 `-x64-setup.exe`）。

## 命令
- `npm install`
- `npm start` 构建并启动
- `npm run dist` 打包 macOS dmg（未签名，首次打开见下方“打包与分发”），打包后自动检查 KaTeX 字体是否齐全（也可单独运行 `npm run check:fonts`）
- `npm run dist:win` 打包 Windows 安装包（NSIS，x64），需在 Windows 上运行；打包后同样检查 KaTeX 字体
- `npm test` 单元测试；`npm run test:smoke -- <临时目录>` Electron 冒烟测试（`tests/smoke.mjs`、`tests/smoke-features.mjs`、`tests/smoke-docs.mjs`、`tests/smoke-history.mjs`、`tests/smoke-files.mjs`，自动在该目录生成测试文档；需要 xvfb 或真实显示器）

## 打包与分发
- **发布 Windows 版时，除 `.exe` 外还要把 `release/` 里的 `.exe.blockmap` 和 `latest.yml` 一起传到 GitHub release**，否则应用内更新找不到新版本或只能整包下载。
- `npm run dist` 在 `release/` 下生成 arm64 的 `.app` 和 dmg（约 106 MB，Electron 框架本身占大头）。终端命令不走系统代理，下载 dmg 工具失败时先 `export HTTPS_PROXY=...`。
- 未购买 Apple Developer 证书（99 美元/年），应用**未签名、未公证**，决定如下：
  - **只在自己的 Mac 上用**：不需要证书。本机打包的应用没有隔离标记，把 `release/mac-arm64/iTypora.app` 拷到 `/Applications` 即可正常打开。
  - **发给同学或学生**：对方首次打开需右键 → 打开；部分新版 macOS 还要到“系统设置 → 隐私与安全性”点“仍要打开”。人少时把这个步骤告诉对方即可，不必花钱。
  - **提示“已损坏，无法打开”**：从浏览器下载的安装包带有隔离标记，Apple 芯片和较新的 macOS 会直接这样拦截未公证的应用，而且“隐私与安全性”里**没有**“仍要打开”按钮。应用并没有坏，把它拖进“应用程序”后在终端执行一次 `xattr -cr /Applications/iTypora.app` 即可（提示权限不足时前面加 `sudo`）。升级时拖入新版选择“替换”，设置与会话存在独立目录里，不会丢。
  - **公开发布**时再考虑办证书：加入 Apple Developer Program，创建 Developer ID Application 证书，并在 `build.mac` 里开启 `notarize`，配置 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。
- Windows：`npm run dist:win` 在 `release/` 下生成 `iTypora-<版本>-x64-setup.exe`。安装包按用户安装、不需要管理员权限，可选择安装目录。在 Linux 上交叉打包 NSIS 需要 wine，所以直接在 Windows 机器上打包。
  - 安装包**未签名**，下载后运行时 SmartScreen 会提示“Windows 已保护你的电脑”，点“更多信息 → 仍要运行”即可。
  - 国内网络下打包前设置镜像：`set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 和 `set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。
  - 锁文件在 macOS/Linux 上生成时可能缺少 `lightningcss-win32-x64-msvc`，构建报找不到该模块时执行 `npm install --no-save lightningcss-win32-x64-msvc`（版本与 `lightningcss` 一致）。

## 安装排错
- 安装时报 `Electron failed to install correctly` / `fetch failed`：说明从 GitHub 下载 Electron 二进制失败。请用镜像环境变量重装：`rm -rf node_modules/electron && ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install`（`.npmrc` 中的 `electron_mirror` 在较新的 npm 下会提示 Unknown config，后续版本可能失效）。也可设置代理（如 `export HTTPS_PROXY=http://127.0.0.1:7890`），或手动执行 `node node_modules/electron/install.js`。
- `npm warn allow-scripts`（`electron-winstaller`、`fsevents`）可忽略，不影响 macOS 开发与运行。
- 建议使用 Node LTS（20/22）；过新的 Node 版本可能出现兼容问题。

## 结构
- `src/main/` 主进程：窗口与多文档状态、菜单、文件读写/监视、图片落盘、导出、设置、会话与最近文件（`session.ts`）、查找与模糊匹配（`textsearch.ts`，渲染进程也复用）、幻灯片分页（`slides.ts`）、原子写入（`atomic.ts`）、编码识别（`encoding.ts`）、Front Matter 拆分（`frontmatter.ts`，两边共用）、最小改动保存（`preserve.ts`，渲染进程使用）、历史版本（`history.ts`）、逐行比较（`linediff.ts`，渲染进程使用）、图片引用判断（`imageclean.ts`）、提示块（`callout.ts`，两边共用）、内置 Word 导出（`docx.ts`）、公众号格式（`wechat.ts`）、公式/图表截图（`raster.ts`）、检查更新（`updater.ts`、`version.ts`）
- `src/renderer/` 渲染进程：编辑器封装 `editor.ts`、ProseMirror 插件 `plugins.ts`（查找/专注/粘贴图片/提示块）、标题折叠 `fold.ts`、历史版本面板 `history.ts`、图片清理面板 `imageclean.ts`、快速打开 `palette.ts`、Mermaid `mermaid.ts`、演示 `presenter.ts`、图片放大 `lightbox.ts`、侧边栏、主题
- 主题：`themes/themes.css` 覆盖 Crepe CSS 变量，`themes/typora.css` 是对照 Typora 自带 Github 主题的“Typora”主题（浅色默认）；自定义主题放应用数据目录下的 `themes/*.css`（macOS 为 `~/Library/Application Support/iTypora/themes/`，Windows 为 `%APPDATA%\iTypora\themes\`）

## 行为约定
- 外观贴近 Typora：默认浅色主题为“Typora”（Open Sans 字体、Github 主题的标题/表格/引用/代码样式，表格列宽按内容分配，嵌套列表符号依次为实心圆、空心圆、方块）；“跟随系统”在 Typora 与夜间主题间切换。代码块用 CodeMirror 经典配色（深色主题用 One Dark 配色）
- 正文宽度：偏好设置里设为 0 时随窗口变宽（860/1024/1200px，同 Typora），也可填固定宽度
- 缩放：视图 → 实际大小 / 放大 / 缩小（⇧⌘0 / ⇧⌘= / ⇧⌘-，Windows 为 Ctrl），每次 10%，范围 50%–200%，会记住并应用到所有窗口
- macOS 窗口顶部居中显示文件名（未保存时带“已编辑”标记）
- 大纲是可折叠的树，默认折叠，随滚动加粗当前章节；折叠时高亮最近的可见上级
- 字数统计口径与 Typora 一致：中文按字计，英文单词与数字分别计词
- 保存采用原子写入（先写临时文件再改名覆盖），写到一半出错时原文件不受影响；设置、会话、恢复文件同样如此
- 保存时只改动编辑过的部分：编辑器导出 Markdown 会规整写法（`*` 列表变 `-`、表格分隔行、转义、CRLF 等），保存时与载入时的原文比对，没碰过的段落保留原样，避免 git diff 一大片（`src/main/preserve.ts`）
- 文件编码：自动识别 UTF-8、UTF-16（带 BOM）、GBK/GB18030、Big5，保存时按原编码写回（Big5 装不下的字符改用 UTF-8），状态栏显示编码。编码无法识别的文件不会自动保存，手动保存时询问另存还是覆盖
  - 很短的文件可能认错：点状态栏的编码（或 文件 → 文件编码…）选“用其他编码重新打开”，选择会记住；编辑过的短文件如果下次会被认错，也会自动记住正确的编码
  - 同一菜单里可“转换为 UTF-8”，转换前的原文件留在历史版本里
- 清理未使用的图片（文件 → 清理未使用的图片…）：列出 `<文档名>.assets/` 里没有被引用的图片，勾选后移到废纸篓，可撤销。会检查当前文档、打开着的文档和所在文件夹（侧边栏打开的文件夹包含它时用后者）里的全部文档，文件名只要出现过就算用到；只有历史版本用到的会列出来但默认不选。放在别的文件夹里的文档不检查
- 外部修改：写盘前先核对磁盘内容，文件被其他程序改过就询问“重新载入 / 保留我的版本”，询问期间不会自动保存
- 历史版本（文件 → 历史版本…，⇧⌘H）：每次覆盖文件前把旧内容原样留底，可逐行比较、恢复或另存副本；恢复前的内容也会留底，恢复错了能换回来
  - 留哪些：打开时的原稿、手动保存的每一版、被外部程序覆盖的版本一定留；连续的自动保存约 5 分钟留一版，停笔超过 5 分钟后再编辑，也会留下停笔时的版本
  - 留多久：一天内全留，一周内每小时一版，更早每天一版，最长 180 天，每个文件最多 200 版；超过 20 MB 的文件不留
  - 存在应用数据目录的 `history/` 下（不加密），不在文档旁边放文件；在应用里改名后历史跟着走，用其他程序改名则对不上。只留文字，不含图片。偏好设置可关闭，面板里可清空单个文件的历史
- 标题折叠：鼠标移到标题上，点右端箭头收起或展开这一节；视图菜单有“折叠/展开当前章节”（⌥⌘[）、“全部折叠”、“全部展开”（⌥⌘]）。只影响显示，不改文件，导出也不受影响；查找、大纲跳转或光标进入折叠的内容时自动展开。每个文件的折叠状态会记住，标题改名后对应的那一节恢复为展开
- Front Matter：文首 `---` 包住的 YAML（第一行须是 `键: 值`）在编辑器里单独成块，可直接编辑，删空后再按退格即去掉；把别的块拖到它上面时会自动移回文首；导出 HTML/PDF/内置 Word/公众号时不输出
- 脚注与任务列表：`[^1]` 在 HTML/PDF 里输出到文末并互相链接，内置 Word 导出为原生脚注，公众号列在文末“注释”；`- [ ]` / `- [x]` 导出为复选框
- 关闭窗口或退出时，已有路径且开启自动保存的文档直接静默保存（最多等 3 秒），未命名或保存失败才询问；退出被“是否保存”打断后会继续退出
- 图片保存到 `<文档名>.assets/`，Markdown 中用相对路径；未命名文档的图片先放临时目录，首次保存时迁移
- 已有路径的文档停止输入 2 秒自动保存；未命名文档每 3 秒写恢复文件，崩溃后下次启动提示恢复
- 导出 HTML/PDF 用 markdown-it + KaTeX 渲染（支持 `$..$`、`\(..\)`、`$$..$$` 公式）；PDF 带书签导航（Typora 的左侧导航），HTML 带左侧目录
- PDF 页眉页脚可用 `{title}` `{date}` `{page}` `{total}`，用 `|` 分成左/中/右三栏（如 `{title} | | 第 {page} 页`）；页脚里写了 `{page}` 就不再自动追加页码
- Mermaid：```` ```mermaid ```` 代码块在编辑器中显示图表预览（mermaid 按需加载）；导出 HTML/PDF 时由渲染进程预先画成 SVG 嵌入；Word（内置导出）与公众号复制再截成 PNG，pandoc 方式的 Word 导出保留代码块
- 演示模式（视图 → 演示，F5）：兼容 Marp 写法，开头 Front Matter 支持 `size: 16:9|4:3`、`paginate`、`header`、`footer`，独占一行且前面是空行的 `---` 分页；没有 `---` 时按一、二级标题分页。←/→、空格、PageUp/PageDown 翻页，单击下一页、右键上一页，Esc 退出；内容超出一页时自动缩小字号，鼠标闲置 2.5 秒隐藏
- 会话：记住窗口位置大小；启动时没有指定文件就重新打开上次退出时开着的文档（偏好设置可关）；每个文件记住阅读位置。存于 `userData/session.json`，与设置分开
- 查找：⌘G / ⇧⌘G 查找下一个/上一个；查找栏可切换区分大小写（Aa）、全词（ab|）、正则（.*，替换时支持 `$1`）；按文本块匹配，跨加粗/斜体等行内格式的词也能找到
- 快速打开（⌘P）：在侧边栏当前文件夹（递归）与最近打开的文件中模糊匹配文件名，↑/↓ 选择、回车打开
- 文件夹内搜索（⇧⌘F，或侧边栏“搜索”页）：逐行列出命中，点击打开文件并高亮该词；与查找栏共用大小写/全词/正则选项
- 自动保存开启时，窗口失去焦点（切到其他应用）也会立即保存；状态栏显示最近保存时间
- 只读模式（视图 → 只读模式，⌥⌘R）：可阅读、选择、复制、查找，不能修改；状态栏显示“只读”
- 图片放大：双击图片（只读时单击，或右键“查看大图”）全屏查看；滚轮/+/- 缩放，拖动平移，0 适应窗口，Esc 关闭
- 提示块：GitHub 写法 `> [!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]`，编辑器里按类型着色，导出 HTML/PDF/Word/公众号带标题；段落 → 提示块 可插入。编辑器导出时会把标记转义成 `\[!NOTE]`，保存前自动还原
- 侧边栏文件操作可撤销：新建、重命名、移到废纸篓后底部出现“撤销”，也可在文件右键菜单或 编辑 → 撤销文件操作。删除前会在应用数据目录留一份备份（超过 200 MB 的不留，不可撤销），撤销时从备份拷回；备份在下次启动时清掉
- 导出 Word 默认用内置导出（`docx` 库，不需要 pandoc）：公式、Mermaid 图表、SVG/WebP 图片在隐藏窗口里截成 PNG 嵌入，`[TOC]` 生成 Word 目录（打开时 Word 会提示更新域）。偏好设置可改用 pandoc（公式为可编辑的 Word 公式，需 `brew install pandoc`）：读法已与编辑器对齐（列表可紧跟正文、裸网址成链接等），提示块带标题，`[TOC]` 生成目录，Mermaid 保留为代码块
- 复制为公众号格式（编辑 → 复制为公众号格式，⌥⇧⌘C）：生成全内联样式的 HTML 放进剪贴板，直接粘贴到公众号编辑器。公式、图表截成图片；外链改成上标编号并在文末列出“参考链接”；本地图片内嵌为 data URI，若公众号不显示，先“上传所有本地图片”到图床
- 检查更新：iTypora 菜单（Windows 为 帮助 菜单）→ 检查更新…，查询 GitHub Releases（GMyhf/itypora）上的最新版本。打包版每天自动检查一次，可在偏好设置关闭
  - Windows 安装版在应用里下载（electron-updater，通常只下载变化的部分，校验 SHA-512），可选“重启并安装”（先保存打开的文档，装好后自动重开）或退出时再装；失败时可改为下载安装包
  - macOS 上未签名的应用不能自我更新，打开 dmg 的下载链接
- 图床：偏好设置里可选 PicGo 应用（默认 `http://127.0.0.1:36677/upload`；PicGo 没运行时会自动启动）或自定义命令（命令末尾追加图片路径，取 stdout 中最后一个 URL，同 Typora）。粘贴/插入的图片始终先存本地；在图片上右键“上传图片到图床”上传单张并替换链接，或用“编辑 → 上传所有本地图片”批量上传
- Windows：只允许一个实例运行，双击 .md 会交给已运行的 iTypora 打开；偏好设置（Ctrl+,）和退出在“文件”菜单，检查更新和关于在“帮助”菜单；关闭最后一个窗口即退出程序，下次启动重新打开该文档；中文字体回落到微软雅黑
