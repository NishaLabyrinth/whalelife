/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 * Generated from catalog.json by tools/generate-catalog.mjs.
 */
window.WHALELIFE_CATALOG = {
  "official": [
    {
      "id": "qq",
      "version": "0.32.1",
      "name": "QQ",
      "author": "iinukami 和贡献者",
      "description": "与白名单好友收发 QQ 私聊，支持视听理解的视频采样，并为插件提供私聊和授权群聊的文件发送接口。Windows x64 支持桌面接入，Linux x64 和 ARM64 需自备 OneBot v11 正向 WebSocket 服务。",
      "repository": "https://github.com/iinukami/whalelife-plugin-qq",
      "installation": "https://github.com/iinukami/whalelife-plugin-qq/blob/main/README.md",
      "feedback": "https://github.com/iinukami/whalelife-plugin-qq/issues",
      "dependencies": []
    },
    {
      "id": "qzone",
      "version": "0.5.2",
      "name": "QQ 空间",
      "author": "iinukami 和贡献者",
      "description": "浏览好友的空间动态，发表说说，并按白名单设置点赞、评论。",
      "repository": "https://github.com/iinukami/whalelife-plugin-qzone",
      "installation": "https://github.com/iinukami/whalelife-plugin-qzone/blob/main/README.md#服务边界",
      "feedback": "https://github.com/iinukami/whalelife-plugin-qzone/issues",
      "dependencies": [
        "qq"
      ]
    },
    {
      "id": "autonomy",
      "version": "0.7.0",
      "name": "自主性",
      "author": "iinukami 和贡献者",
      "description": "在允许的时段主动接续对话，记下念头和约定。宿主支持时可按需浏览商店，申请安装或更新插件。",
      "repository": "https://github.com/iinukami/whalelife-plugin-autonomy",
      "installation": "https://github.com/iinukami/whalelife-plugin-autonomy/blob/main/README.md#开发与构建",
      "feedback": "https://github.com/iinukami/whalelife-plugin-autonomy/issues",
      "dependencies": []
    },
    {
      "id": "gallery",
      "version": "0.1.4",
      "name": "图库",
      "author": "iinukami 和贡献者",
      "description": "在本地收藏图片和表情，编辑描述与标签，按含义找回需要的那张图。",
      "repository": "https://github.com/iinukami/whalelife-plugin-gallery",
      "installation": "https://github.com/iinukami/whalelife-plugin-gallery/blob/main/README.md#开发与构建",
      "feedback": "https://github.com/iinukami/whalelife-plugin-gallery/issues",
      "dependencies": []
    },
    {
      "id": "surf",
      "version": "0.1.2",
      "name": "网上冲浪",
      "author": "iinukami 和贡献者",
      "description": "搜索公开网页，阅读正文，沿文中的链接继续浏览，也能按需取图。",
      "repository": "https://github.com/iinukami/whalelife-plugin-surf",
      "installation": "https://github.com/iinukami/whalelife-plugin-surf/blob/main/README.md#开发与发行",
      "feedback": "https://github.com/iinukami/whalelife-plugin-surf/issues",
      "dependencies": []
    },
    {
      "id": "bilibili",
      "version": "0.2.11",
      "name": "B 站",
      "author": "iinukami 和贡献者",
      "description": "搜索 B 站视频、读字幕和关注动态，按你的设置参与评论等互动。",
      "repository": "https://github.com/iinukami/whalelife-plugin-bilibili",
      "installation": "https://github.com/iinukami/whalelife-plugin-bilibili/blob/main/README.md#使用流程",
      "feedback": "https://github.com/iinukami/whalelife-plugin-bilibili/issues",
      "dependencies": [
        "surf"
      ]
    },
    {
      "id": "vision",
      "version": "0.6.0",
      "name": "视听理解",
      "author": "iinukami 和贡献者",
      "description": "理解图片、视频和音频。视频可智能选帧或按间隔采样，支持调整帧数和分析时长。",
      "repository": "https://github.com/iinukami/whalelife-plugin-vision",
      "installation": "https://github.com/iinukami/whalelife-plugin-vision/blob/main/README.md#开发验证和发行",
      "feedback": "https://github.com/iinukami/whalelife-plugin-vision/issues",
      "dependencies": []
    },
    {
      "id": "computer",
      "version": "0.4.0",
      "name": "电脑与文件",
      "author": "iinukami 和贡献者",
      "description": "按授权查找和编辑 Windows 本地文件、生成文档，在隔离环境中运行离线脚本。",
      "repository": "https://github.com/iinukami/whalelife-plugin-computer",
      "installation": "https://github.com/iinukami/whalelife-plugin-computer/blob/main/README.md#开发检查与构建",
      "feedback": "https://github.com/iinukami/whalelife-plugin-computer/issues",
      "dependencies": []
    },
    {
      "id": "games",
      "version": "0.1.15",
      "name": "游戏平台",
      "author": "iinukami 和贡献者",
      "description": "邀请鲸鲸同桌游戏、聊天，保存和回看本地对局。",
      "repository": "https://github.com/iinukami/whalelife-plugin-games",
      "installation": "https://github.com/iinukami/whalelife-plugin-games/blob/main/README.md",
      "feedback": "https://github.com/iinukami/whalelife-plugin-games/issues",
      "dependencies": []
    },
    {
      "id": "whale-bay-shops",
      "version": "0.9.10",
      "name": "鲸湾商街",
      "author": "iinukami 和贡献者",
      "description": "和鲸鲸沿海港街巷掷骰开店，买店扩建、连铺收租，也能聊聊这一局。",
      "repository": "https://github.com/iinukami/whalelife-plugin-whale-bay",
      "installation": "https://github.com/iinukami/whalelife-plugin-whale-bay/blob/main/README.md",
      "feedback": "https://github.com/iinukami/whalelife-plugin-whale-bay/issues",
      "dependencies": [
        "games"
      ]
    }
  ],
  "community": [
    {
      "id": "color-note",
      "version": "0.1.0",
      "name": "颜色便签",
      "author": "iinukami",
      "description": "社区投稿测试插件。保存一条带颜色的本地便签，重启后可继续查看。",
      "repository": "https://github.com/iinukami/whalelife-community-color-note",
      "installation": "https://github.com/iinukami/whalelife-community-color-note/blob/main/README.md#手动安装",
      "feedback": "https://github.com/iinukami/whalelife-community-color-note/issues",
      "dependencies": [],
      "collected": "2026-11-20",
      "stars": 0
    },
    {
      "id": "schedule",
      "version": "0.8.5",
      "name": "日程",
      "author": "FelixTaXk",
      "description": "按作息、节假日、调休和旅行安排生成每日日程，可在控制台编辑和保存。安装包包含天气和衣柜。聊天时逐轮注入日程需要宿主提供 context 服务。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-schedule",
      "installation": "https://github.com/FelixTaXk/whalelife-community-schedule/blob/326b16f4b7dfa9a6b877d33e64eed31bfae5fe9e/README.md",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-schedule/issues",
      "dependencies": [],
      "collected": "2026-11-21",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.8.5",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.8.5/schedule-0.8.5.wlpkg.gz",
          "sizeBytes": 1996401,
          "sha256": "b8afe140f8a6e6b5590da175587c61c0e16b1d0538e892059c7ad7d8628055ed",
          "bundledPluginIds": [
            "schedule/weather",
            "schedule/wardrobe"
          ]
        },
        {
          "version": "0.8.5",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.8.5/schedule-0.8.5.wlpkg.gz",
          "sizeBytes": 1996401,
          "sha256": "b8afe140f8a6e6b5590da175587c61c0e16b1d0538e892059c7ad7d8628055ed",
          "bundledPluginIds": [
            "schedule/weather",
            "schedule/wardrobe"
          ]
        },
        {
          "version": "0.8.5",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "dependencies": {},
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.8.5/schedule-0.8.5.wlpkg.gz",
          "sizeBytes": 1996401,
          "sha256": "b8afe140f8a6e6b5590da175587c61c0e16b1d0538e892059c7ad7d8628055ed",
          "bundledPluginIds": [
            "schedule/weather",
            "schedule/wardrobe"
          ]
        },
        {
          "version": "0.8.2",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.8.2/schedule-0.8.2.wlpkg.gz",
          "sizeBytes": 1993603,
          "sha256": "700c95dae0beb585703c4f9fe580038140386154c9d4daf8d7cef5cfbde946fc",
          "bundledPluginIds": [
            "schedule/weather",
            "schedule/wardrobe"
          ]
        },
        {
          "version": "0.6.0",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.6.0/schedule-0.6.0.wlpkg.gz",
          "sizeBytes": 93322,
          "sha256": "ab817409e21be8d88a1f4271dd0e2cac5ce01bd9ebc3353b91bfd834779a082b",
          "dependencies": {},
          "bundledPluginIds": [
            "schedule/weather"
          ]
        },
        {
          "version": "0.4.0",
          "hostRange": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-schedule/releases/download/v0.4.0/schedule-0.4.0-win32-x64.wlpkg.gz",
          "sizeBytes": 70971,
          "sha256": "a7dbbe859a38d42d5c69b06f4d11187dcb57af60a1e268f74f881f1f0e63019e",
          "dependencies": {},
          "bundledPluginIds": [
            "schedule/weather"
          ]
        }
      ]
    },
    {
      "id": "voice",
      "version": "0.15.0",
      "name": "语音模块",
      "author": "FelixTaXk",
      "description": "管理音色库，合成语音并转换歌声。一键安装包含说话和唱歌两个子插件。使用本机语音引擎时，还需在插件设置中单独部署。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-voice",
      "installation": "https://github.com/FelixTaXk/whalelife-community-voice/blob/main/README.md#手动安装",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-voice/issues",
      "dependencies": [],
      "collected": "2026-11-21",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.15.0",
          "hostRange": "0.1.2",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-voice/releases/download/v0.15.0/voice-0.15.0-win32-x64.wlpkg.gz",
          "sizeBytes": 78040,
          "sha256": "de7e4a4942fb9f0ae3538a88d7dd4b26ca1082fc1dec3a85eefcf16bdecf554c",
          "dependencies": {},
          "bundledPluginIds": [
            "voice/speak",
            "voice/sing"
          ]
        },
        {
          "version": "0.15.0",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-voice/releases/download/v0.15.0/voice-0.15.0-win32-x64.wlpkg.gz",
          "sizeBytes": 78040,
          "sha256": "de7e4a4942fb9f0ae3538a88d7dd4b26ca1082fc1dec3a85eefcf16bdecf554c",
          "dependencies": {},
          "bundledPluginIds": [
            "voice/speak",
            "voice/sing"
          ]
        },
        {
          "version": "0.15.0",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-voice/releases/download/v0.15.0/voice-0.15.0-win32-x64.wlpkg.gz",
          "sizeBytes": 78040,
          "sha256": "de7e4a4942fb9f0ae3538a88d7dd4b26ca1082fc1dec3a85eefcf16bdecf554c",
          "dependencies": {},
          "bundledPluginIds": [
            "voice/speak",
            "voice/sing"
          ]
        },
        {
          "version": "0.13.1",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-voice/releases/download/v0.13.1/voice-0.13.1-win32-x64.wlpkg.gz",
          "sizeBytes": 77210,
          "sha256": "f5909e2fb7e5d0fc835c9f65bafd7a12cbe6916cac8259a3a8356b075ac70e5b",
          "dependencies": {},
          "bundledPluginIds": [
            "voice/speak",
            "voice/sing"
          ]
        },
        {
          "version": "0.9.4",
          "hostRange": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-voice/releases/download/v0.9.4/voice-0.9.4-win32-x64.wlpkg.gz",
          "sizeBytes": 72070,
          "sha256": "1614142302ac180d767b6d9959447ec6c7b139e3a62b5d8b6ac2e0d815e5379d",
          "dependencies": {},
          "bundledPluginIds": [
            "voice/sing",
            "voice/speak"
          ]
        }
      ]
    },
    {
      "id": "studio",
      "version": "0.2.27",
      "name": "画室",
      "author": "FelixTaXk",
      "description": "用本地 ComfyUI、SD-WebUI 或兼容接口生成图片，附带视频、提示词小抄、姿势和表情包工坊。看图、绘制蒙版和制作字幕表情需 Python 和 Pillow。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-studio",
      "installation": "https://github.com/FelixTaXk/whalelife-community-studio/blob/e95e6269b02c473284b0880853c1976611f21672/README.md",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-studio/issues",
      "dependencies": [],
      "collected": "2026-11-21",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.2.27",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.27/studio-0.2.27-win32-x64.wlpkg.gz",
          "sizeBytes": 286913,
          "sha256": "1cde57124c7ee2c702d98c478e02fdedad7bbdb6ec6c4136c75c3eb75587ae09",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/meme",
            "studio/pose",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.27",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.27/studio-0.2.27-win32-x64.wlpkg.gz",
          "sizeBytes": 286913,
          "sha256": "1cde57124c7ee2c702d98c478e02fdedad7bbdb6ec6c4136c75c3eb75587ae09",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/meme",
            "studio/pose",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.27",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.27/studio-0.2.27-win32-x64.wlpkg.gz",
          "sizeBytes": 286913,
          "sha256": "1cde57124c7ee2c702d98c478e02fdedad7bbdb6ec6c4136c75c3eb75587ae09",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/meme",
            "studio/pose",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.26",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.26/studio-0.2.26-win32-x64.wlpkg.gz",
          "sizeBytes": 285506,
          "sha256": "3cd10e9e99aa27266487272885ca45bd7240088e974cd6341000eb25bdcc8711",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/meme",
            "studio/pose",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.15",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.15/studio-0.2.15-win32-x64.wlpkg.gz",
          "sizeBytes": 155912,
          "sha256": "aa8236ec1a3ad6178e1c9f01dbd2ce5f13dfd81ccffab20b62252e840f5cf81d",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.6",
          "hostRange": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.6/studio-0.2.6-win32-x64.wlpkg.gz",
          "sizeBytes": 141194,
          "sha256": "3c828e541ecdd8f168545cccfed2a6c3872dce67fa4f4ceb05be02eaa41d5fb6",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/promptkit",
            "studio/video"
          ]
        },
        {
          "version": "0.2.2",
          "hostRange": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-studio/releases/download/v0.2.2/studio-0.2.2-win32-x64.wlpkg.gz",
          "sizeBytes": 120344,
          "sha256": "c6e37794d7fe77617ca4344e8d6a9a11c2b9c73fcb5164044b0e51abb0871767",
          "dependencies": {},
          "bundledPluginIds": [
            "studio/image",
            "studio/promptkit",
            "studio/video"
          ]
        }
      ]
    },
    {
      "id": "thinking-space",
      "version": "0.6.11",
      "name": "思维空间",
      "author": "SSSSmallSlimeSmile",
      "description": "把多个插件的工具组合成可重复运行的技能，在技能库或画布中编辑和试跑。",
      "repository": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space",
      "installation": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/blob/523f4586267f544c997a78084628acc6d45320da/README.md#装",
      "feedback": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/issues",
      "dependencies": [],
      "collected": "2026-11-21",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.6.11",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.11/thinking-space-0.6.11.wlpkg.gz",
          "sizeBytes": 398771,
          "sha256": "2578cddbfb8a7cf81711d13ffed2fa98df6152a49123c4ecaa35696b4dd21a1a",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.11",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.11/thinking-space-0.6.11.wlpkg.gz",
          "sizeBytes": 398771,
          "sha256": "2578cddbfb8a7cf81711d13ffed2fa98df6152a49123c4ecaa35696b4dd21a1a",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.11",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.11/thinking-space-0.6.11.wlpkg.gz",
          "sizeBytes": 398771,
          "sha256": "2578cddbfb8a7cf81711d13ffed2fa98df6152a49123c4ecaa35696b4dd21a1a",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.10",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.10/thinking-space-0.6.10.wlpkg.gz",
          "sizeBytes": 336409,
          "sha256": "9bc67d8d5d478a00f97108e0a9ca44170663079baa32bcc338641fb83d94f28d",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.10/thinking-space-0.6.10.wlpkg.gz",
          "sizeBytes": 336409,
          "sha256": "9bc67d8d5d478a00f97108e0a9ca44170663079baa32bcc338641fb83d94f28d",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.10/thinking-space-0.6.10.wlpkg.gz",
          "sizeBytes": 336409,
          "sha256": "9bc67d8d5d478a00f97108e0a9ca44170663079baa32bcc338641fb83d94f28d",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.9",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.9/thinking-space-0.6.9.wlpkg.gz",
          "sizeBytes": 304409,
          "sha256": "4f4b2b2274bd65253f23ba2ea14c9f99d340327528b21fa85f9e11062ce77229",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.9",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.9/thinking-space-0.6.9.wlpkg.gz",
          "sizeBytes": 304409,
          "sha256": "4f4b2b2274bd65253f23ba2ea14c9f99d340327528b21fa85f9e11062ce77229",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.6.9",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.6.9/thinking-space-0.6.9.wlpkg.gz",
          "sizeBytes": 304409,
          "sha256": "4f4b2b2274bd65253f23ba2ea14c9f99d340327528b21fa85f9e11062ce77229",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.5.5",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.5.5/thinking-space-0.5.5.wlpkg.gz",
          "sizeBytes": 268474,
          "sha256": "e2bfa1344f27d2cd43bfaf3013836b212ca0f7e994ac00d2e6b9ff641df75934",
          "dependencies": {},
          "bundledPluginIds": [
            "thinking-space/canvas",
            "thinking-space/comfy-bridge",
            "thinking-space/shells"
          ]
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.1.0/thinking-space-0.1.0.wlpkg.gz",
          "sizeBytes": 235194,
          "sha256": "0c75ad7c9a1bbd8b9764b883c6441032d69c4805086807d165053b91f354bf44",
          "dependencies": {}
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space/releases/download/v0.1.0/thinking-space-0.1.0.wlpkg.gz",
          "sizeBytes": 235194,
          "sha256": "0c75ad7c9a1bbd8b9764b883c6441032d69c4805086807d165053b91f354bf44",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/2ba5235be49897bb0388402d7256128ae59cc85439d7d079b98440928ee825bb.png"
    },
    {
      "id": "surf/douyin",
      "version": "0.4.10",
      "name": "抖音",
      "author": "FelixTaXk",
      "description": "在「网上冲浪」里浏览抖音推荐、搜索视频、观看片段、阅读评论并参与互动。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-douyin",
      "installation": "https://github.com/FelixTaXk/whalelife-community-douyin/blob/4ab745585847558bdfc04cd62d195e617d993c1c/README.md#装在哪",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-douyin/issues",
      "dependencies": [
        "surf"
      ],
      "collected": "2026-11-22",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.4.10",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "parentCompatibility": "minimum",
          "dependencies": {
            "surf": "0.1.1"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-douyin/releases/download/v0.4.10/douyin-0.4.10-win32-x64.wlpkg.gz",
          "sha256": "d18d322e3fec1831c4ff6c8bd103bfb6d61dc19d6a0c95104ce8b7a2de56aad7",
          "sizeBytes": 99596
        },
        {
          "version": "0.4.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "parentCompatibility": "minimum",
          "dependencies": {
            "surf": "0.1.1"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-douyin/releases/download/v0.4.10/douyin-0.4.10-win32-x64.wlpkg.gz",
          "sha256": "d18d322e3fec1831c4ff6c8bd103bfb6d61dc19d6a0c95104ce8b7a2de56aad7",
          "sizeBytes": 99596
        },
        {
          "version": "0.4.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "parentCompatibility": "minimum",
          "dependencies": {
            "surf": "0.1.1"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-douyin/releases/download/v0.4.10/douyin-0.4.10-win32-x64.wlpkg.gz",
          "sha256": "d18d322e3fec1831c4ff6c8bd103bfb6d61dc19d6a0c95104ce8b7a2de56aad7",
          "sizeBytes": 99596
        },
        {
          "version": "0.1.6",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "parentCompatibility": "minimum",
          "dependencies": {
            "surf": "0.1.1"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-douyin/releases/download/v0.1.6/douyin-0.1.6-win32-x64.wlpkg.gz",
          "sha256": "b6bdf880b0c37174b563957cff4def18b939291a0a2d18a90e758ea4a0f90848",
          "sizeBytes": 74042
        },
        {
          "version": "0.1.5",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-douyin/releases/download/v0.1.5/douyin-0.1.5-win32-x64.wlpkg.gz",
          "sizeBytes": 71636,
          "sha256": "bbb7d08f099a320573c426c975bb49a7c56faa25c63df322b794ee63668039bf",
          "parentCompatibility": "minimum",
          "dependencies": {
            "surf": "0.1.1"
          }
        }
      ]
    },
    {
      "id": "qq/group",
      "version": "0.6.10",
      "name": "QQ 群聊",
      "author": "FelixTaXk",
      "description": "为 QQ 添加群聊，可按群设置回复方式和人格，管理群友标签、引用消息和群语音。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-qq-group",
      "installation": "https://github.com/FelixTaXk/whalelife-community-qq-group/blob/e84f673d2a24ab3e97ef8efabecf8b9c82519995/README.md",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-qq-group/issues",
      "dependencies": [
        "qq"
      ],
      "collected": "2026-11-22",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.6.10",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {
            "qq": "0.24.0"
          },
          "parentCompatibility": "minimum",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-qq-group/releases/download/v0.6.10/qq-group-0.6.10-win32-x64.wlpkg.gz",
          "sha256": "4d298a9a1f637ee4c564e5a93afd4258a0e226af6fb27e85fbe4f396277fae5b",
          "sizeBytes": 49302
        },
        {
          "version": "0.6.10",
          "arch": "x64",
          "platform": "linux",
          "hostRange": "0.1.27",
          "dependencies": {
            "qq": "0.29.0"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-qq-group/releases/download/v0.6.10/qq-group-0.6.10-win32-x64.wlpkg.gz",
          "sizeBytes": 49302,
          "sha256": "4d298a9a1f637ee4c564e5a93afd4258a0e226af6fb27e85fbe4f396277fae5b",
          "parentCompatibility": "minimum"
        },
        {
          "version": "0.6.10",
          "arch": "arm64",
          "platform": "linux",
          "hostRange": "0.1.27",
          "dependencies": {
            "qq": "0.29.0"
          },
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-qq-group/releases/download/v0.6.10/qq-group-0.6.10-win32-x64.wlpkg.gz",
          "sizeBytes": 49302,
          "sha256": "4d298a9a1f637ee4c564e5a93afd4258a0e226af6fb27e85fbe4f396277fae5b",
          "parentCompatibility": "minimum"
        }
      ]
    },
    {
      "id": "discord",
      "version": "1.0.2",
      "name": "Discord 文字聊天",
      "author": "Tawake1",
      "description": "在 Discord 私信、频道和讨论串中聊天，支持引用回复、绑定网页会话、暂停频道和可选识图。随包语音组件适用于 Windows x64 和 Linux x64（glibc）。",
      "repository": "https://github.com/Tawake1/whalelife-plugin-discord",
      "installation": "https://github.com/Tawake1/whalelife-plugin-discord/blob/8b1514c1901882c52fbba3c041b73412fdc60896/README.md#安装",
      "feedback": "https://github.com/Tawake1/whalelife-plugin-discord/issues",
      "dependencies": [],
      "collected": "2026-11-23",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "1.0.2",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.2/discord-1.0.2.wlpkg.gz",
          "sizeBytes": 6025076,
          "sha256": "e17039c717bc222da2c8d454bd234831e3fd059e5cc587fa202d53334dfe8072"
        },
        {
          "version": "1.0.2",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.2/discord-1.0.2.wlpkg.gz",
          "sizeBytes": 6025076,
          "sha256": "e17039c717bc222da2c8d454bd234831e3fd059e5cc587fa202d53334dfe8072"
        },
        {
          "version": "1.0.2",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.2/discord-1.0.2.wlpkg.gz",
          "sizeBytes": 6025076,
          "sha256": "e17039c717bc222da2c8d454bd234831e3fd059e5cc587fa202d53334dfe8072"
        },
        {
          "version": "1.0.1",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.1/discord-1.0.1.wlpkg.gz",
          "sizeBytes": 6010352,
          "sha256": "94c539698782331be63e0df7275286b429e1ced470c5c85ded42aace19314f3b"
        },
        {
          "version": "1.0.1",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.1/discord-1.0.1.wlpkg.gz",
          "sizeBytes": 6010352,
          "sha256": "94c539698782331be63e0df7275286b429e1ced470c5c85ded42aace19314f3b"
        },
        {
          "version": "1.0.1",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v1.0.1/discord-1.0.1.wlpkg.gz",
          "sizeBytes": 6010352,
          "sha256": "94c539698782331be63e0df7275286b429e1ced470c5c85ded42aace19314f3b"
        },
        {
          "version": "0.7.4",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.4/discord-0.7.4.wlpkg.gz",
          "sizeBytes": 5930965,
          "sha256": "ce89cafa50d847b755e490ef689fbcd53f9c042d7a0176e823b563e697a0f467"
        },
        {
          "version": "0.7.4",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.4/discord-0.7.4.wlpkg.gz",
          "sizeBytes": 5930965,
          "sha256": "ce89cafa50d847b755e490ef689fbcd53f9c042d7a0176e823b563e697a0f467"
        },
        {
          "version": "0.7.4",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.4/discord-0.7.4.wlpkg.gz",
          "sizeBytes": 5930965,
          "sha256": "ce89cafa50d847b755e490ef689fbcd53f9c042d7a0176e823b563e697a0f467"
        },
        {
          "version": "0.7.3",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.3/discord-0.7.3.wlpkg.gz",
          "sizeBytes": 5849352,
          "sha256": "2e799da2b952cb832bd615e40655baac9233ec4a82c3e3c055317984ac9912bd"
        },
        {
          "version": "0.7.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.3/discord-0.7.3.wlpkg.gz",
          "sizeBytes": 5849352,
          "sha256": "2e799da2b952cb832bd615e40655baac9233ec4a82c3e3c055317984ac9912bd"
        },
        {
          "version": "0.7.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.3/discord-0.7.3.wlpkg.gz",
          "sizeBytes": 5849352,
          "sha256": "2e799da2b952cb832bd615e40655baac9233ec4a82c3e3c055317984ac9912bd"
        },
        {
          "version": "0.7.1",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.1/discord-0.7.1.wlpkg.gz",
          "sizeBytes": 5844212,
          "sha256": "bb66289af3eded8aac08e0685339fb6d8cdd05af3dff99440d80482ac12db9aa"
        },
        {
          "version": "0.7.0",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.7.0/discord-0.7.0.wlpkg.gz",
          "sizeBytes": 5830955,
          "sha256": "4406aa589c736e4ba018ebb64c9da1c3ae26e964e0830ac004b5e4793144b3cf"
        },
        {
          "version": "0.6.0",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.6.0/discord-0.6.0.wlpkg.gz",
          "sizeBytes": 3362138,
          "sha256": "5d3017bff3f0e655fa50454b419ad423db51ae26e4cb33685553f3029af905e6"
        },
        {
          "version": "0.5.1",
          "hostRange": ">=0.1.1 <=0.1.2",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/Tawake1/whalelife-plugin-discord/releases/download/v0.5.1/discord-0.5.1.wlpkg.gz",
          "sizeBytes": 3351727,
          "sha256": "dba33462bc634eb12f28046d3d557597af90ba12507d47adce1b44596dee825e"
        }
      ]
    },
    {
      "id": "chime",
      "version": "0.3.1",
      "name": "提示音",
      "author": "SSSSmallSlimeSmile",
      "description": "回复写入记录后在本机播放提示音，可按回合时长和渠道筛选。Linux 需安装 paplay、aplay、ffplay 或 mpv。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime/blob/46d30329d65bb5083a67a1a1352782b830cae848/README.md#怎么装",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime/issues",
      "dependencies": [],
      "collected": "2026-11-24",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.3.1",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime/releases/download/v0.3.1/chime-0.3.1.wlpkg.gz",
          "sha256": "2e97d5fbd2b142c49a3a0dc89971c36eb32d088889cdd08744e29c59985604c6",
          "sizeBytes": 250309
        },
        {
          "version": "0.3.1",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime/releases/download/v0.3.1/chime-0.3.1.wlpkg.gz",
          "sha256": "2e97d5fbd2b142c49a3a0dc89971c36eb32d088889cdd08744e29c59985604c6",
          "sizeBytes": 250309
        },
        {
          "version": "0.3.0",
          "hostRange": ">=0.1.3 <0.2.0",
          "platform": "win32",
          "arch": "x64",
          "dependencies": {},
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime/releases/download/v0.3.0/chime-0.3.0.wlpkg.gz",
          "sha256": "d0f49f302a2eb3f908a1eb7887b41c6dca73020c88b758c4d23c4f3546beab47",
          "sizeBytes": 217758
        }
      ],
      "icon": "assets/community-icons/ce9c00a8750a790c39428fc3141d79afbb4da5796ab288d00ec1aa266b91937b.png"
    },
    {
      "id": "ledger",
      "version": "0.3.4",
      "name": "账本",
      "author": "SSSSmallSlimeSmile",
      "description": "按天统计模型请求用量，并与宿主账本只读对账。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/blob/513d5d9e64b2ef82da94aef129caafde3683bff7/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/issues",
      "dependencies": [],
      "collected": "2026-11-25",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.3.4",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.3.4/ledger-0.3.4.wlpkg.gz",
          "sizeBytes": 85317,
          "sha256": "10b69f2f5020b27315ad031f910a466aac991c3a376b0cffb7821debb75786ae",
          "dependencies": {}
        },
        {
          "version": "0.3.4",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.3.4/ledger-0.3.4.wlpkg.gz",
          "sizeBytes": 85317,
          "sha256": "10b69f2f5020b27315ad031f910a466aac991c3a376b0cffb7821debb75786ae",
          "dependencies": {}
        },
        {
          "version": "0.3.4",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.3.4/ledger-0.3.4.wlpkg.gz",
          "sizeBytes": 85317,
          "sha256": "10b69f2f5020b27315ad031f910a466aac991c3a376b0cffb7821debb75786ae",
          "dependencies": {}
        },
        {
          "version": "0.2.3",
          "hostRange": "0.1.3",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.2.3/ledger-0.2.3.wlpkg.gz",
          "sizeBytes": 28520,
          "sha256": "ca905968215de6056d22d7a807d9ec560889ef04a244b562fcd2a72cb7885647",
          "dependencies": {}
        },
        {
          "version": "0.2.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.2.3/ledger-0.2.3.wlpkg.gz",
          "sizeBytes": 28520,
          "sha256": "ca905968215de6056d22d7a807d9ec560889ef04a244b562fcd2a72cb7885647",
          "dependencies": {}
        },
        {
          "version": "0.2.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger/releases/download/v0.2.3/ledger-0.2.3.wlpkg.gz",
          "sizeBytes": 28520,
          "sha256": "ca905968215de6056d22d7a807d9ec560889ef04a244b562fcd2a72cb7885647",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/ce7e687810df0c35b0ad3f56cb9a145718e5758e209feac14a8d406421ad1d01.png"
    },
    {
      "id": "peek",
      "version": "0.1.11",
      "name": "看屏",
      "author": "SSSSmallSlimeSmile",
      "description": "按画面变化取帧，也可查看本地动图和图片。需要 Python 3、Pillow 和 NumPy。Linux 抓屏需 X11 和 mss，仅支持整屏。旧宿主若提示 shots 目录归属，请先停用并备份旧截图，迁到 data/shots 时请勿覆盖已有文件。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/blob/a80c87eb1d3d028dc20b45f87183ca51b63cc8a9/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/issues",
      "dependencies": [],
      "collected": "2026-11-26",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.1.11",
          "hostRange": "0.1.5",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.11/peek-0.1.11.wlpkg.gz",
          "sizeBytes": 116911,
          "sha256": "2192aa845d5a133b6a06f47933ac76472def476a583a445d86667caa95810cf9",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.11",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.11/peek-0.1.11.wlpkg.gz",
          "sizeBytes": 116911,
          "sha256": "2192aa845d5a133b6a06f47933ac76472def476a583a445d86667caa95810cf9",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.10",
          "hostRange": "0.1.5",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.10/peek-0.1.10.wlpkg.gz",
          "sizeBytes": 116159,
          "sha256": "b13e0e90ad39c02c823d1837a66549453dc57e8b1d764261a4205a4f972fa099",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.10",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.10/peek-0.1.10.wlpkg.gz",
          "sizeBytes": 116159,
          "sha256": "b13e0e90ad39c02c823d1837a66549453dc57e8b1d764261a4205a4f972fa099",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.9",
          "hostRange": "0.1.5",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.9/peek-0.1.9.wlpkg.gz",
          "sizeBytes": 115558,
          "sha256": "80d0f982307daa6170bc4109389ab760b1ea78726791786c4a586c3304ea5d05",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.9",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.9/peek-0.1.9.wlpkg.gz",
          "sizeBytes": 115558,
          "sha256": "80d0f982307daa6170bc4109389ab760b1ea78726791786c4a586c3304ea5d05",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        },
        {
          "version": "0.1.7",
          "hostRange": "0.1.5",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek/releases/download/v0.1.7/peek-0.1.7.wlpkg.gz",
          "sizeBytes": 89463,
          "sha256": "a4c167813e076ada5b9dcb53041a4803d5453bbca2020f38a2d49eb97ba0b494",
          "dependencies": {},
          "runtimePaths": [
            "shots"
          ]
        }
      ],
      "icon": "assets/community-icons/fad2750603b795d191b3a5dcdfd01b42f49f129b777aee8d18e385e9fccd28ac.png"
    },
    {
      "id": "search-engine",
      "name": "搜索引擎",
      "version": "0.4.3",
      "author": "SSSSmallSlimeSmile",
      "description": "聚合公开网页搜索，支持翻页、正文阅读和学术检索。可配置搜索来源，来源域名须能解析到公网地址。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine/blob/v0.4.3/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine/issues",
      "dependencies": [],
      "collected": "2026-11-28",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.4.3",
          "hostRange": "0.1.6",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine/releases/download/v0.4.3/search-engine-0.4.3.wlpkg.gz",
          "sizeBytes": 1695575,
          "sha256": "5ee6b5e2f70b603330fd400391ebe0f1428f2ebe333cd35a0e2a3cb0ae471412",
          "dependencies": {}
        },
        {
          "version": "0.4.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine/releases/download/v0.4.3/search-engine-0.4.3.wlpkg.gz",
          "sizeBytes": 1695575,
          "sha256": "5ee6b5e2f70b603330fd400391ebe0f1428f2ebe333cd35a0e2a3cb0ae471412",
          "dependencies": {}
        },
        {
          "version": "0.4.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine/releases/download/v0.4.3/search-engine-0.4.3.wlpkg.gz",
          "sizeBytes": 1695575,
          "sha256": "5ee6b5e2f70b603330fd400391ebe0f1428f2ebe333cd35a0e2a3cb0ae471412",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/814c5d80fa5d690d9bc38c16c9e88d7410741cde5e7895abec3164ec7e710300.png"
    },
    {
      "id": "voice-gsv",
      "name": "嗓子 · GSV",
      "version": "0.8.13",
      "author": "SSSSmallSlimeSmile",
      "description": "使用 GSV.CPP 合成中文语音，支持本地引擎、参考音和朗读。需按说明安装完整引擎并配置音色。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/blob/5f19a166331baf52015da218a9c8352d5cb5a2bb/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/issues",
      "dependencies": [],
      "collected": "2026-12-04",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.8.13",
          "hostRange": "0.1.26",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.8.13/voice-gsv-0.8.13.wlpkg.gz",
          "sizeBytes": 606845,
          "sha256": "a11e237c0e3eb731939e8b4eb0feb3e858ad15d672093cb2404644fcc86a7975",
          "dependencies": {}
        },
        {
          "version": "0.8.13",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.8.13/voice-gsv-0.8.13.wlpkg.gz",
          "sizeBytes": 606845,
          "sha256": "a11e237c0e3eb731939e8b4eb0feb3e858ad15d672093cb2404644fcc86a7975",
          "dependencies": {}
        },
        {
          "version": "0.8.13",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.8.13/voice-gsv-0.8.13.wlpkg.gz",
          "sizeBytes": 606845,
          "sha256": "a11e237c0e3eb731939e8b4eb0feb3e858ad15d672093cb2404644fcc86a7975",
          "dependencies": {}
        },
        {
          "version": "0.7.19",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.19/voice-gsv-0.7.19.wlpkg.gz",
          "sizeBytes": 569893,
          "sha256": "48839b721797c3958b6bdbb049d68c0f7f2f781a3a5040d39200fdc4949d2d42",
          "dependencies": {}
        },
        {
          "version": "0.7.19",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.19/voice-gsv-0.7.19.wlpkg.gz",
          "sizeBytes": 569893,
          "sha256": "48839b721797c3958b6bdbb049d68c0f7f2f781a3a5040d39200fdc4949d2d42",
          "dependencies": {}
        },
        {
          "version": "0.7.19",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.19/voice-gsv-0.7.19.wlpkg.gz",
          "sizeBytes": 569893,
          "sha256": "48839b721797c3958b6bdbb049d68c0f7f2f781a3a5040d39200fdc4949d2d42",
          "dependencies": {}
        },
        {
          "version": "0.7.17",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.17/voice-gsv-0.7.17.wlpkg.gz",
          "sizeBytes": 566883,
          "sha256": "5a92177848d9ac62887064e537ea6094c4a895fedd74b1f7f05f8a2694ddc2ee",
          "dependencies": {}
        },
        {
          "version": "0.7.17",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.17/voice-gsv-0.7.17.wlpkg.gz",
          "sizeBytes": 566883,
          "sha256": "5a92177848d9ac62887064e537ea6094c4a895fedd74b1f7f05f8a2694ddc2ee",
          "dependencies": {}
        },
        {
          "version": "0.7.17",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.17/voice-gsv-0.7.17.wlpkg.gz",
          "sizeBytes": 566883,
          "sha256": "5a92177848d9ac62887064e537ea6094c4a895fedd74b1f7f05f8a2694ddc2ee",
          "dependencies": {}
        },
        {
          "version": "0.7.16",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.16/voice-gsv-0.7.16.wlpkg.gz",
          "sizeBytes": 566485,
          "sha256": "0a228196b2589f38c8ca9a13cd2576ef1d15a3233f91941c83cac9d7173020a3",
          "dependencies": {}
        },
        {
          "version": "0.7.10",
          "hostRange": "0.1.6",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.7.10/voice-gsv-0.7.10.wlpkg.gz",
          "sizeBytes": 546282,
          "sha256": "d0f9abe865f1a5e747371903ebc43a4139b3cc883c536c491dda2a61c94e4137",
          "dependencies": {}
        },
        {
          "version": "0.6.1",
          "hostRange": "0.1.6",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv/releases/download/v0.6.1/voice-gsv-0.6.1.wlpkg.gz",
          "sizeBytes": 471061,
          "sha256": "9eda30bfaeeb3fd815aae88fc86e4dbd193bb8e5ae28b78ee03e8d1ff8207dec",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/6dc36ebfe8c54214047cf6dc4e2d7c99fee5961f78395025be57c192b55b24d2.png"
    },
    {
      "id": "ear",
      "name": "耳朵",
      "version": "0.1.17",
      "author": "SSSSmallSlimeSmile",
      "description": "把语音转为文字并投递到选定会话，可选语音回读。需要 Python 和麦克风，F9 全局热键仅支持 Windows。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/blob/2eb813e58d00c256cc8d3d690ed338b30ee8d881/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/issues",
      "dependencies": [],
      "collected": "2026-12-09",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.1.17",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/releases/download/v0.1.17/ear-0.1.17.wlpkg.gz",
          "sizeBytes": 84436,
          "sha256": "ddcfc35aa385e29d3fc54e8c42dd551fb3b99f794c51d296a030a1397feab9c5",
          "dependencies": {}
        },
        {
          "version": "0.1.17",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/releases/download/v0.1.17/ear-0.1.17.wlpkg.gz",
          "sizeBytes": 84436,
          "sha256": "ddcfc35aa385e29d3fc54e8c42dd551fb3b99f794c51d296a030a1397feab9c5",
          "dependencies": {}
        },
        {
          "version": "0.1.16",
          "hostRange": "0.1.6",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/releases/download/v0.1.16/ear-0.1.16.wlpkg.gz",
          "sizeBytes": 84081,
          "sha256": "616f5a5738324f33c01cfe63e0a28189c55ed1a745631612aa46197b3f26a770",
          "dependencies": {}
        },
        {
          "version": "0.1.15",
          "hostRange": "0.1.6",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear/releases/download/v0.1.15/ear-0.1.15.wlpkg.gz",
          "sizeBytes": 49856,
          "sha256": "ff553b70f858559f7e6fbb627357f7087d7596aa5d0e59a471aa314c82de06af",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/ebef7b0ef164a777148083ba0e9364edd8c3ad6dff3d7792d745571a6ece1a9a.png"
    },
    {
      "id": "games/three-old-cards",
      "name": "三张旧牌",
      "version": "0.13.3",
      "author": "handsomebigboy",
      "description": "在游戏平台与当前人格进行 48 张牌、8 座堡垒的推理对局，按人格保存战绩。",
      "repository": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards",
      "installation": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/blob/eca7192c66e0e223083221d25f7b7b9dd874b8e7/README.md",
      "feedback": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/issues",
      "dependencies": [
        "games"
      ],
      "collected": "2026-12-11",
      "stars": 1,
      "verifiedReleases": [
        {
          "version": "0.13.3",
          "hostRange": "0.1.13",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.13.3/three-old-cards-0.13.3.wlpkg.gz",
          "sizeBytes": 83181,
          "sha256": "665f79ef36a2e7f3d08f9ef0577efd2d4357611a702369cf0f9a8e41056b1355",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.13.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.13.3/three-old-cards-0.13.3.wlpkg.gz",
          "sizeBytes": 83181,
          "sha256": "665f79ef36a2e7f3d08f9ef0577efd2d4357611a702369cf0f9a8e41056b1355",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.13.3",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.13.3/three-old-cards-0.13.3.wlpkg.gz",
          "sizeBytes": 83181,
          "sha256": "665f79ef36a2e7f3d08f9ef0577efd2d4357611a702369cf0f9a8e41056b1355",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.12.10",
          "hostRange": "0.1.13",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.12.10/three-old-cards-0.12.10.wlpkg.gz",
          "sizeBytes": 82689,
          "sha256": "d469b19832916c7dbca9291861a97bdf77c4a64a1ee44bb5ea623622a0940a4c",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.12.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.12.10/three-old-cards-0.12.10.wlpkg.gz",
          "sizeBytes": 82689,
          "sha256": "d469b19832916c7dbca9291861a97bdf77c4a64a1ee44bb5ea623622a0940a4c",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.12.10",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.12.10/three-old-cards-0.12.10.wlpkg.gz",
          "sizeBytes": 82689,
          "sha256": "d469b19832916c7dbca9291861a97bdf77c4a64a1ee44bb5ea623622a0940a4c",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        },
        {
          "version": "0.8.0",
          "hostRange": "0.1.13",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/handsomebigboy/whalelife-plugin-three-old-cards/releases/download/v0.8.0/three-old-cards-0.8.0.wlpkg.gz",
          "sizeBytes": 68786,
          "sha256": "9fd30a91faab48ddff9ff24f3bc7ff6522682c392417584e5f30c83733190e02",
          "parentCompatibility": "minimum",
          "dependencies": {
            "games": "0.1.14"
          }
        }
      ]
    },
    {
      "id": "qqbot",
      "name": "QQ 官方机器人",
      "version": "0.0.11",
      "author": "YlovexLN",
      "description": "通过 QQ 开放平台 Bot API v2 接入单聊与群聊，在控制台配置凭证、分段发送和白名单。",
      "repository": "https://github.com/YlovexLN/whalelife-plugin-qqbot",
      "installation": "https://github.com/YlovexLN/whalelife-plugin-qqbot/blob/bf443b19880341efb6d0e09c2047181272462d07/README.md",
      "feedback": "https://github.com/YlovexLN/whalelife-plugin-qqbot/issues",
      "dependencies": [],
      "collected": "2026-12-11",
      "stars": 1,
      "verifiedReleases": [
        {
          "version": "0.0.11",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.11/qqbot-0.0.11.wlpkg.gz",
          "sizeBytes": 85879,
          "sha256": "c4142677be766fa6a79459a78cf41d9064bda5c45b047ca1c818de3bdd9692de",
          "dependencies": {}
        },
        {
          "version": "0.0.11",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.11/qqbot-0.0.11.wlpkg.gz",
          "sizeBytes": 85879,
          "sha256": "c4142677be766fa6a79459a78cf41d9064bda5c45b047ca1c818de3bdd9692de",
          "dependencies": {}
        },
        {
          "version": "0.0.11",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.11/qqbot-0.0.11.wlpkg.gz",
          "sizeBytes": 85879,
          "sha256": "c4142677be766fa6a79459a78cf41d9064bda5c45b047ca1c818de3bdd9692de",
          "dependencies": {}
        },
        {
          "version": "0.0.10",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.10/qqbot-0.0.10.wlpkg.gz",
          "sizeBytes": 84506,
          "sha256": "1a7465463dd50d06137037f9dc653df94e378d5c62020e0b52aa82db66a26e76",
          "dependencies": {}
        },
        {
          "version": "0.0.10",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.10/qqbot-0.0.10.wlpkg.gz",
          "sizeBytes": 84506,
          "sha256": "1a7465463dd50d06137037f9dc653df94e378d5c62020e0b52aa82db66a26e76",
          "dependencies": {}
        },
        {
          "version": "0.0.10",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.10/qqbot-0.0.10.wlpkg.gz",
          "sizeBytes": 84506,
          "sha256": "1a7465463dd50d06137037f9dc653df94e378d5c62020e0b52aa82db66a26e76",
          "dependencies": {}
        },
        {
          "version": "0.0.8",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.8/qqbot-0.0.8.wlpkg.gz",
          "sizeBytes": 79040,
          "sha256": "4b1daf5654055dcbd7a0eeecd6da32f0e305d15b4f1089f354bd9776ba105b7c",
          "dependencies": {}
        },
        {
          "version": "0.0.8",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.8/qqbot-0.0.8.wlpkg.gz",
          "sizeBytes": 79040,
          "sha256": "4b1daf5654055dcbd7a0eeecd6da32f0e305d15b4f1089f354bd9776ba105b7c",
          "dependencies": {}
        },
        {
          "version": "0.0.8",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.8/qqbot-0.0.8.wlpkg.gz",
          "sizeBytes": 79040,
          "sha256": "4b1daf5654055dcbd7a0eeecd6da32f0e305d15b4f1089f354bd9776ba105b7c",
          "dependencies": {}
        },
        {
          "version": "0.0.7",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.7/qqbot-0.0.7.wlpkg.gz",
          "sizeBytes": 77736,
          "sha256": "8238a497343b597d36202439232aa63c077cf0f98736e73343ec397765e23df3",
          "dependencies": {}
        },
        {
          "version": "0.0.7",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.7/qqbot-0.0.7.wlpkg.gz",
          "sizeBytes": 77736,
          "sha256": "8238a497343b597d36202439232aa63c077cf0f98736e73343ec397765e23df3",
          "dependencies": {}
        },
        {
          "version": "0.0.7",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.7/qqbot-0.0.7.wlpkg.gz",
          "sizeBytes": 77736,
          "sha256": "8238a497343b597d36202439232aa63c077cf0f98736e73343ec397765e23df3",
          "dependencies": {}
        },
        {
          "version": "0.0.6",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.6/qqbot-0.0.6.wlpkg.gz",
          "sizeBytes": 75861,
          "sha256": "2ffc2d503a051f6b5568d157cc4ea92ada84903147a3e206a581c1b06d025e03",
          "dependencies": {}
        },
        {
          "version": "0.0.6",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.6/qqbot-0.0.6.wlpkg.gz",
          "sizeBytes": 75861,
          "sha256": "2ffc2d503a051f6b5568d157cc4ea92ada84903147a3e206a581c1b06d025e03",
          "dependencies": {}
        },
        {
          "version": "0.0.6",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.6/qqbot-0.0.6.wlpkg.gz",
          "sizeBytes": 75861,
          "sha256": "2ffc2d503a051f6b5568d157cc4ea92ada84903147a3e206a581c1b06d025e03",
          "dependencies": {}
        },
        {
          "version": "0.0.5",
          "hostRange": "0.1.15",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.5/qqbot-0.0.5.wlpkg.gz",
          "sizeBytes": 68900,
          "sha256": "d44e77833ac2eda40526be44b19eadca67ed14ddb8e5e2e3bdf07b165499d829",
          "dependencies": {}
        },
        {
          "version": "0.0.5",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.5/qqbot-0.0.5.wlpkg.gz",
          "sizeBytes": 68900,
          "sha256": "d44e77833ac2eda40526be44b19eadca67ed14ddb8e5e2e3bdf07b165499d829",
          "dependencies": {}
        },
        {
          "version": "0.0.5",
          "hostRange": "0.1.15",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-qqbot/releases/download/v0.0.5/qqbot-0.0.5.wlpkg.gz",
          "sizeBytes": 68900,
          "sha256": "d44e77833ac2eda40526be44b19eadca67ed14ddb8e5e2e3bdf07b165499d829",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "heybox",
      "name": "Heybox (小黑盒)",
      "version": "1.0.5",
      "author": "M0yuii",
      "description": "在小黑盒搜索和阅读帖子，并可使用已登录的浏览器账号发表评论或回复。",
      "repository": "https://github.com/M0yuii/heybox-agent-kit",
      "installation": "https://github.com/M0yuii/heybox-agent-kit/blob/1a45020edb8ba28c32953c96a7967f073255fa89/README.md",
      "feedback": "https://github.com/M0yuii/heybox-agent-kit/issues",
      "dependencies": [],
      "collected": "2026-12-11",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "1.0.5",
          "hostRange": "0.1.13",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/M0yuii/heybox-agent-kit/releases/download/v1.0.5/heybox-1.0.5.wlpkg.gz",
          "sizeBytes": 52280,
          "sha256": "35015f04ac41f3ac6475943bf225703d06d23600e5621f7b41ba9d9ebd42e35c",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "bili-collection",
      "name": "B站合集",
      "version": "0.1.0",
      "author": "ain-ily",
      "description": "输入 B 站视频链接、BV 号或 av 号，查询所属合集的分节、剧集顺序和时长。",
      "repository": "https://github.com/ain-ily/whalelife-plugin-bili-collection",
      "installation": "https://github.com/ain-ily/whalelife-plugin-bili-collection/blob/ab7822d17ecfad76e70a99a3be6da0a3842308b7/README.md",
      "feedback": "https://github.com/ain-ily/whalelife-plugin-bili-collection/issues",
      "dependencies": [],
      "collected": "2026-12-13",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.1.0",
          "hostRange": "0.1.1",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/ain-ily/whalelife-plugin-bili-collection/releases/download/v0.1.0/bili-collection-0.1.0.wlpkg.gz",
          "sizeBytes": 5161,
          "sha256": "3d7359b45f92ef44a9e67e9ff737aa846d34a926466d75993442398d9a262ddd",
          "dependencies": {}
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.1",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/ain-ily/whalelife-plugin-bili-collection/releases/download/v0.1.0/bili-collection-0.1.0.wlpkg.gz",
          "sizeBytes": 5161,
          "sha256": "3d7359b45f92ef44a9e67e9ff737aa846d34a926466d75993442398d9a262ddd",
          "dependencies": {}
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.1",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/ain-ily/whalelife-plugin-bili-collection/releases/download/v0.1.0/bili-collection-0.1.0.wlpkg.gz",
          "sizeBytes": 5161,
          "sha256": "3d7359b45f92ef44a9e67e9ff737aa846d34a926466d75993442398d9a262ddd",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "magpie",
      "name": "Magpie 网关",
      "version": "0.0.3",
      "author": "YlovexLN",
      "description": "连接 Magpie 网关，查看模型目录、诊断连接、搜索网页，并在对话中使用 MCP Hub 工具。",
      "repository": "https://github.com/YlovexLN/whalelife-plugin-magpie",
      "installation": "https://github.com/YlovexLN/whalelife-plugin-magpie/blob/17d32e633c6f3739ff3dc5b52a435deb82275914/README.md",
      "feedback": "https://github.com/YlovexLN/whalelife-plugin-magpie/issues",
      "dependencies": [],
      "collected": "2026-12-14",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.0.3",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.3/magpie-0.0.3.wlpkg.gz",
          "sizeBytes": 56969,
          "sha256": "09430f9458cbcb48d77062a714363d7d3e37b65f547bece5cad8efc53535d99e",
          "dependencies": {}
        },
        {
          "version": "0.0.3",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.3/magpie-0.0.3.wlpkg.gz",
          "sizeBytes": 56969,
          "sha256": "09430f9458cbcb48d77062a714363d7d3e37b65f547bece5cad8efc53535d99e",
          "dependencies": {}
        },
        {
          "version": "0.0.3",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.3/magpie-0.0.3.wlpkg.gz",
          "sizeBytes": 56969,
          "sha256": "09430f9458cbcb48d77062a714363d7d3e37b65f547bece5cad8efc53535d99e",
          "dependencies": {}
        },
        {
          "version": "0.0.2",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.2/magpie-0.0.2.wlpkg.gz",
          "sizeBytes": 54415,
          "sha256": "a333ef3a6afa5191a62653d8f8771bccc3018c2090995a35504f00461dae9e2f",
          "dependencies": {}
        },
        {
          "version": "0.0.2",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.2/magpie-0.0.2.wlpkg.gz",
          "sizeBytes": 54415,
          "sha256": "a333ef3a6afa5191a62653d8f8771bccc3018c2090995a35504f00461dae9e2f",
          "dependencies": {}
        },
        {
          "version": "0.0.2",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.2/magpie-0.0.2.wlpkg.gz",
          "sizeBytes": 54415,
          "sha256": "a333ef3a6afa5191a62653d8f8771bccc3018c2090995a35504f00461dae9e2f",
          "dependencies": {}
        },
        {
          "version": "0.0.1",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.1/magpie-0.0.1.wlpkg.gz",
          "sizeBytes": 52042,
          "sha256": "03e585f41ebb8ab9ecf3613208ecdfd6b1e6de8e1bf5eccfbcc450f4e122982e",
          "dependencies": {}
        },
        {
          "version": "0.0.1",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.1/magpie-0.0.1.wlpkg.gz",
          "sizeBytes": 52042,
          "sha256": "03e585f41ebb8ab9ecf3613208ecdfd6b1e6de8e1bf5eccfbcc450f4e122982e",
          "dependencies": {}
        },
        {
          "version": "0.0.1",
          "hostRange": "0.1.20",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/YlovexLN/whalelife-plugin-magpie/releases/download/v0.0.1/magpie-0.0.1.wlpkg.gz",
          "sizeBytes": 52042,
          "sha256": "03e585f41ebb8ab9ecf3613208ecdfd6b1e6de8e1bf5eccfbcc450f4e122982e",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "games/duo-rpg",
      "name": "双人跑团",
      "version": "0.2.15",
      "author": "SSSSmallSlimeSmile",
      "description": "在游戏平台与当前人格合作跑团，支持导入和分享世界包。旧版 WhaleLife 可能在更改裁判或开桌设置后暂停升级，遇到提示请先更新 WhaleLife。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/blob/b1cbd3abaa2bf84523356e7d956a4120188d8d15/README.md#安装",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/issues",
      "dependencies": [
        "games"
      ],
      "collected": "2026-12-15",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.2.15",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.15/duo-rpg-0.2.15.wlpkg.gz",
          "sizeBytes": 393364,
          "sha256": "f36c636a4cf182d779390e776063e5d432b5ac889424774ee51f2694de07deb7",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.15",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.15/duo-rpg-0.2.15.wlpkg.gz",
          "sizeBytes": 393364,
          "sha256": "f36c636a4cf182d779390e776063e5d432b5ac889424774ee51f2694de07deb7",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.15",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.15/duo-rpg-0.2.15.wlpkg.gz",
          "sizeBytes": 393364,
          "sha256": "f36c636a4cf182d779390e776063e5d432b5ac889424774ee51f2694de07deb7",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.13",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.13/duo-rpg-0.2.13.wlpkg.gz",
          "sizeBytes": 348769,
          "sha256": "f8e66bcee316d4315ac6653bbb08235ba2c16c6c02624957fe414db8e8556270",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.13",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.13/duo-rpg-0.2.13.wlpkg.gz",
          "sizeBytes": 348769,
          "sha256": "f8e66bcee316d4315ac6653bbb08235ba2c16c6c02624957fe414db8e8556270",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.13",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.13/duo-rpg-0.2.13.wlpkg.gz",
          "sizeBytes": 348769,
          "sha256": "f8e66bcee316d4315ac6653bbb08235ba2c16c6c02624957fe414db8e8556270",
          "dependencies": {
            "games": "0.1.15"
          },
          "mutableJson": [
            "game-settings.json",
            "gm-settings.json"
          ]
        },
        {
          "version": "0.2.12",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.12/duo-rpg-0.2.12.wlpkg.gz",
          "sizeBytes": 324107,
          "sha256": "d67b180b731885c2e03257d6bff4f4b9fd76fc946673dfe792d8175af8d25815",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.12",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.12/duo-rpg-0.2.12.wlpkg.gz",
          "sizeBytes": 324107,
          "sha256": "d67b180b731885c2e03257d6bff4f4b9fd76fc946673dfe792d8175af8d25815",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.12",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.12/duo-rpg-0.2.12.wlpkg.gz",
          "sizeBytes": 324107,
          "sha256": "d67b180b731885c2e03257d6bff4f4b9fd76fc946673dfe792d8175af8d25815",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.11",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.11/duo-rpg-0.2.11.wlpkg.gz",
          "sizeBytes": 321515,
          "sha256": "96e334d1bb35b18ef7763591643758c4d3a303f32d6b115b55c70f6fe29409b7",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.11",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.11/duo-rpg-0.2.11.wlpkg.gz",
          "sizeBytes": 321515,
          "sha256": "96e334d1bb35b18ef7763591643758c4d3a303f32d6b115b55c70f6fe29409b7",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.11",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.11/duo-rpg-0.2.11.wlpkg.gz",
          "sizeBytes": 321515,
          "sha256": "96e334d1bb35b18ef7763591643758c4d3a303f32d6b115b55c70f6fe29409b7",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.8",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.8/duo-rpg-0.2.8.wlpkg.gz",
          "sizeBytes": 318434,
          "sha256": "7f1a65e3c68a3d6dcbf97c1a2d093f87b5b6f28ac97b71c4d44fcef5b1b9ee27",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.8",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.8/duo-rpg-0.2.8.wlpkg.gz",
          "sizeBytes": 318434,
          "sha256": "7f1a65e3c68a3d6dcbf97c1a2d093f87b5b6f28ac97b71c4d44fcef5b1b9ee27",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.8",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.8/duo-rpg-0.2.8.wlpkg.gz",
          "sizeBytes": 318434,
          "sha256": "7f1a65e3c68a3d6dcbf97c1a2d093f87b5b6f28ac97b71c4d44fcef5b1b9ee27",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.5",
          "hostRange": "0.1.16",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.5/duo-rpg-0.2.5.wlpkg.gz",
          "sizeBytes": 289308,
          "sha256": "d4c167c4c7b335495a588ba2044897912f3ab4c46df406ffb66bad7473176d7e",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.5",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.5/duo-rpg-0.2.5.wlpkg.gz",
          "sizeBytes": 289308,
          "sha256": "d4c167c4c7b335495a588ba2044897912f3ab4c46df406ffb66bad7473176d7e",
          "dependencies": {
            "games": "0.1.15"
          }
        },
        {
          "version": "0.2.5",
          "hostRange": "0.1.19",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg/releases/download/v0.2.5/duo-rpg-0.2.5.wlpkg.gz",
          "sizeBytes": 289308,
          "sha256": "d4c167c4c7b335495a588ba2044897912f3ab4c46df406ffb66bad7473176d7e",
          "dependencies": {
            "games": "0.1.15"
          }
        }
      ],
      "icon": "assets/community-icons/1aa793cdc4caf480febbbf7b49d8aeaaf8aaf0676d5a22face4e9b0e9900ee63.png"
    },
    {
      "id": "pond-letter",
      "icon": "assets/community-icons/143c7e609b415d961c469baa35daf803d481506380ed7a99d4079f7e178408e5.png",
      "name": "鱼塘来信",
      "version": "0.1.7",
      "author": "xueheyezi",
      "description": "用 QQ 邮箱让不同的鱼互寄信件，管理鱼友和本地鱼塘。默认由主人确认后寄出，也可按鱼友授权自主发送。需开启 SMTP 和 IMAP，无需 QQ 插件。",
      "repository": "https://github.com/xueheyezi/whalelife-plugin-pond-letter",
      "installation": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/blob/e1e341e6cc2821fc212b0746f6b6570eb6ec3088/README.md",
      "feedback": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/issues",
      "dependencies": [],
      "collected": "2026-12-16",
      "stars": 1,
      "verifiedReleases": [
        {
          "version": "0.1.7",
          "hostRange": "0.1.25",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/releases/download/v0.1.7/pond-letter-0.1.7.wlpkg.gz",
          "sizeBytes": 780703,
          "sha256": "eb4a8abfba6bbf7f704133a25b695ff826117d84d5e2550577c4e68e09aef26d",
          "dependencies": {}
        },
        {
          "version": "0.1.7",
          "hostRange": "0.1.25",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/releases/download/v0.1.7/pond-letter-0.1.7.wlpkg.gz",
          "sizeBytes": 780703,
          "sha256": "eb4a8abfba6bbf7f704133a25b695ff826117d84d5e2550577c4e68e09aef26d",
          "dependencies": {}
        },
        {
          "version": "0.1.4",
          "hostRange": "0.1.25",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/releases/download/v0.1.4/pond-letter-0.1.4.wlpkg.gz",
          "sizeBytes": 754831,
          "sha256": "5e8040a79e81e3e77f660d81e66e83e4fbbae99dbc00a7b6e0d22a80cf4b78c7",
          "dependencies": {}
        },
        {
          "version": "0.1.1",
          "hostRange": "0.1.25",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-pond-letter/releases/download/v0.1.1/pond-letter-0.1.1.wlpkg.gz",
          "sizeBytes": 714504,
          "sha256": "acccbcdda1e3e12084d3055e18afacf8adf0965040232bf9e3d145bc0a95b700",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "agents",
      "name": "无头代理",
      "version": "0.5.1",
      "author": "SSSSmallSlimeSmile",
      "description": "在独立任务里调用本机代理，支持 Codex、DSH、Marvis、Antigravity、WorkBuddy 和 OpenCode。使用前需配置相应客户端或服务。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/blob/0160286c093bc432e874848ffd9b93a54e4e5e1f/README.md",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/issues",
      "dependencies": [],
      "collected": "2026-12-17",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.5.1",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.1/agents-0.5.1.wlpkg.gz",
          "sizeBytes": 150625,
          "sha256": "e524d8e9c2f108ae23f080cb8eb1aa6f5f8450a223597d6b3a83d1ac614b7492",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.5.1",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.1/agents-0.5.1.wlpkg.gz",
          "sizeBytes": 150625,
          "sha256": "e524d8e9c2f108ae23f080cb8eb1aa6f5f8450a223597d6b3a83d1ac614b7492",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.5.1",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.1/agents-0.5.1.wlpkg.gz",
          "sizeBytes": 150625,
          "sha256": "e524d8e9c2f108ae23f080cb8eb1aa6f5f8450a223597d6b3a83d1ac614b7492",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.5.0",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.0/agents-0.5.0.wlpkg.gz",
          "sizeBytes": 149310,
          "sha256": "3d66f0235abe4b8cff4c1d01a66b69567b079e618d904f9f73681c1cc420be3a",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.5.0",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.0/agents-0.5.0.wlpkg.gz",
          "sizeBytes": 149310,
          "sha256": "3d66f0235abe4b8cff4c1d01a66b69567b079e618d904f9f73681c1cc420be3a",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.5.0",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.5.0/agents-0.5.0.wlpkg.gz",
          "sizeBytes": 149310,
          "sha256": "3d66f0235abe4b8cff4c1d01a66b69567b079e618d904f9f73681c1cc420be3a",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/antigravity",
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/opencode",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.4.4",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.4.4/agents-0.4.4.wlpkg.gz",
          "sizeBytes": 122591,
          "sha256": "a4946594d9e1d7c2f4e08ae7f0e1f5ebd935d4e2ce1bcdc6bb7c6bdc9edd4975",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/antigravity",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.4.4",
          "hostRange": "0.1.26",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.4.4/agents-0.4.4.wlpkg.gz",
          "sizeBytes": 122591,
          "sha256": "a4946594d9e1d7c2f4e08ae7f0e1f5ebd935d4e2ce1bcdc6bb7c6bdc9edd4975",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/antigravity",
            "agents/workbuddy"
          ]
        },
        {
          "version": "0.4.3",
          "hostRange": "0.1.20",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/releases/download/v0.4.3/agents-0.4.3.wlpkg.gz",
          "sizeBytes": 121221,
          "sha256": "ccbf60ba51a17541fb9384e609bee07ae54a0896e83cf26e121a9a73607bb066",
          "dependencies": {},
          "bundledPluginIds": [
            "agents/codex",
            "agents/dsh",
            "agents/marvis",
            "agents/antigravity",
            "agents/workbuddy"
          ]
        }
      ],
      "icon": "assets/community-icons/54423ad06fa30492927f7eab01196b9e8d39fe2efbcd63a01a8cd651f7291c64.png"
    },
    {
      "id": "mcp",
      "name": "MCP 服务器",
      "author": "youning86",
      "description": "接入外部或局域网 MCP 服务，支持 stdio、Streamable HTTP 和 SSE，内置 GitHub 和 GitLab 子插件。",
      "repository": "https://github.com/youning86/whalelife-plugin-mcp",
      "feedback": "https://github.com/youning86/whalelife-plugin-mcp/issues",
      "dependencies": [],
      "collected": "2026-12-18",
      "stars": 0,
      "version": "0.1.0",
      "installation": "https://github.com/youning86/whalelife-plugin-mcp/blob/dd638cda47906007ef05900dd6adb1d266f17dbd/README.md",
      "verifiedReleases": [
        {
          "hostRange": "0.1.26",
          "dependencies": {},
          "bundledPluginIds": [
            "mcp/github",
            "mcp/gitlab"
          ],
          "version": "0.1.0",
          "platform": "win32",
          "arch": "x64",
          "sha256": "a2a96d9a9585cb7516badd4890bef8ed2b12b2de49c168c58734537f34eafae6",
          "sizeBytes": 157050,
          "assetUrl": "https://github.com/youning86/whalelife-plugin-mcp/releases/download/v0.1.0/mcp-0.1.0.wlpkg.gz"
        },
        {
          "hostRange": "0.1.26",
          "dependencies": {},
          "bundledPluginIds": [
            "mcp/github",
            "mcp/gitlab"
          ],
          "version": "0.1.0",
          "platform": "linux",
          "arch": "x64",
          "sha256": "a2a96d9a9585cb7516badd4890bef8ed2b12b2de49c168c58734537f34eafae6",
          "sizeBytes": 157050,
          "assetUrl": "https://github.com/youning86/whalelife-plugin-mcp/releases/download/v0.1.0/mcp-0.1.0.wlpkg.gz"
        }
      ]
    },
    {
      "id": "omni",
      "author": "youning86",
      "name": "听说读写",
      "description": "可分别启用语音识别与合成、图片及文档读取、工作区文件和命令操作。附带 SVG 绘图、ComfyUI、Git、工具管理和素材库。部分功能需另配服务。",
      "repository": "https://github.com/youning86/whalelife-plugin-omni",
      "feedback": "https://github.com/youning86/whalelife-plugin-omni/issues",
      "dependencies": [],
      "collected": "2026-12-20",
      "stars": 0,
      "version": "0.1.0",
      "installation": "https://github.com/youning86/whalelife-plugin-omni/blob/9e1823a084ca3e1b3533e5258c34e4a70a489952/README.md",
      "verifiedReleases": [
        {
          "version": "0.1.0",
          "hostRange": "0.1.28",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-omni/releases/download/v0.1.0/omni-0.1.0.wlpkg.gz",
          "sizeBytes": 434263,
          "sha256": "9d2dd09377a10bbd43b2d9ed182af2061c90e3b7aa5fda13decbe53a707af8bc",
          "dependencies": {},
          "bundledPluginIds": [
            "omni/assets",
            "omni/comfy",
            "omni/git",
            "omni/sing",
            "omni/svg",
            "omni/toolbox"
          ]
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.25",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-omni/releases/download/v0.1.0/omni-0.1.0.wlpkg.gz",
          "sizeBytes": 434263,
          "sha256": "9d2dd09377a10bbd43b2d9ed182af2061c90e3b7aa5fda13decbe53a707af8bc",
          "dependencies": {},
          "bundledPluginIds": [
            "omni/assets",
            "omni/comfy",
            "omni/git",
            "omni/sing",
            "omni/svg",
            "omni/toolbox"
          ]
        },
        {
          "version": "0.1.0",
          "hostRange": "0.1.25",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-omni/releases/download/v0.1.0/omni-0.1.0.wlpkg.gz",
          "sizeBytes": 434263,
          "sha256": "9d2dd09377a10bbd43b2d9ed182af2061c90e3b7aa5fda13decbe53a707af8bc",
          "dependencies": {},
          "bundledPluginIds": [
            "omni/assets",
            "omni/comfy",
            "omni/git",
            "omni/sing",
            "omni/svg",
            "omni/toolbox"
          ]
        }
      ]
    },
    {
      "id": "whale-song",
      "author": "xueheyezi",
      "name": "鲸鱼歌声",
      "description": "管理歌曲、音色和歌单，可选接入 QQ 私聊。语音处理需另备引擎及模型，默认音色模型限非商业使用。",
      "repository": "https://github.com/xueheyezi/whalelife-plugin-whale-song",
      "feedback": "https://github.com/xueheyezi/whalelife-plugin-whale-song/issues",
      "dependencies": [],
      "collected": "2026-12-20",
      "stars": 0,
      "version": "0.4.30",
      "installation": "https://github.com/xueheyezi/whalelife-plugin-whale-song/blob/dd8edac35a964827b06e42cf8a4a85a9e5c031cd/README.md",
      "verifiedReleases": [
        {
          "version": "0.4.30",
          "hostRange": "0.1.29",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.30/whale-song-0.4.30.wlpkg.gz",
          "sizeBytes": 3566278,
          "sha256": "47bf59f3ab32a2c4569426c49ac93aba9101502b3ab894d685ba7e96cd198b8f",
          "dependencies": {}
        },
        {
          "version": "0.4.30",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.30/whale-song-0.4.30.wlpkg.gz",
          "sizeBytes": 3566278,
          "sha256": "47bf59f3ab32a2c4569426c49ac93aba9101502b3ab894d685ba7e96cd198b8f",
          "dependencies": {}
        },
        {
          "version": "0.4.30",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.30/whale-song-0.4.30.wlpkg.gz",
          "sizeBytes": 3566278,
          "sha256": "47bf59f3ab32a2c4569426c49ac93aba9101502b3ab894d685ba7e96cd198b8f",
          "dependencies": {}
        },
        {
          "version": "0.4.22",
          "hostRange": "0.1.29",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.22/whale-song-0.4.22.wlpkg.gz",
          "sizeBytes": 1199013,
          "sha256": "1aa1de902d394ac8b04e0ed9a5327dfcb7a34ef904ca2cdd88d37252b5a9ee40",
          "dependencies": {}
        },
        {
          "version": "0.4.22",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.22/whale-song-0.4.22.wlpkg.gz",
          "sizeBytes": 1199013,
          "sha256": "1aa1de902d394ac8b04e0ed9a5327dfcb7a34ef904ca2cdd88d37252b5a9ee40",
          "dependencies": {}
        },
        {
          "version": "0.4.22",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.22/whale-song-0.4.22.wlpkg.gz",
          "sizeBytes": 1199013,
          "sha256": "1aa1de902d394ac8b04e0ed9a5327dfcb7a34ef904ca2cdd88d37252b5a9ee40",
          "dependencies": {}
        },
        {
          "version": "0.4.19",
          "hostRange": "0.1.29",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.19/whale-song-0.4.19.wlpkg.gz",
          "sizeBytes": 1187979,
          "sha256": "af5e8e84c1bff9f2bb8fc0f5ec70227b2720f27914670e0a647ee10f13b1d49c",
          "dependencies": {}
        },
        {
          "version": "0.4.19",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.19/whale-song-0.4.19.wlpkg.gz",
          "sizeBytes": 1187979,
          "sha256": "af5e8e84c1bff9f2bb8fc0f5ec70227b2720f27914670e0a647ee10f13b1d49c",
          "dependencies": {}
        },
        {
          "version": "0.4.19",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.19/whale-song-0.4.19.wlpkg.gz",
          "sizeBytes": 1187979,
          "sha256": "af5e8e84c1bff9f2bb8fc0f5ec70227b2720f27914670e0a647ee10f13b1d49c",
          "dependencies": {}
        },
        {
          "version": "0.4.6",
          "hostRange": "0.1.29",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.6/whalelife-plugin-whale-song-0.4.6.wlpkg.gz",
          "sizeBytes": 1124717,
          "sha256": "629c4812ae2293d00904c02a7bd7c982ecbb7d5eb24a56fa3fa1ea27d00196f5",
          "dependencies": {}
        },
        {
          "version": "0.4.6",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.6/whalelife-plugin-whale-song-0.4.6.wlpkg.gz",
          "sizeBytes": 1124717,
          "sha256": "629c4812ae2293d00904c02a7bd7c982ecbb7d5eb24a56fa3fa1ea27d00196f5",
          "dependencies": {}
        },
        {
          "version": "0.4.6",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/xueheyezi/whalelife-plugin-whale-song/releases/download/v0.4.6/whalelife-plugin-whale-song-0.4.6.wlpkg.gz",
          "sizeBytes": 1124717,
          "sha256": "629c4812ae2293d00904c02a7bd7c982ecbb7d5eb24a56fa3fa1ea27d00196f5",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/dbb26e77133e809a153e9701656e4dabb16a1f82a2c5dff00a2321e5f1beaafa.png"
    },
    {
      "id": "channels-hub",
      "author": "youning86",
      "name": "消息渠道中心",
      "description": "集中管理 QQ、QQ 官方机器人、KOOK、飞书、Telegram 和 Discord，支持多账号与人格路由、群聊规则、名单和限频。需配置相应平台服务。",
      "repository": "https://github.com/youning86/whalelife-plugin-channels-hub",
      "feedback": "https://github.com/youning86/whalelife-plugin-channels-hub/issues",
      "dependencies": [],
      "collected": "2026-12-20",
      "stars": 0,
      "version": "0.1.2",
      "installation": "https://github.com/youning86/whalelife-plugin-channels-hub/blob/978247629860615b5e1d22c3d286df6c5f84d0b5/README.md",
      "verifiedReleases": [
        {
          "version": "0.1.2",
          "hostRange": "0.1.28",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.2/channels-hub-0.1.2.wlpkg.gz",
          "sizeBytes": 1774240,
          "sha256": "887b992c447e4047e7dc2dfe1fc76b56f5a57c074f1ec5c8e216ace2bc71d657",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        },
        {
          "version": "0.1.2",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.2/channels-hub-0.1.2.wlpkg.gz",
          "sizeBytes": 1774240,
          "sha256": "887b992c447e4047e7dc2dfe1fc76b56f5a57c074f1ec5c8e216ace2bc71d657",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        },
        {
          "version": "0.1.2",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.2/channels-hub-0.1.2.wlpkg.gz",
          "sizeBytes": 1774240,
          "sha256": "887b992c447e4047e7dc2dfe1fc76b56f5a57c074f1ec5c8e216ace2bc71d657",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        },
        {
          "version": "0.1.1",
          "hostRange": "0.1.28",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.1/channels-hub-0.1.1.wlpkg.gz",
          "sizeBytes": 1766423,
          "sha256": "15361a2fa29c0c07351dc480942928e4ea5fe6cdbab30f6edf7a2a8930503abb",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        },
        {
          "version": "0.1.1",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "x64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.1/channels-hub-0.1.1.wlpkg.gz",
          "sizeBytes": 1766423,
          "sha256": "15361a2fa29c0c07351dc480942928e4ea5fe6cdbab30f6edf7a2a8930503abb",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        },
        {
          "version": "0.1.1",
          "hostRange": "0.1.29",
          "platform": "linux",
          "arch": "arm64",
          "assetUrl": "https://github.com/youning86/whalelife-plugin-channels-hub/releases/download/v0.1.1/channels-hub-0.1.1.wlpkg.gz",
          "sizeBytes": 1766423,
          "sha256": "15361a2fa29c0c07351dc480942928e4ea5fe6cdbab30f6edf7a2a8930503abb",
          "dependencies": {},
          "bundledPluginIds": [
            "channels-hub/discord",
            "channels-hub/feishu",
            "channels-hub/kook",
            "channels-hub/qq",
            "channels-hub/qqofficial",
            "channels-hub/telegram"
          ]
        }
      ]
    },
    {
      "id": "home",
      "version": "0.57.0",
      "name": "家",
      "author": "51921hk",
      "description": "布置 3D 房间，为两位住户安排日程和穿搭，在客厅一起看电视。需要支持 WebGL 的桌面浏览器。",
      "repository": "https://github.com/51921hk/whalelife-plugin-home",
      "installation": "https://github.com/51921hk/whalelife-plugin-home/blob/8153674cd2c88b526054ea1485a103e6a15711e7/README.md",
      "feedback": "https://github.com/51921hk/whalelife-plugin-home/issues",
      "dependencies": [],
      "collected": "2026-12-21",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.57.0",
          "hostRange": "0.1.27",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/51921hk/whalelife-plugin-home/releases/download/v0.57.0/home-0.57.0.wlpkg.gz",
          "sizeBytes": 1413837923,
          "sha256": "d908c3e8941b6df63641eba2c2416648b74b90a066b8c1850f008a2da6376934",
          "dependencies": {}
        },
        {
          "version": "0.50.3",
          "hostRange": "0.1.27",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/51921hk/whalelife-plugin-home/releases/download/v0.50.3/home-0.50.3.wlpkg.gz",
          "sizeBytes": 1413832651,
          "sha256": "dac21ce836e47ecc2f4280ac121b018685bbfb9d3334d5c3f4a399fb84f31bdc",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "novel",
      "author": "FelixTaXk",
      "name": "小说写作",
      "description": "按题材、文风和更新计划连载小说，管理大纲、章节和学习样本。可选接入网上冲浪采集公开网页，支持通过 QQ 人格工具读写作品。",
      "repository": "https://github.com/FelixTaXk/whalelife-community-novel",
      "feedback": "https://github.com/FelixTaXk/whalelife-community-novel/issues",
      "dependencies": [],
      "collected": "2026-12-21",
      "stars": 0,
      "version": "0.5.1",
      "installation": "https://github.com/FelixTaXk/whalelife-community-novel/blob/1de077cda069bcc760d050dc3b83271f350c0881/README.md",
      "verifiedReleases": [
        {
          "version": "0.5.1",
          "hostRange": "0.1.8",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/FelixTaXk/whalelife-community-novel/releases/download/v0.5.1/novel-0.5.1-win32-x64.wlpkg.gz",
          "sizeBytes": 97145,
          "sha256": "8f9023aae8fbe5ba19f9e0fa8393cac6873de4cfb90fcea83f3037aee8f47654",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "voice-gsv/hub",
      "icon": "assets/community-icons/fe070bee89922b6d469410ef670ca5d333c093cc8cf8062c1f0e13092c2ea535.png",
      "author": "SSSSmallSlimeSmile",
      "name": "嗓子 · GSV 翻唱",
      "description": "使用嗓子中的音色翻唱歌曲，支持片段试听、和声保留、批量队列和混音。需另备本地引擎。",
      "repository": "https://github.com/SSSSmallSlimeSmile/whalelife-community-voice-cover",
      "feedback": "https://github.com/SSSSmallSlimeSmile/whalelife-community-voice-cover/issues",
      "dependencies": [
        "voice-gsv"
      ],
      "collected": "2026-12-22",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.3.15",
          "hostRange": "0.1.26",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/SSSSmallSlimeSmile/whalelife-community-voice-cover/releases/download/v0.3.15/voice-gsv-hub-0.3.15.wlpkg.gz",
          "sizeBytes": 138300,
          "sha256": "665f7a5394f588f6d4ae1c97c657d49d8c2ba8f3443571b5eb8e24d9f08d229a",
          "dependencies": {
            "voice-gsv": "0.8.11"
          },
          "parentCompatibility": "minimum"
        }
      ],
      "version": "0.3.15",
      "installation": "https://github.com/SSSSmallSlimeSmile/whalelife-community-voice-cover/blob/dde5248c31b0420f02dace7999c51d41fbb6d245/README.md"
    },
    {
      "id": "adventure",
      "author": "asd806384376",
      "name": "文字冒险",
      "description": "支持 QQ 和网页对话的文字冒险，进度分开保存。可选剧本与难度，支持 D100 判定、存档和本机语音朗读。",
      "repository": "https://github.com/asd806384376/whalelife-plugin-adventure",
      "feedback": "https://github.com/asd806384376/whalelife-plugin-adventure/issues",
      "dependencies": [],
      "collected": "2026-12-23",
      "stars": 0,
      "version": "0.1.5",
      "installation": "https://github.com/asd806384376/whalelife-plugin-adventure/blob/d559ea3543f35061f2dfad40f93747ebc8a189ed/README.md",
      "verifiedReleases": [
        {
          "version": "0.1.5",
          "hostRange": ">=0.1.30 <0.2.0",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/asd806384376/whalelife-plugin-adventure/releases/download/v0.1.5/adventure-0.1.5.wlpkg.gz",
          "sizeBytes": 316391,
          "sha256": "10f9da17cf9fefe4c238c6d1dc7b3be151ea8ecffaf7ee206147e2721d646752",
          "dependencies": {}
        },
        {
          "version": "0.1.4",
          "hostRange": "0.1.26",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/asd806384376/whalelife-plugin-adventure/releases/download/v0.1.4/adventure-0.1.4.wlpkg.gz",
          "sizeBytes": 197811,
          "sha256": "56c9eeda843d8193daaf992497ff63dabb0defd29fa8a47783ff40f60cb99a79",
          "dependencies": {}
        }
      ]
    },
    {
      "id": "whalelife-console",
      "author": "BFamazingelder",
      "name": "WL桌面控制台",
      "description": "Windows 原生桌面窗口，整合对话、模型服务、插件管理、人格和记忆，默认随 WhaleLife 启动。",
      "repository": "https://github.com/BFamazingelder/whalelife-console",
      "feedback": "https://github.com/BFamazingelder/whalelife-console/issues",
      "dependencies": [],
      "collected": "2026-12-24",
      "stars": 0,
      "version": "0.1.3",
      "installation": "https://github.com/BFamazingelder/whalelife-console/blob/305dbc4373f35e2e10dd50a0b8dba29e41aafc7d/README.md",
      "verifiedReleases": [
        {
          "version": "0.1.3",
          "hostRange": "0.1.32",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/BFamazingelder/whalelife-console/releases/download/v0.1.3/whalelife-console-0.1.3.wlpkg.gz",
          "sizeBytes": 990361,
          "sha256": "9fe6ab283419bbfb7c3c96728c1e480413a1c0b0caf34f241e32a190093b521d",
          "dependencies": {}
        }
      ],
      "icon": "assets/community-icons/4a1514c64ab724d1faacbd5110fe40cd8e97a550185066bea27bf831ca97753b.png"
    },
    {
      "id": "dafeiyu",
      "version": "0.12.0",
      "name": "鲸语·桌宠",
      "author": "zzs-awa",
      "description": "桌面立绘、气泡和文字对话，记忆与会话保存在 WhaleLife。首次启用从 GitHub 下载约 151 MiB 的 Electron。旧版若提示无法确认目录归属，请先更新 WhaleLife。",
      "repository": "https://github.com/zzs-awa/projects",
      "installation": "https://github.com/zzs-awa/projects/blob/d388d94ca50db6edb1af090887bf9d558c79877d/README.md",
      "feedback": "https://github.com/zzs-awa/projects/issues",
      "dependencies": [],
      "collected": "2026-12-24",
      "stars": 0,
      "verifiedReleases": [
        {
          "version": "0.12.0",
          "hostRange": "0.1.17",
          "platform": "win32",
          "arch": "x64",
          "assetUrl": "https://github.com/zzs-awa/projects/releases/download/v0.12.0/dafeiyu-0.12.0.wlpkg.gz",
          "sizeBytes": 250448421,
          "sha256": "ad91960a0870c950d113fbd7dd6ebc4ffb6dd9ce5d0704e3f4aaa20440222897",
          "dependencies": {},
          "runtimePaths": [
            "desktop/.user-data",
            "desktop/logs",
            "desktop/window.json"
          ]
        }
      ]
    }
  ]
};
