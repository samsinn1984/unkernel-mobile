# Unkernel Mobile

把 Node.js 24 和 [unkernel](https://github.com/pithings/unkernel)（Linux on WebAssembly）一起打包进一个 Android APK。
装到手机上直接打开就是一个 Debian 终端，不需要 Termux，不需要电脑，不需要服务器。

- 安装包：`unkernel-arm64.apk`（约 120 MB，仅 `arm64-v8a`，Android 8.0 / API 26 以上）
- 内置 Node.js **24.22.1** 和 Debian 13 镜像，**首次启动不需要联网**
- `--data` 持久化数据盘放在应用私有目录。unkernel 原来用 `fs.linkSync()` 建镜像，在某些 Android
  文件系统上会被拒绝（`EACCES`），打包时会自动改成等价的 `fs.renameSync()`

## 安装

1. 把 `unkernel-arm64.apk` 传到手机（数据线、网盘、`adb install` 都行）
2. 系统提示时允许「安装未知应用」
3. 打开 Unkernel，第一次会解压运行时（约 90 MB），几秒后进入 Debian 的 shell

APK 用 Android 调试证书签名。以后覆盖安装必须用同一个签名；要正式发布请自己生成 keystore
（见下面的「签名」）。

## 使用

- 顶部：状态点（灰=停止，黄=启动中，绿=运行中）、`A-` / `A+` 调字号、`↻` 重启 guest
- 调字号、旋转屏幕或弹出键盘时，guest 的终端尺寸会自动跟着变，`top`、`vim` 这类全屏程序
  立即按新尺寸重排，不需要重启
- 底部：`Esc` `Tab` `Ctrl` `Alt` 方向键 `Paste`
- `Ctrl` / `Alt` 是粘滞键：点一下变绿，再按一个字符就生效
- 长按终端任意位置，会弹出复制菜单：Copy all output（复制全部回滚内容）、
  Select text（打开全屏可选文本，长按可拖动选择，用系统菜单复制）、Paste
- 底栏也有 Copy 按钮，效果和长按一样
- 按 Home 或返回键不会停止虚拟机，通知栏里有常驻通知，点「Stop」才结束

## 端口映射

点顶栏的 `⇄` 打开网络面板，上半部分是端口映射，填「手机端口 → guest 端口」再点 Add，例如 `8000 → 80`。
改动会让 guest 重启一次，之后在手机浏览器里访问 `http://127.0.0.1:8000` 就能连到 guest
里的服务。

映射会保存在 `filesDir/node/data/forwards.json`，重启 App 后自动带上。注意：

- guest 里的服务要监听回环 `127.0.0.1`（监听 `0.0.0.0` 也可以，包含回环）
- 默认手机端口只监听 `127.0.0.1`，局域网里的其他设备连不上
- 手机端口被别的程序占用、或者撞上 App 自己的端口（8737 起）时会拒绝添加

### 局域网访问

添加映射时勾上 **LAN**，或者点列表里映射右边的 `Local` 按钮切成 `LAN`，就会改听
`0.0.0.0:手机端口`。例如映射 `8081 → 8080` 并开启 LAN 后，同一 Wi-Fi 下的设备访问
`http://手机IP:8081` 就能打开 guest 里的 filebrowser。

- 手机 IP 在「设置 → WLAN → 当前网络」里看，通常是 `192.168.x.x`
- 开启 LAN 会让同网段的所有设备都能访问这个端口，不需要的映射保持 `Local`
- 切换 LAN 需要重启 guest 才能生效
- 底层 unkernel 的 `--forward` 只能听 `127.0.0.1`，所以 App 会额外用一个随机回环端口转发，
  再在 `0.0.0.0:手机端口` 上做一层 TCP 代理

## 代理

手机 Wi-Fi 里设的代理只对走系统 HTTP 栈的 App 生效，guest 的流量是直接用 Node 的 socket 发出去的，
所以默认不走代理。App 会把当前网络的代理读出来传给 guest；也可以在 `⇄` 面板的 **HTTP proxy**
里手动填，比如 `http://192.168.0.108:4066`，然后点 Save。

- 保存后立即注入 guest 的当前 shell，不用重启虚拟机
- App 回到前台时每 4 秒比对一次手机的网络代理，变了会自动更新 guest
- 会写进 guest 的 `~/.unkernel-proxy`，并挂到 `~/.profile`、`~/.bashrc`，重启后依然有效
- root 也一样：同时写 `/etc/unkernel-proxy`，挂到 `/etc/profile.d/unkernel-proxy.sh`、`/root/.profile`、
  `/root/.bashrc`，所以 `sudo -i`、`sudo su` 进去后 `$http_proxy` 已经设好，不需要 `sudo -E`
- 只影响读环境变量的程序：`curl`、`wget`、`git`、`npm` 等；`apt` 用 `sudo -E apt update`，
  或者进 root 后直接 `apt update`
- 代理在手机上（`127.0.0.1`）时不可用，guest 访问不到宿主的回环；请填局域网里另一台机器的地址
- 输入框留空（或填的值和 Wi-Fi 里的一样）再 Save，就恢复成自动跟随 Wi-Fi；手动值存在
  `filesDir/node/data/proxy.json`，自动模式下不生成该文件

## 公网访问（Cloudflare Tunnel）

在 guest 里装 `cloudflared` 可以把里面的服务映射到自己的域名。直接装会一直报
`tcp connect 1.1.1.1:853: connect timeout`，需要改两处。

### 1. 换 DNS 解析器

unkernel 每次开机都会把 `/etc/resolv.conf` 重写成 `nameserver 10.0.2.3`。这个内置解析器
不返回 SRV 记录，cloudflared 查不到 `_v2-origintunneld._tcp.argotunnel.com` 的 SRV，就会
回退到 DoT `1.1.1.1:853`；该端口在多数国内网络被封锁，于是超时。`--dns-resolver-addrs`
只覆盖边缘 IP，管不到 SRV 查询。

所以要在 cloudflared 启动前换掉解析器。编辑 `/etc/init.d/cloudflared`，在 `start)` 分支的
`$cmd >> ...` 前加一行，并给 `cmd=` 加上 `--protocol http2`（TCP 比 QUIC 稳）：

```sh
cmd="/usr/bin/cloudflared --pidfile /var/run/$name.pid --autoupdate-freq 24h0m0s --protocol http2 tunnel run --token-file /etc/cloudflared/token"
...
    start)
        ...
            printf 'nameserver 223.5.5.5\nnameserver 119.29.29.29\n' > /etc/resolv.conf
            $cmd >> "$stdout_log" 2>> "$stderr_log" &
```

写进 init 脚本而不是直接改 `resolv.conf`，是因为开机时 unkernel 会再改回去。

### 2. 修开机自启

`cloudflared service install` 只创建 `/etc/rc2.d/S50et` 链接，没有执行 `update-rc.d`。Debian 13
的 `rc` 用 startpar 并发启动，只运行 `/etc/init.d/.depend.start` 里登记的服务，所以这个链接
会被跳过：

```sh
sudo update-rc.d cloudflared defaults   # 生成 S01cloudflared 并写进 .depend.start
sudo rm -f /etc/rc2.d/S50et
```

之后开机日志里会出现 `Starting cloudflared`。

### 3. 面板指向 guest 端口

Cloudflare Zero Trust 里 Public Hostname 的 service 要填 **guest 里的端口**，不是手机上的映射
端口。例如filebrowser 在 guest 的 8080，就填 `http://localhost:8080`；填手机 LAN 转发用的端口
会 502/404。

### 验证

```sh
sudo /etc/init.d/cloudflared status
sudo tail -n 20 /var/log/cloudflared.err   # 应有 Registered tunnel connection ... protocol=http2
curl -sI https://你的域名/ | head -n 1      # 200
```

面板显示“健康”只代表连接器在线；访问不通时先分 502（源站没起）和 404（面板配置没下发）。

## 数据保存

guest 里的 `/data` 会持久化到 `filesDir/node/data/data.img`（4 GiB 稀疏文件，用多少占多少）。
`/` 是只读的 erofs 镜像，改动通过 overlay 落在 `/data` 里，和桌面版 unkernel 的行为一致。

卸载应用会连同 `data.img` 一起删除。

## 工作原理

```
MainActivity (WebView + xterm.js)
        │  HTTP + SSE（127.0.0.1:8737）
        ▼
Node.js 24  server.js  ──spawn──▶  node unkernel/dist/cli.mjs --distro debian.erofs --data data.img
   (libnode.so)                        │
                                       └── WebAssembly 里的 aarch64 Linux
```

几个关键点：

- **Node 二进制**来自 [lanyi233/node-android-build](https://github.com/lanyi233/node-android-build)，
  是静态链接 bionic 的自包含构建。放进 `jniLibs/arm64-v8a/libnode.so`，安装时解压到
  `nativeLibraryDir`，从那里 `exec`，绕开 Android 10+ 对应用数据目录的 W^X 限制。
- **没有 pty**：unkernel 在 stdin 不是 TTY 时会进入非交互模式，把 stdin 的字节直接写进 guest 串口。
  xterm.js 的按键、控制序列因此可以原样透传，方向键、Ctrl-C、`vi` 都能用。
- **终端尺寸同步**：unkernel 只在 stdout 是 TTY 时让 guest 跟随终端 resize，而这里的 stdout 是
  管道。打包时会给 `cli.mjs` 再打一个补丁，让它从 fd 3 读取 `cols rows` 并调用 `vm.resize()`；
  `server.js` 收到 `POST /resize` 时往这个管道写一行。
- **server.js** 只监听 127.0.0.1，提供静态文件、`GET /stream`（SSE，输出按 base64 传输避免
  UTF-8 截断）、`POST /input`、`POST /start|/restart|/stop|/resize`、`GET /status`、`GET|POST /forwards`。
- 所有资源都打进 APK：`assets/node/app.zip`（server.js、xterm.js、unkernel 包）和
  `assets/node/debian.erofs`，首次启动解压到私有目录。

## 重新构建

需要 JDK 17、Android SDK（platform 35 / build-tools 35）和 Node.js 18+。

```bash
bash tools/prepare.sh          # 下载 Node/unkernel/Debian/xterm 并打包进工程
./gradlew assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

Windows（需要 curl、Python 3，只用来解压 `.tar.xz`）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\prepare.ps1
.\gradlew.bat assembleRelease
```

国内网络下载 GitHub 和 npm 慢的话：

```bash
GH=https://ghproxy.net NPM_REGISTRY=https://registry.npmmirror.com bash tools/prepare.sh
```

```powershell
$env:GH="https://ghproxy.net"; $env:NPM_REGISTRY="https://registry.npmmirror.com"
.\tools\prepare.ps1
```

版本号都在 `tools/prepare.sh` 顶部（`NODE_VERSION`、`UNKERNEL_VERSION`、`XTERM_VERSION`），
`tools/prepare.ps1` 读同名环境变量。换版本后记得把 `AssetInstaller.VERSION` 加一，
这样已安装的 App 会重新解压资源。

`.github/workflows/build.yml` 会在 push 时自动构建并上传 APK。

## 可调项

| 项 | 位置 | 默认 |
| --- | --- | --- |
| guest 内存 | `assets-src/server.js` 的 `MEM_MIB`（或环境变量 `UNKERNEL_MEM`） | 1024 MiB |
| 端口 | `UNKERNEL_PORT`，被占用时自动 +1 | 8737 |
| 发行版 | `server.js` 里的 `--distro`，可换成 `alpine.erofs` 或 `none` | Debian |
| 资源解压版本 | `AssetInstaller.VERSION` | `12` |

换回 Alpine 的话，把 `alpine.erofs`（4 MB）放进 `tools/cache/`，在 `tools/pack.mjs` 里改成
复制它，并把 `server.js` 的 `--distro` 指过去；内存可以降回 512 MiB。

## 签名

当前 release 使用 debug keystore 签名，方便直接安装。要换成自己的：

```kotlin
// app/build.gradle.kts
signingConfigs {
    create("release") {
        storeFile = file("release.jks")
        storePassword = System.getenv("KEYSTORE_PASSWORD")
        keyAlias = "unkernel"
        keyPassword = System.getenv("KEY_PASSWORD")
    }
}
buildTypes {
    release { signingConfig = signingConfigs.getByName("release") }
}
```

## 已知限制

- 只支持 arm64-v8a（绝大多数现代手机）；x86 模拟器装不上
- 竖屏能显示的列数有限，手机系统字体缩放也会明显减少列数（本机 125% 时：13px 约 40 列、8px 约
  69 列，横屏 8px 约 139 列）。`top` 的默认布局到 `COMMAND` 列约需 80 列，不够时右侧会被截掉；
  可以横屏、调小字号，或在 `top` 里按 `f` 关掉几列（`htop` 用 `←`/`→` 横向滚动）
- 首次启动创建 4 GiB 稀疏 `data.img`，实际占用随写入增长；手机剩余空间太少时启动会失败
- 后台时输出只保留最近 512 KiB，切回来会看到尾部内容，更早的滚屏会丢失（guest 本身不受影响）
- 首次在 guest 里 `apt install` 需要网络；Debian 镜像本身已内置

## 许可

APK 里打包了 Node.js（MIT 等，见 nodejs.org 的 LICENSE）、unkernel（见
`unkernel/THIRD-PARTY.md`，随包提供）和 xterm.js（MIT）。本工程代码可自由使用。
