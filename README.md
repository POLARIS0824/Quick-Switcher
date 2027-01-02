# QuickSwitcher

**简体中文** | [English](README.en.md)

零依赖、轻量高效的 Chrome MV3 标签切换扩展。以键盘优先为核心，融合流畅的鼠标交互；按 `Alt+Q` 弹出最近使用标签的卡片面板（带页面实时缩略图），按住 `Alt` 连按 `Q` 跳选，松开 `Alt` 提交切换，也可直接点击卡片直达目标标签。鼠标悬停不会改变键盘选取，右键卡片可直接关闭对应标签。

本项目受 [Lumno](https://github.com/kubai087/lumno-extension) 启发：其 Alt+Q 标签切换器是本项目的直接来源——MRU tracker（`background/recent-tab-switcher.js`）为整体复制，keyup 观察器、缩略图截图管线、面板样式与主题嗅探等实现亦提取或参考自 Lumno 源码，并在其基础上做了键盘优先交互优化与轻量化简化。感谢 [kubai087](https://github.com/kubai087) 的开源工作。

## 安装

需要 Chrome 111 或更新版本。

1. 打开 `chrome://extensions`，开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本目录。
3. 可选：在 `chrome://extensions/shortcuts` 确认 `Alt+Q` 已绑定。

## 操作

| 操作 | 行为 |
|---|---|
| `Alt+Q` | 打开面板，高亮次近使用的标签 |
| 按住 `Alt` 连按 `Q`，或 `→` / `Tab` | 选中 +1（循环） |
| `←` / `Shift+Tab` | 选中 -1（循环） |
| `↑` / `↓` | 多行网格时按行上移 / 下移（居中对齐最近卡片，首尾行停止） |
| 松开 `Alt`，或 `Enter` | 切换到选中标签 |
| 鼠标点击卡片 | 直接切换到该标签（悬停不影响键盘选取） |
| 右键点击卡片 | 关闭该标签（面板保持打开，可连续清理） |
| `Delete` / `Backspace` | 关闭选中的标签（面板保持打开） |
| `Escape` | 关闭面板，不切换 |

关闭面板上误关的标签可用浏览器原生的 `Ctrl+Shift+T` 撤销；面板内清到只剩最后一张卡片后再关，面板会随之关闭。若在页面内面板中关闭当前所在标签，标签销毁会平滑延迟至退出面板时执行，保持连续清理不断流。

普通网页在页内显示面板，本扩展自身页面经 port 桥显示面板。`chrome://`、Web Store、浏览器默认新标签页、PDF 与尚未加载完成的页面等无法注入的场景下有两种可选方案（点击扩展图标设置）：默认 **弹窗面板** 将面板放在独立窗口，按 `Escape` 取消后回到原页面。**借用相邻标签** 会切到最近使用且能显示面板的标签，与 Lumno 的行为一致。弹窗不可用时先尝试借用标签，找不到宿主时直接切换。采用默认设置时，网页打开原生模态对话框或全屏视频也会走独立弹窗。

## 说明

- 快捷键运行时实读 `chrome.commands.getAll`，在 shortcuts 页改键后自动适应；若与 Lumno 共存，两者都注册 `Alt+Q` 会冲突，需改掉其中一个。
- 网站图标来自标签提供的内联图标或扩展的本地 `_favicon` 缓存。无痕标签只使用内联图标或占位图。可替换 `assets/placeholder.svg` 自定义占位图。
- 设置（点击扩展图标）：启用开关、特殊页面切换方案（弹窗面板 / 借用相邻标签）、面板卡片数量（5／7／10 张，超过 5 张自动换行居中排布）、面板主题（自动跟随页面 / 强制浅色 / 强制深色）、面板强调色（5 种预设，作用于卡片选中高亮）、缩略图缓存数量（12–36 张）与保留时长（2–12 小时）；偏好存 `chrome.storage.sync`，MRU 栈与按标签拆分的缩略图独立存 `chrome.storage.session`（支持配额超限自动 LRU 淘汰，无痕窗口仅在内存隔离追踪、不落盘），service worker 休眠后不丢。
- 可在设置中开关卡片关闭按钮（❌）；开启后悬停卡片显示，点击可关闭标签。
- 运行日志可在设置中复制或清空，最多保留 100 条，存于 `chrome.storage.local`。日志仅记录 hostname、必要 ID 和状态，不保留完整 URL 或页面标题；旧日志读取后也会脱敏。

## 开发

```bash
node --check background/main.js             # 检查此文件的语法，其他 js 文件可逐个检查
node --test test/*.test.js                  # 单元测试（node:test，无框架）
node scripts/benchmark.js                   # 对比性能基准（默认 886fe13 vs HEAD）
node scripts/benchmark.js --base <ref1> --head <ref2> [--json] [--browser]
# 覆盖：面板打开延迟、缩略图写入放大、宿主发现、getRecentTabs、switchToTab IPC、
# 缩略图采集队列合并/删除批处理、开前 DOM 扫描、面板消息 frame 定向、favicon 批量 IPC
```

目录结构：`shared/`（共享配置与快捷键解析核心）、`background/`（命令编排、会话协调器、分键存储、MRU tracker、截图管线）、`content/`（keyup 观察器、截图保护、面板）、`pages/`（设置页、切换器弹窗宿主、port 桥、引导页）、`assets/`（图标与占位图）、`scripts/`（对比性能基准脚本）、`test/`（单元测试）。

## 许可证

本项目采用 [GNU General Public License v3.0](LICENSE)（SPDX：`GPL-3.0-only`）。允许使用、修改和商用；分发本项目或其修改版时，须遵守 GPL v3，包括保留版权与许可证声明、说明修改，并按许可证要求提供对应源码。

Copyright (c) 2026 POLARIS0824（QuickSwitcher 原创代码与修改）。

本项目包含复制或改编自 [Lumno](https://github.com/kubai087/lumno-extension) 的代码，原作者为 [kubai087](https://github.com/kubai087)，上游采用 [GPL-3.0](https://github.com/kubai087/lumno-extension/blob/main/LICENSE)。相关代码的原作者权利予以保留；具体复用范围见本文开头的来源说明。
