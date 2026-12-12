# BetterNCM Fix

一个用于修复 BetterNCM 部分界面与插件管理问题的网易云音乐插件。

当前版本：**1.1.0**

## 修复内容

### 1. 关闭按键不在窗口内

修复 BetterNCM 导致网易云音乐关闭按键被挤出窗口，无法通过按键直接关闭软件的问题。

插件参考 Material You 主题的顶栏布局方式，通过 Grid / Flex 重新排版窗口控制区域，并在窗口尺寸或页面发生变化时重新应用布局，避免拉伸窗口后仍找不到关闭按键。

### 2. 卸载的插件在重载后重新出现

修复卸载插件后，BetterNCM 重载时卸载的插件仍然存在且能使用，需要重启网易云音乐才会消失的问题。

插件会在卸载 `.plugin` 安装包时进行删除结果验证，并清理同一插件的重复安装包，避免 BetterNCM 下次重载时从残留安装包重新解压、加载已卸载插件。

## 下载与安装

1. 前往 [Releases](https://github.com/asdfghjkl060723/BetterNCMFix/releases) 下载最新版本的 `BetterNCMFix-1.1.0.plugin`。
2. 在 BetterNCM 插件管理器中选择本地安装或导入插件，并选择下载的 `.plugin` 文件。
3. 安装后重载插件。若其他主题或插件也修改了顶栏，可重新加载插件或重启网易云音乐，让布局重新应用。

本插件声明 `require_restart: false`，正常情况下不需要为了安装本插件而重启整个网易云音乐。

## 兼容性

根据 `manifest.json` 中的声明：

| 项目 | 要求 |
| --- | --- |
| BetterNCM | `>=1.0.0` |
| 网易云音乐 | `>=2.10.0` |
| 网易云音乐 NCMv3 | 支持 |
| 插件类型 | `extension` |

不同主题对顶栏的修改方式可能不同。如果同时启用多个会重排顶栏的主题或插件，仍可能出现样式冲突。

## 注意事项

- 清理逻辑只针对 BetterNCM `plugins` 目录中的 `.plugin` 安装包，不会清理开发模式插件目录。
- 本插件不会替换 `msimg32.dll`，也不会修改 BetterNCM 数据目录的位置。
- 本插件与 **Chromatic Runtime Fix** 原生运行库补丁是两个独立项目。`plugins_runtime` 文件占用导致的原生层崩溃不能通过本 JS 插件解决。
- 如果卸载时文件被其他进程占用，请先关闭占用该插件的网易云进程，再检查残留安装包。

## 项目文件

```text
BetterNCMFix/
├── main.js               # 窗口布局修复与卸载清理逻辑
├── manifest.json         # BetterNCM 插件清单
├── window-controls.css   # 顶栏 Grid / Flex 布局样式
└── vendor/
    ├── fflate.js         # 读取插件 ZIP / manifest 所需依赖
    └── LICENSE           # fflate 许可证
```

## Release 文件校验

`BetterNCMFix-1.1.0.plugin`：

- 文件大小：`20066` 字节
- SHA256：`0ab6eaa7ca921f128d814b80964822d3c60cbd1183b1f3929cfe39e4b45627d6`

可以使用 PowerShell 核对下载文件：

```powershell
Get-FileHash ".\BetterNCMFix-1.1.0.plugin" -Algorithm SHA256
```

## 开源许可证

本项目采用 [GNU General Public License v3.0 or later](https://www.gnu.org/licenses/gpl-3.0.html)（`GPL-3.0-or-later`），与 BetterNCM 上游及顶栏布局参考主题保持一致。完整许可证文本见仓库根目录的 `LICENSE`。

在遵守许可证的前提下，你可以使用、研究、修改和再分发本项目；再分发修改版时，需要保留许可证与版权声明，并以相同许可证提供对应源代码。

`vendor/fflate.js` 是独立的第三方组件，继续遵循其 `vendor/LICENSE` 中的 MIT 许可证。

## 参考与第三方组件

- [BetterNCM / Chromatic](https://github.com/std-microblock/chromatic/tree/v2)
- [Material You Theme NCMv3](https://github.com/long45343/material-you-theme-NCMv3)：顶栏布局修复参考
- [fflate](https://github.com/101arrowz/fflate)：ZIP 读取支持，许可证见 `vendor/LICENSE`
