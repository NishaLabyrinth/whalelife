# 官方插件安装包

在控制台打开「插件商店」，选择插件，点击版本号旁的「安装」。如果需要其他插件，确认框会列出将安装、启用或沿用的版本。WhaleLife 从登记的 GitHub Release 获取缺少的发行文件，核对大小和 SHA-256，全部通过后开始安装。经校验的本机缓存可以重复使用。各插件的系统、架构及最低实测宿主见[发行清单](official-releases.json)。宿主从 0.1.1 起将清单中的单个宿主版本作为最低要求，也会检查声明的上界、平台和架构。

浏览商店、识别手动安装和卸载使用宿主随附的文件清单，可以离线进行。下载中断或校验失败时，控制台会显示失败的步骤，可以直接重试。已安装的依赖版本不兼容时，商店会提示用户先升级。

若插件会写回随包的 JSON 默认配置，按[随包配置](community-packages.md#随包配置)在 `official-releases.json` 的对应 `verifiedReleases[]` 中登记 `mutableJson`。配置文件保留在发行清单中，仍需核验原始摘要。单独存放的用户配置和存档继续按原有规则保留。

如果插件在标准数据目录之外生成运行资料，在 `official-releases.json` 对应的 `verifiedReleases[]` 中按[运行数据路径](community-packages.md#运行数据路径)登记 `runtimePaths`。核对原包与新版的完整文件清单，并用已有数据验证升级和失败回滚。原有 `preserve` 记录继续生效。

官方子插件声明它需要的最低父插件版本。例如，QQ 空间 0.5.2 要求 QQ 至少为 0.22.0。装有兼容版本时商店会沿用它，已停用时会提示启用。从空缓存安装时，商店会选择清单中适配当前宿主和平台、且达到最低要求的最新父插件。已使用旧版商店的用户需要更新宿主才能使用此规则。

| 插件 | 版本 | 程序文件数 | 此版验证的必需插件 |
| --- | --- | ---: | --- |
| QQ | 0.32.1 | Windows x64 为 2926，Linux x64 和 ARM64 各 824 | — |
| QQ 空间 | 0.5.2 | 136 | QQ 0.22.0、0.23.0、0.24.0、0.25.0、0.26.0、0.26.1、0.27.0、0.27.1、0.28.0、0.29.0、0.30.0、0.31.0、0.32.0、0.32.1（最低 0.22.0） |
| 自主性 | 0.7.0 | 17 | — |
| 图库 | 0.1.4 | 382 | — |
| 网上冲浪 | 0.1.2 | 1239 | — |
| B 站 | 0.2.11 | 339 | 网上冲浪 0.1.1、0.1.2（最低 0.1.1） |
| 视听理解 | 0.6.0 | 386 | — |
| 电脑与文件 | 0.4.0 | 28 | — |
| 游戏平台 | 0.1.15 | 27 | — |
| 鲸湾商街 | 0.9.10 | 31 | 游戏平台（最低 0.1.5） |

## Linux 安装范围

支持 Linux x64 和 ARM64 的官方插件包括 QQ、自主性、网上冲浪、B 站、游戏平台和鲸湾商街。首次安装官方插件使用宿主随附的发行清单。旧版用户需要更新到包含这份清单的宿主或容器镜像。仅刷新商店无法替换随附清单。

[QQ 0.29.0](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.29.0) 的 Linux 包仅提供外接模式，需要自备已登录的 OneBot v11 正向 WebSocket 服务。两个架构均在 glibc 和 musl 上用模拟协议端验证。Windows x64 沿用完整桌面包，已验证从 0.28.0 原地更新并保留配置、数据和启停状态。

QQ 空间、图库和视听理解的现有安装包带有 Windows 版原生组件，电脑与文件依赖 Windows 可执行程序。点「查看安装条件」可查看本机平台和已验证的平台。

自主性、网上冲浪、B 站、游戏平台和鲸湾商街在 WhaleLife 0.1.19 上通过 Linux 两种架构的安装验证。使用隔离的 Linux 虚拟机、Node.js 24 和空缓存，从控制台安装接口验证依赖、文件校验、插件加载、页面访问和重启识别。联网下载与安装分开验证，在宿主机核对 GitHub 附件的字节数和 SHA-256，虚拟机使用同一份附件响应下载请求。外部账号登录、在线服务及游戏业务不在本次验证范围内。

同一份纯 JS 发行包可以按实测平台分别登记。附件名中的 `win32-x64` 保留最初发布时的名称。每个平台独立记录最低实测宿主，沿用同一下载地址、提交、文件清单、依赖和摘要。新版本需要单独验证，不能把已验证平台直接复制到新版本。含原生程序的发行包需按系统和架构单独构建。

## 从公开源码重建缓存

使用 Windows x64 版 Node.js 24.22.1、随附的 npm 11.19.1 和 Git。下方示例使用早期发行包的 `core.autocrlf=true` 检出设置。换行、打包器和压缩库都会影响最终字节，各版本的构建差异见相应插件小节。宿主无需在插件安装时运行 npm 或构建脚本。

以下 PowerShell 命令从**主仓根目录**运行。将 `$pluginId` 换成所需插件标识，源码目录选择一个空位置。清单中保存了每款插件的原仓库、精确提交、缓存字节数和 SHA-256。[发行清单](official-releases.json)

```powershell
$pluginId = 'gallery'
$hostRoot = (Get-Location).Path
$market = Get-Content -Raw ./market/official-releases.json | ConvertFrom-Json
$plugin = $market.plugins | Where-Object id -eq $pluginId
$release = $plugin.verifiedReleases | Where-Object { !$_.recognitionOnly -and $_.platform -eq 'win32' -and $_.arch -eq 'x64' } | Select-Object -First 1
$source = Join-Path (Split-Path $hostRoot) ("whalelife-plugin-" + $pluginId)
git -c core.autocrlf=true clone --no-checkout $plugin.repository $source
if ($LASTEXITCODE) { throw '获取源码失败' }
git -C $source -c core.autocrlf=true checkout --detach $release.sourceCommit
if ($LASTEXITCODE) { throw '检出指定提交失败' }
Push-Location $source
try {
  npm ci --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE) { throw '安装构建依赖失败' }
  if ($pluginId -eq 'qq') {
    $vendor = New-Item -ItemType Directory -Force .artifacts/vendor
    $upstream = 'https://github.com/iinukami/whalelife-plugin-qq/releases/download/v0.19.3'
    foreach ($name in 'NapCat.Shell.Windows.Node.zip', 'NapCat.Framework.zip') {
      Invoke-WebRequest "$upstream/$name" -OutFile (Join-Path $vendor.FullName $name) -ErrorAction Stop
    }
    foreach ($step in 'prepare:engine', 'prepare:desktop', 'prepare:attach') {
      npm run $step
      if ($LASTEXITCODE) { throw "准备桌面组件失败 $step" }
    }
    node scripts/build.mjs --desktop
  } else {
    npm run build
  }
  if ($LASTEXITCODE) { throw '插件构建失败' }
} finally {
  Pop-Location
}
node ./market/tools/cache-official.mjs $pluginId $source
```

缓存工具读取插件构建脚本生成的 `BUILD.json`，校验所有程序文件并按路径排序。gzip 解包后的首行是 `{"format":1,"files":[...]}` 加 LF，记录每个文件的相对路径、字节数和 SHA-256，随后依清单顺序连接原始内容。封装完成后再次比较整包摘要、文件数和字节数，通过后保存到 `.artifacts/official-packages/<sha256>.wlpkg.gz`。第三个参数可指定另一台实例的缓存准备目录。

### QQ 按平台构建

打包工具按发行清单的系统、架构和源码提交校验 `dist/qq/BUILD.json`。下表列出工具接受的构建组合。实际可安装版本以宿主随附的[发行清单](official-releases.json)为准。

| 目标平台 | QQ 构建命令 | BUILD.platform | BUILD.mode |
| --- | --- | --- | --- |
| Windows x64 | `npm run build -- --desktop` | `win32-x64` | `desktop` |
| Linux x64 | `npm run build -- --target=linux-x64` | `linux-x64` | `external` |
| Linux ARM64 | `npm run build -- --target=linux-arm64` | `linux-arm64` | `external` |

Linux 外接模式需要用户自行提供 OneBot v11 正向 WebSocket 服务，跳过 Windows 桌面组件准备步骤。各架构使用独立的干净检出目录，避免后一次构建覆盖 `dist/qq`。跨平台重建已登记的包时，在缓存命令末尾指定目标，例如 `node market/tools/cache-official.mjs qq <源码目录> --target=linux-arm64`。省略目标时沿用本机平台。目标未登记、模式或架构不符、文件或整包校验失败时均停止。

新版本先在隔离清单中按平台验证空缓存安装、停启和重启识别，已有同平台版本还需验原地升级和子插件配置。保留旧版识别清单。发行附件上传、回读并核验通过后再更新正式目录与宿主随附清单。

### QQ 桌面组件

QQ 0.22.0、0.23.0、0.24.0、0.25.0、0.26.0、0.26.1、0.27.0、0.27.1、0.28.0、0.29.0、0.30.0、0.31.0、0.32.0 和 0.32.1 桌面版使用相同的 NapCat 4.18.41 Shell、Framework 和 Frida 17.24.0 原生绑定。维护者可以使用插件作者 v0.19.3 Release 已提供的同版本原包，两项资产的 GitHub 摘要与当前 `engine.lock.json`、`desktop-engine.lock.json` 一致。第三方使用和再分发条件见插件的 `THIRD_PARTY_NOTICES.md` 与 NapCat 原许可证。[Shell 原包](https://github.com/iinukami/whalelife-plugin-qq/releases/download/v0.19.3/NapCat.Shell.Windows.Node.zip) · [Framework 原包](https://github.com/iinukami/whalelife-plugin-qq/releases/download/v0.19.3/NapCat.Framework.zip)

0.23.0 保留了本次桌面构建中的文件换行。QQ 主程序和随包的图库入口均已从对应提交独立编译并逐字节比对。需要相同缓存字节时可直接使用本版商店附件。[QQ v0.23.0](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.23.0)

上方构建命令自动下载两个原包。已有原包的维护者也可以在插件源码根目录的 `.artifacts/vendor/` 放入同名文件并跳过下载。准备脚本核对组件版本和摘要，桌面构建核对最终文件清单。

### 视听理解

视听理解 0.6.0 的插件仓附件提供 382 个程序文件。安装时，控制台另外从 Gyan 的 GitHub Release 下载锁定的 FFmpeg 9.0.2 归档，校验后取出 `ffmpeg.exe`、`ffprobe.exe`、`LICENSE`、`README.txt`。组合后的 386 个文件与原 Windows x64 完整安装一致。语音模型、Ollama 和视觉模型由用户在插件设置中另行准备。[插件的 FFmpeg 固定版本及文件摘要](https://github.com/iinukami/whalelife-plugin-vision/blob/a3ca1889f0db60e811b8e0eec74916efc5a585fc/vendor/ffmpeg.json)

维护者可使用 Node.js 24.22.1 对原始完整本地包执行以下命令。第一条构建插件仓附件，第二条独立核对文件清单、每项内容和压缩封装。上传时只选择第二条通过的附件。含 FFmpeg 的完整本地包仍受插件仓的 `build:release` 和 `release:check` 检查，源码材料审查进度见插件仓。[FFmpeg 材料说明](https://github.com/iinukami/whalelife-plugin-vision/blob/a3ca1889f0db60e811b8e0eec74916efc5a585fc/vendor/FFMPEG-SOURCE-REVIEW.md)

```powershell
$full = './.artifacts/official-packages/5b6858487bf0f44dc378ac04ab1ed758aca1ec3f642919b05008e2a5e0e094d9.wlpkg.gz'
$part = './.artifacts/vision-0.6.0-win32-x64-plugin-only.wlpkg.gz'
node ./market/tools/vision-without-decoders.mjs build $full $part
node ./market/tools/vision-without-decoders.mjs check $part
```

### 电脑与文件

电脑与文件 0.4.0 的 Windows x64 包从源码提交 `caca7fb3746d9bba1bd9368d84700287ff78db87` 独立构建。25 个文本及源码文件保留该提交的 Git 原始字节，`SandboxRunner.exe` 与 `DesktopPointer.exe` 使用 Windows 自带的 .NET Framework C# 编译器从同版源码重新编译；连同 `BUILD.json` 共 28 个文件。发行包不附带 MouseMux、Chrome 或 .NET 运行时，也不包含用户资料。重新编译的原生文件可能有不同的构建标识，需要与商店缓存逐字节一致时，请使用 [v0.4.0 公开附件](https://github.com/iinukami/whalelife-plugin-computer/releases/tag/v0.4.0)。

### 游戏平台与鲸湾商街

游戏平台 0.1.14 与鲸湾商街 0.9.10 从各自公开源码提交 `9f9e73d4622edd6f1e2c6885cc6820320887918e`、`9d6ed8248cf0bbf0c175169c09c786b4f52e478c` 构建。使用 Node.js 24.22.1 执行各仓库的 `node scripts/build.mjs`，可重现发行包；不需要安装运行依赖。公开附件采用官方商店文件名，在本仓构建结果名称后加上 `-win32-x64`，内容不变。包内不含模型、配置和存档。

两款插件的最低实测宿主为 0.1.8。游戏平台仍保留旧宿主调用方式；「仅本桌」上下文、固定受邀人格和首笔棋盘资料在宿主 0.1.10 上验证。商街的最低父插件为 0.1.5，安装时可沿用兼容父版；当前发行清单同时提供游戏平台 0.1.14 和 0.1.15。发行清单保留了商街 0.9.9 本地构建的文件指纹，使用该版本的用户可直接更新到 0.9.10。游戏平台 0.1.14 配合宿主 0.1.13 可将局后感想或完整对局静默保存到开桌会话。较早的兼容宿主会先把资料保存在本地；升级宿主后可在历史对局中补写。

2026-12-08，首批游戏平台 0.1.11 与商街 0.9.7 的 57 项、71 项单测和 24 项浏览器场景通过，覆盖开桌、邀请鲸鲸、逐格走棋、桌聊、买店收租、道具、结算和恢复。宿主 0.1.8、0.1.10 的隔离安装及集成验收通过；另在真实游戏平台 0.1.5 包上验证商街的十八轮对局、鲸鲸行动与桌聊、结算和重载。模型均使用本地测试替身。

随后发布的游戏平台 0.1.12 与商街 0.9.8 沿用开桌时所邀人格的显示名，覆盖邀请、席位、棋盘和对局文字。同名角色仍按角色和席位区分；改名不追改已经保存的旧桌，下一桌使用新名字，旧宿主保留明确的本地 AI 名称。

原地升级使用完整的正式宿主 0.1.11 包，保留其随包发行清单，从公开旧包安装游戏平台 0.1.11 与商街 0.9.7，再通过检查更新、预览和确认依次升级至 0.1.12、0.9.8。父包更新后原本停用的子插件仍停用，重新启用后旧子版可正常桌聊和行动；升级子包后，父子配置与数据的四个样例标记、上下文设置及旧桌原文件均保留。浏览器验证了旧桌名称、新桌人格名称、同名角色区分、改名后下一桌、结算和重载。另验证了保留父版 0.1.11 只更新商街，以及宿主 0.1.8、最低父版 0.1.5 与商街 0.9.8 的十八轮对局、发言、行动、结算和重载。新旧四份安装包均另经真实 GitHub 匿名下载复验，并核对新版缓存的字节数和 SHA-256。均使用隔离实例和本地模型替身。

## 识别手动安装

`recognitionOnly` 条目的 SHA-256 对应 `market/inventories/<sha256>.json` 的原始字节。这些清单用于逐文件识别现有程序及卸载校验，安装按钮只选择可安装包。历史程序保留其发行时的实际换行和文档摘要，校验时严格比较原始字节。

QQ 0.23.0 登记了两种文件清单。商店包有 2,925 个文件。已验证的手动安装还留有旧版随附的 18 个程序文件，商店可依据第二份清单识别这个版本。

图库 0.1.3 同时登记了商店构建和已验证的手动安装构建，两份清单各含 382 个文件。

电脑与文件 0.1.2 使用该版留存的 Windows x64 构建，共 22 个文件（含 `BUILD.json`）。已按本版清单核对 `SandboxRunner.exe` 及其源码。从源码构建会重新编译该组件。需要与商店缓存逐字节一致的安装包时，请使用本版公开附件。[电脑与文件 v0.1.2](https://github.com/iinukami/whalelife-plugin-computer/releases/tag/v0.1.2)

电脑与文件 0.4.0 另保留此前已验证的手动部署清单，分别识别带 `BUILD.json` 的 28 文件构建和不带该文件的 27 文件部署。它们与公开包的部分文本换行及原生编译字节不同；识别条目只保存相对路径、大小和摘要，安装仍统一使用本次公开包。

电脑与文件 `computer` 0.1.0 的 Windows x64 安装包使用开发者保留的原始构建产物，对应源码提交 `c05d81d4828e4040d30a7915582ebcc43b2fbbcc`。原生组件 `SandboxRunner.exe` 按当时留存的字节校验。保留的历史文件清单可逐一核验 21 个发行文件及 `BUILD.json`，因此已有手动安装可直接识别。

B 站 0.2.10 同时登记了公开构建和此前手动安装的文件清单。两者部分文本的换行不同，宿主依各自的文件摘要识别。

七款公开开发仓的原构建均对照相应源码提交复核。部分历史 README 与当前版不同，已按旧提交核对。图库 0.1.1 另对照首个公开提交重新构建，核对所有程序与生产依赖。分仓前的文档按独立开发发行目录核对，历史包内的依赖描述只比公开版少许可证或仓库元数据。部分 QQ 和空间手装环境的 Windows npm 启动器已按发行依赖锁独立重建，旧 QQ 的迁移脚本、开发文档以及自主性的旧验证文档均按原开发发行物识别。清单只保存相对文件名、大小与摘要。

每款插件自己的 `data/`、宿主配置和独立子插件由宿主保留。QQ 组件历史上会在 `vendor/napcat/` 写入 `beacon_report.log`、`guild1.db`、`guild1.db-shm` 和 `guild1.db-wal`，插件注册表的 `preserve` 列出了完整路径。它们属于运行资料，装卸及发行文件校验都应跳过。

## 构建验证记录

2026-11-20，使用 Windows x64 和 WhaleLife 0.1.0，为当时的八款插件（B 站 0.2.8、电脑与文件 0.1.0）单独启动一个无扩展插件、无发行包缓存的实例。通过 Edge 点击商店安装，八款均从登记的 GitHub 地址下载、通过校验，并以当时登记的版本启用。QQ 空间和 B 站分别在确认后同时装入 QQ 和网上冲浪。视听理解另从 FFmpeg 上游下载组件，安装后运行 ffmpeg 和 ffprobe 均报告 9.0.2。图库另做卸载重装测试，重新打开的原图、人工标签和候选数配置均与卸载前一致。

2026-11-20，在 Windows x64 隔离目录中检出各自公开提交，重建七款程序，复核插件自有构建清单并导入七个正式入口，均可取得 `apply`。图库另用全新源码和 `npm ci` 独立重建，所得压缩包再次符合清单中的 SHA-256。组件发布审批仍由相应插件仓负责。

2026-11-21，在 Windows x64 上用 WhaleLife 0.1.0 的隔离实例从空缓存安装 B 站 0.2.10。商店从 GitHub 下载网上冲浪 0.1.1 和 B 站的安装包，校验大小与 SHA-256 后依次启用两个插件。卸载并重装 B 站后，测试数据保留，网上冲浪继续运行。

2026-11-21，在 Windows x64 上用 WhaleLife 0.1.0 的隔离实例从空缓存安装电脑与文件 0.1.2。商店从 GitHub 下载 82,895 字节的安装包，核验 SHA-256 后启用插件。卸载并重装后，插件再次启用，测试文件的内容与卸载前一致。

在装有电脑与文件 0.1.0 的实例内，商店识别了旧版，并显示通往 0.1.2 Release 的更新提示。通过商店卸载旧版、安装 0.1.2 后，新版正常启用，原有测试文件内容保留，更新提示消失。

2026-11-21，在 Windows x64 的隔离实例从空缓存安装 QQ 空间 0.5.2。商店从两个公开 GitHub Release 匿名下载并校验安装包，依次启用 QQ 0.23.0 和 QQ 空间。分别预装 QQ 0.22.0 和 0.23.0 时，商店均沿用已有 QQ。卸载并重装空间保留了样例数据，空间仍在使用 QQ 时，商店阻止了父插件卸载。

2026-11-22，在 Windows x64 的 WhaleLife 0.1.0 和 0.1.1 隔离实例验证图库 0.1.3，0.1.1 从空缓存下载了公开安装包。用商店卸载图库 0.1.2、安装 0.1.3 后，两张样例原图、标签和插件设置均保留。新版可以批量归档这两张图，也能一起恢复。

同日验证 QQ 0.24.0。在 WhaleLife 0.1.1 的空缓存实例安装 QQ 空间 0.5.2 时，商店从公开 Release 下载并启用 QQ 0.24.0 和 QQ 空间。已有新版 QQ 时，商店沿用它。当时的测试先卸载 QQ 0.23.0，再安装 0.24.0，验证了 QQ、QQ 图库接入组件和 QQ 空间的样例数据保留。该次发布未验证商店原地更新。WhaleLife 0.1.0 的隔离实例也通过了相同安装与数据检查。

后续复核了 QQ 0.23.0 → 0.24.0 的商店原地更新。原目录在加载新版时要求兼容组件 `qq/gallery` 就绪，更新失败并恢复到 0.23.0。修正目录和宿主的条件子插件检查后，分别在基于 WhaleLife 0.1.0、0.1.1 的 Windows x64 隔离实例确认应用，QQ 均升级到 0.24.0 并正常运行。0.1.0 用例另核对了 QQ 已直接接入独立图库，QQ 空间继续运行，旧宿主兼容桥的文件和归属记录、五份测试配置与数据均保留。

图库 0.1.4 的卡片在 320、390 和 1152 像素宽度下通过浏览器验收。点击缩略图可以预览，右下角的勾选区可用鼠标或键盘操作，长标题和多枚标签均未遮住勾选区。

在包含本次商店清单的 WhaleLife 0.1.1 隔离实例中，从空缓存下载并安装了图库 0.1.4 的公开 Windows x64 安装包。商店能识别 0.1.3 正式包和按提交 `dd04b47` 构建的 0.1.3 手装版，两者都能原地更新。两张样例原图的文件内容、标签和图库设置均保留，更新后仍可批量归档和恢复。WhaleLife 0.1.0 的隔离实例使用保留数据的卸载重装流程，也通过了相同的数据检查。

另在宿主提交 `aa433167` 自带的旧商店清单上验证了远端更新检查。图库 0.1.3 正式包可直接升到 0.1.4。`dd04b47` 手装版需要先同步本次宿主商店清单，才能被识别并获得更新。

2026-11-23，在 Windows x64 隔离实例中验证 QQ 0.25.0，最低宿主版本为 0.1.3。宿主 0.1.2 沿用 QQ 0.24.0。宿主 0.1.3 在商店检查、预览并确认更新后，QQ 从 0.24.0 原地升到 0.25.0，QQ 空间 0.5.2 和独立图库继续运行。通过本机模拟的 OneBot 消息和模型回复核对了同一私聊会话的人格切换。升级移除了 QQ 原先固定的人格设置，其他 QQ 配置和五项测试数据均保留。

2026-11-24，在 Windows x64 的宿主 0.1.3 和 0.1.5 隔离实例验证 QQ 0.25.0 → 0.26.0 的商店原地更新。QQ 空间 0.5.2、群聊 0.6.10 和独立图库继续运行，非默认配置、六项样例资料及独立子插件程序保留。宿主 0.1.5 另通过从空缓存连同群聊安装 QQ、先更新 QQ 再安装群聊的路径，并用本机模拟服务验证私聊收发、群列表和成员查询。随包的 `qq/gallery` 文件及归属保留，运行时依宿主能力按条件注册。

QQ 0.26.0 的最低宿主为 0.1.3。使用同一份主程序，在宿主 0.1.3 验证辅助识图，在 0.1.5 验证主模型接收原图和明确拒图时的辅助回退，限流与超时保留原始错误。上述业务检查使用本机模拟的 OneBot 和模型服务。完整包按 Git 原始换行构建，1,766 个桌面运行组件文件与 0.25.0 逐字节相同，NapCat 许可证仅有换行差异，正文一致。

2026-11-28，在 Windows x64 验证电脑与文件 0.4.0 的最终 28 文件发行包。163 项回归全部通过，包含 Windows AppContainer、独立鼠标授权和临时专用 Chrome 本地页面的触点测试；在最低宿主 0.1.0（提交 `13bf1746a814c71e0faafa27e0d222504291401c`）的 7 项契约检查全部通过。新能力分别授权且默认关闭，宿主最低要求保持 0.1.0。

同日，在 WhaleLife 0.1.7 隔离实例通过商店 HTTP 接口，从空缓存安装本版，并分别在旧版启用和停用时确认 0.1.2 → 0.4.0 更新。实际加载的版本、启停状态、原授权及限制、配置原始字节和样例数据均符合预期；两项新增授权保持关闭。安装后实际执行样例文件任务，卸载重装保留配置和样例资料。商店验收使用待发布的精确审核记录，从公开 GitHub Release 匿名下载旧、新安装包，核对缓存及安装后的文件；0.4.0 包为 116,566 字节，SHA-256 为 `d78a2c285315aa117487a250cf7c951e29310d98d7186c7d48a0439ef8143ee7`。测试限于隔离目录、合成资料和临时页面，浏览器触点的页面兼容范围见插件说明。

2026-12-11，在 Windows x64 的宿主 0.1.16 隔离实例验证 QQ 0.26.1（提交 `e2d898019654c2573861c22e0f96da18f08f7518`），最低宿主保持 0.1.3。通过 `tools/trial-official-update.mjs` 验证 `0.26.0 → 0.26.1` 商店原地更新，另验证从空缓存连同 QQ 空间 0.5.2 安装 QQ 0.26.1，以及保留已装 QQ 空间 0.5.2 与四组配置/数据标记将父插件 QQ 从 0.26.0 原地更新至 0.26.1，升级后父子插件均正常激活且全部样例资料保留。完整包为 235,693,787 字节（2,925 个文件），SHA-256 为 `04792f759ed4ba04175ad64a275bba2fc6a9dda0bb3eb61ab9da8d58db31c624`，已从公开 GitHub Release 匿名下载复验。1,766 个桌面运行组件文件与 0.26.0 逐字节相同，零换行差异，业务回归（382 项单测）涵盖外接 OneBot 掉线重连恢复。

2026-12-11，在 Windows x64 的宿主 0.1.17 隔离实例验证 QQ 0.27.0（提交 `51cd0e41f06bff1ba30a23441dbb32557e7dfb78`），最低宿主保持 0.1.3（可选思考独立展示需宿主 0.1.17 及以上）。通过 `tools/trial-official-update.mjs` 验证 `0.26.1 → 0.27.0` 商店原地更新，另验证从空缓存连同 QQ 空间 0.5.2 安装 QQ 0.27.0，以及保留已装 QQ 空间 0.5.2 与四组配置/数据标记将父插件 QQ 从 0.26.1 原地更新至 0.27.0，升级后父子插件均正常激活且全部样例资料保留。完整包为 235,691,770 字节（2,925 个文件），SHA-256 为 `b959e06d5d69d616754aadd4342add5ba669b4ddab5549da726f2f52913ee991`，已从公开 GitHub Release 匿名下载复验。1,766 个桌面运行组件文件与 0.26.1 逐字节相同，零换行差异；392 项单测及与宿主 0.1.17 的四种思考开关组合和超时防重发联测全部通过。

2026-12-12，在 Windows x64 隔离实例验证 QQ 0.27.1（提交 `3cb384f0425697edc489869bce3c910e13b52215`）。最低宿主保持 0.1.3。宿主 0.1.19 起，临时任务中的主动私聊可在完整送达后记入原会话。旧宿主沿用原有处理方式。

在宿主 0.1.3 和 0.1.19 验证从 QQ 0.27.0 原地更新，另在 0.1.18 验证从空缓存连同 QQ 空间安装。在 0.1.19 验证了从空缓存连同群聊安装、先升级再装群聊、保留 QQ 空间 0.5.2 和群聊 0.6.10 更新 QQ，以及停用时更新。非默认配置、启停状态、独立子插件和六处样例资料均保留。通过本地模拟服务验证私聊收发、群列表和成员查询，核对 QQ 空间配置及状态、独立图库接入和随包兼容文件归属。

完整包为 235,691,100 字节（2,925 个文件），SHA-256 为 `12d6d474be5ae5a67a2d4447ee265e529339fb18fbe5b6c68c02afabff08b87f`，已从公开 GitHub Release 匿名下载复验。1,766 个桌面运行组件文件与 0.27.0 逐字节一致。

## 2026-12-14 更新验证

[QQ 0.30.0](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.30.0)（[源码](https://github.com/iinukami/whalelife-plugin-qq/tree/2c6c16c303240f146ae2dc84af2606c5c6ef39a4)）沿用 0.29.0 的平台和接入方式，最低实测宿主仍为 0.1.3。白名单好友的 MP4、WebM 私聊视频可交给「视听理解」分析。此功能需要宿主支持可选服务，视听理解和图库都不是 QQ 的必装依赖。Windows x64 完整包已在宿主 0.1.26 上验证从 0.29.0 原地更新、重启以及视听理解独立停启。Linux x64、ARM64 继续使用外接 OneBot v11 服务。

QQ 0.28.0（提交 `83aca6c2205b3117155a64f1d38e03f3964c7b69`）保留 Windows x64 最低宿主 0.1.3。完整包为 235,684,467 字节，2,925 个文件，SHA-256 为 `9fcf556bff491a189166127dda477984ce39cee0a975704b7068f61c21dd4c2c`。已核对公开附件，桌面运行组件与上版一致。隔离验证了 0.27.1 原地更新、空缓存安装、停用时更新，以及 QQ 空间 0.5.2、群聊 0.6.10 和独立图库的兼容性。私聊、群查询与表情设置使用模拟服务验证。

游戏平台 0.1.15（提交 `eabc5194b51db63c0f695840deb1964d40ae6c10`）使用 Node.js 24.22.1 运行 `node scripts/build.mjs` 构建。公开包为 81,864 字节，27 个文件，SHA-256 为 `843bb5ba23d7b3fd0f5f9b92c4bbebdae9bb14eeff3e8671fe3156c8858ec12f`。Windows x64 最低实测宿主仍为 0.1.8，Linux x64 和 ARM64 沿用同一份经验证的纯 JS 包，最低实测宿主为 0.1.19。

在 Windows x64 隔离实例上，已验证随鲸湾商街 0.9.10 或三张旧牌安装、使用已安装的父插件、保留子插件升级和停用状态恢复。从 0.1.14 更新后能继续原局、搁置、切换到商街并恢复原局。Linux 在两种架构分别验证了安装、加载、页面访问与重启识别。

## 2026-12-14 网上冲浪和 B 站

网上冲浪 0.1.2 由提交 `9ef6af466025e626a8efde44152eb0a177b9f80e` 构建。安装包共 1,239 个文件，1,628,715 字节，SHA-256 为 `817e4a66b74b04744523f74746bad780e72123bf0f7659403f13047c60d207ae`。

B 站 0.2.11 由提交 `aa8b2a5a95ebb45689b1ad2d18dfef0693a60b8f` 构建。安装包共 339 个文件，541,506 字节，SHA-256 为 `c36dbe5a0898e0a2dddd84f23a5b8c3fc3fccff2f74d2e9ece7ddfe26ad3db02`。

两个插件的 Windows x64 最低实测宿主为 0.1.0。Linux x64 和 ARM64 保留最低实测宿主 0.1.19，与 Windows 共用相同的安装包。另登记手动构建的文件清单，供识别换行不同的已安装版本。

在 Windows x64 隔离实例验证网上冲浪 0.1.1 和 B 站 0.2.10 原地更新、两种更新顺序、空缓存安装及配置和数据保留。B 站 0.2.11 可沿用网上冲浪 0.1.1，配合 0.1.2 才会使用新增的可选地址检查。两种 Linux 架构均验证了商店安装、加载、页面访问和重启识别。代理网络用模拟响应验证，未接入真实平台账号。

[视听理解 0.6.0](https://github.com/iinukami/whalelife-plugin-vision/releases/tag/v0.6.0)（[源码](https://github.com/iinukami/whalelife-plugin-vision/tree/a3ca1889f0db60e811b8e0eec74916efc5a585fc)）与 [QQ 0.31.0](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.31.0)（[源码](https://github.com/iinukami/whalelife-plugin-qq/tree/c68d72d5e58654eccdf889bb2d46a5d39372742e)）沿用各自原有的宿主要求和平台范围。Windows x64 的隔离联测使用合成视频、FFmpeg 和模拟的 QQ 与模型服务，覆盖智能选帧、均匀采样与图片数量受限时的拼图及时间标记。QQ 继续支持独立使用，Linux 两个架构的发行包仍为外接 OneBot v11 模式。

[QQ 0.32.0](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.32.0)（[源码](https://github.com/iinukami/whalelife-plugin-qq/tree/381551a55b02d2c5330070a01d492ec10fa22d9b)）提供向白名单好友和已授权的群发送文件的[插件接口](https://github.com/iinukami/whalelife-plugin-qq/blob/381551a55b02d2c5330070a01d492ec10fa22d9b/FILE-SENDING.md)，各平台均随包附上接入说明。最低实测宿主保持 0.1.3。Windows x64 使用完整桌面包，Linux x64 和 ARM64 需外接 OneBot v11。群文件发送需要群聊插件授权和协议端支持。

[自主性 0.7.0](https://github.com/iinukami/whalelife-plugin-autonomy/releases/tag/v0.7.0)（[源码](https://github.com/iinukami/whalelife-plugin-autonomy/tree/1d40a344c731168de9efab9f00961ba0b4ba5ee3)）继续使用纯 JavaScript 包。Windows x64、Linux x64 和 Linux ARM64 共用同一附件和文件清单，文件名沿用 win32-x64。最低实测宿主分别为 0.1.0、0.1.19 和 0.1.19。宿主提供商店接口时，自主判断可按需浏览并分别申请安装或更新，默认每次确认。旧宿主可继续使用已有功能。

[QQ 0.32.1](https://github.com/iinukami/whalelife-plugin-qq/releases/tag/v0.32.1)（[源码](https://github.com/iinukami/whalelife-plugin-qq/tree/b6b7e3b05a7944f36165fea8e178ffdc52a732a2)）修复页面切换中断连接或设置保存、账号变更和多页面并发保存时的状态冲突，减少慢网下的重复请求。最低实测宿主仍为 0.1.3。Windows x64 为桌面包，Linux x64 和 ARM64 需外接 OneBot v11。
