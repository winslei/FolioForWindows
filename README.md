# Folio for Windows

Folio 是面向 Windows 11 x64 的本地 TXT、EPUB 阅读器。首版以 Folio for Mac 1.0.0 为功能基线。

## 使用

在 Windows 11 x64 上双击 `Folio-x64.exe` 即可运行，无需安装。首次启动会将运行组件解压到同级的 `Folio-runtime` 文件夹，后续启动会复用当前构建的缓存。请将程序放在当前用户可写的目录。退出 Folio 后可删除该文件夹，下一次启动会重新准备运行组件。书架和阅读进度仍保存在 `%LOCALAPPDATA%\Folio`。

从通知区域的 Folio 图标打开书架、目录或阅读设置。首次启动会显示书架，可用「导入书籍」批量选择文件，也可将文件拖进书架。选中一本书即可继续上次的阅读位置。

阅读窗默认置顶，整本连续滚动，顶部可拖动。方向键、Page Up 和 Page Down 可按屏移动。默认全局快捷键为 Ctrl+Alt+← 向前、Ctrl+Alt+→ 向后、Ctrl+Alt+X 显示或隐藏阅读窗。通过阅读设置可重新录制快捷键、调整排版、切换按章阅读，或开启定时翻页和无操作自动隐藏。

Windows 书架独立存放在 `%LOCALAPPDATA%\Folio`。书籍的原始副本、导入资源和阅读进度均保存在本机。Mac 书籍可用原始 TXT 或 EPUB 重新导入。

## 构建和测试

使用 Node.js 24 和 npm。Electron、TypeScript 和打包工具按项目锁文件安装。

```powershell
npm ci
npm test
npm start
```

在 Windows 11 x64 上运行以下命令生成未签名的单文件便携版。

```powershell
npm run dist
```

唯一交付文件为 `dist/Folio-x64.exe`。GitHub Actions 的 **Windows x64** 工作流会运行测试并上传这个文件。

## 发布

在项目根目录运行 `npm version <X.Y.Z> --no-git-tag-version`，同步更新 `package.json` 和 `package-lock.json`。提交后将版本变更推送或合并到 GitHub 默认分支。

默认分支首次包含 `package.json`，或其中的版本号发生变化时，工作流会在测试、打包和便携版检查全部通过后，为该提交创建 `vX.Y.Z` 标签，并自动发布附带 `Folio-x64.exe` 的 GitHub Release。

## 实机验收

在 Windows 11 x64 上双击便携版，验证首次启动创建同级缓存，退出后再次启动复用缓存。随后导入 UTF-8、UTF-16 和 GB18030 TXT，以及带图片、样式和目录锚点的 EPUB。断网确认仍可阅读。对照 Mac 版验证整本连续滚动、按章翻页、目录跳转、定时翻页、无操作隐藏和重启后恢复。

将阅读窗置于另一个普通窗口上方，降低背景不透明度，拖动并缩放窗口。验证文字保持清晰、底层窗口可见，拔掉外接屏后阅读窗仍可找回。在其他应用获得焦点时测试三组全局快捷键、长按和松键，以及有冲突时保留原组合键。

启动耗时记录在 `%LOCALAPPDATA%\Folio\startup-timing.json`，包含缓存命中、启动器耗时、首次解压页面就绪的耗时，以及 Electron 首次显示窗口的阶段时间。记录从启动器开始执行算起。文件每次启动会覆盖。
