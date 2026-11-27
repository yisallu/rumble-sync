# Rumble Sync

将显示器、应用窗口或 Chrome 视频中画面的运动节奏，实时映射为 Xbox 手柄的双马达震动。

支持 **Windows**（XInput）和 **Linux**（evdev `FF_RUMBLE`，含 xpadneo 蓝牙）。

v0.2 完全重写：亚像素光流 + 节奏锁定引擎，脉冲能踩在画面动作的节拍上；主进程震动看门狗保证任何异常下马达都会自动归零。

## 最简单的启动方式

### Windows

直接双击项目根目录中的 `双击启动-Rumble-Sync.cmd`。

启动器会自动完成以下操作:

- 如果程序已经运行,直接将窗口切到前台。
- 第一次运行缺少依赖时自动执行 `npm install`。
- 启动本地服务和 Electron 桌面窗口。
- 启动失败时显示原因,并把日志写入 `%TEMP%\rumble-sync-launch.*.log`。

也可以在 PowerShell 中进入项目目录后运行:

```powershell
npm run desktop:dev
```

### Linux

把应用加进系统启动器（Hyprland / 应用菜单）:

```bash
./scripts/install-launcher.sh
```

之后在启动器里搜 **Rumble Sync**，或直接运行 `rumble-sync`。启动器优先打开已打包的桌面程序；没有打包产物时才回退到开发模式。

开发模式:

```bash
chmod +x start-rumble-sync.sh
./start-rumble-sync.sh
```

或:

```bash
npm install
npm run desktop:dev
```

Wayland 下第一次捕获画面时，系统会弹出屏幕/窗口共享选择器（xdg-desktop-portal + PipeWire）。X11 可以直接从应用里选择显示器或窗口。

## 使用(桌面版)

1. 连接 Xbox 手柄,点击一次“开启自动模式”(或双击方向键 `↓`)。
2. 应用自动捕获默认显示器,等待并识别视频播放器区域,然后开始同步震动。
3. 切走视频或画面长时间不再像视频时,震动停止,应用继续在后台等待下一个视频。
4. 再按一次开关、再双击 `↓` 或 `Esc` 关闭自动模式并立即停止震动和抓屏。

捕获来源、手动框选、灵敏度与马达强度都在界面中,属于高级调节;“强度预设”提供轻柔 / 标准 / 强劲三档一键配置,所有设置自动记忆。

遥测区的示波器实时显示运动速度信号、检测到的节拍与震动输出,方便对着画面确认同步效果。

如果捕获“整个屏幕”,窗口自身会形成镜像递归;观看单个播放器时优先从下拉框选择播放器或浏览器窗口。

## 浏览器版启动

Windows 可双击 `start-rumble-sync.cmd`。任意平台也可以:

```bash
npm install
npm run dev -- --port 4173
```

然后打开 `http://127.0.0.1:4173/`,点击“开启自动模式”并在 Chrome 分享窗口中选择正在播放视频的标签页。

## Linux 手柄权限

桌面版通过 `/dev/input/event*` 写力反馈。当前图形会话里，带 `uaccess` 的手柄通常已经可写。

如果界面显示“无 /dev/input 权限”或测试震动失败:

```bash
# 方案 A：把用户加入 input 组（需重新登录）
sudo usermod -aG input "$USER"

# 方案 B：安装 udev 规则后重新插拔手柄
./scripts/install-udev-rules.sh
```

蓝牙 Xbox 手柄推荐 [xpadneo](https://github.com/atar-axis/xpadneo)。USB 手柄一般用内核 `xpad` 即可。

可用下面命令确认本机是否识别到带震动的手柄:

```bash
node scripts/build-linux-ff.cjs
grep -A12 'Xbox\|FF=' /proc/bus/input/devices
./electron/linux-ff --pulse /dev/input/event20   # 把 event 编号换成实际节点
```

## 工作原理

- **画面捕获**:桌面版通过 Electron `desktopCapturer` 捕获显示器/窗口（Linux Wayland 走 PipeWire 门户）;浏览器版通过 `getDisplayMedia` 捕获标签页。分析只在本机进行,不上传任何画面。
- **播放器识别**(`src/core/regionDetector.ts`):对缩小帧累积运动热力图,用能量分位数拟合稳定矩形并吸附到常见视频宽高比。
- **运动分析**(`src/core/flowEstimator.ts`):行/列亮度剖面互相关 + 抛物线插值,得到亚像素级的整体位移速度;同时输出画面活动能量并识别镜头切换。
- **节奏跟踪**(`src/core/oscillationTracker.ts`):指数加权协方差跟踪主运动轴,把速度投影成一维信号;迟滞过零检测“行程”,学习行程周期并锁定,短暂丢失时按相位预测补拍。
- **震动渲染**(`src/core/hapticsPlanner.ts` + `src/core/sinks.ts`):行程触发带保持/指数衰减的脉冲包络,叠加跟随动作强度的基础震感,以 60 Hz 连续输出; Windows 写 XInput 马达电平, Linux 经 `electron/linux-ff` 写 evdev `FF_RUMBLE`,浏览器端用 Gamepad API 效果刷新模拟。
- **安全**:主进程看门狗在 600 ms 内收不到渲染进程的电平更新就强制归零马达;`Esc`、LB+RB、停止按钮随时全停。

## 开发

```bash
npm run test                 # vitest 单元测试(DSP 核心模块全覆盖)
npm run build                # 类型检查 + 产物构建
npm run desktop:build        # 打包 Windows 便携版到 release/
npm run desktop:build:linux  # 打包 Linux AppImage 到 release/
```

Linux 的 `npm install` / `postinstall` 会用 `gcc` 编译 `electron/linux-ff`。打包 AppImage 时若助手不存在会失败，请先安装 `gcc`。

## 要求与限制

- Windows 10/11，或 64 位 Linux（X11 / Wayland）。
- 推荐 Xbox Series / Xbox One 手柄。Linux 上其他带 `FF_RUMBLE` 的手柄也可以。
- 浏览器版页面必须通过 `http://127.0.0.1` 或 HTTPS 打开,直接双击 `index.html` 无法使用标签页捕获。
- Chrome 的 Gamepad API 需要手柄先产生一次按键输入,页面才能检测到设备。
- 某些蓝牙驱动只暴露按键而不暴露震动接口;此时优先尝试 USB 连接或更新手柄固件。
- Wayland 捕获依赖 `xdg-desktop-portal` 以及对应的后端（GNOME / KDE / wlr / Hyprland 等）和 PipeWire。
