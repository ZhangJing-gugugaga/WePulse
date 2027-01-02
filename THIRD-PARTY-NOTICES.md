# 第三方组件与许可证声明（THIRD-PARTY-NOTICES）

> 维护要求：任何新增依赖或复用开源源码，必须在此登记「名称 / 版本 / 许可证 / 用途 / 固定版本依据」。
> 依据 [组件登记与分发](docs/REGISTRY.md) 与 [产品数据规则](docs/PROJECT-SPEC.md) 的要求：
> 仓库存在或热度不能作为可复用依据，必须记录可访问链接、固定版本与本机验证结论。
> **本仓库不引入 GPL-3.0 源码。**

## 1. 直接依赖（桌面宿主 / Rust 侧）

版本在 `src-tauri/Cargo.toml` 中全部使用 `=` 精确锁定。

| 组件 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| Tauri（`tauri` / `tauri-build`） | 2.13.0 / 2.8.0 | MIT 或 Apache-2.0 | 桌面宿主，复用系统 WebView2 |
| [prost](https://github.com/tokio-rs/prost) | 0.14.6 | Apache-2.0 | 从用户确认的快照读取群名单，兼容 Rust 1.88。派生宏和编译依赖版本见 Cargo.lock |
| `tauri-plugin-notification` | 2.8.1 | MIT 或 Apache-2.0 | 系统 Toast 通知 |
| `tauri-plugin-window-state` | 2.5.1 | MIT 或 Apache-2.0 | 窗口位置记忆 |
| `tauri-plugin-single-instance` | 2.5.5 | MIT 或 Apache-2.0 | 单实例，避免重复常驻 |
| `tauri-plugin-dialog` | 2.9.0 | MIT 或 Apache-2.0 | 选择导出目录（系统目录选择器） |
| `tauri-plugin-clipboard-manager` | 2.5.0 | MIT 或 Apache-2.0 | 写入剪贴板（诊断信息、群内回复文案） |
| `serde` / `serde_json` | 1.0.230 / 1.0.157 | MIT 或 Apache-2.0 | 序列化（IPC DTO、预置配置） |
| [base64](https://docs.rs/base64/0.22.1/base64/) | 0.22.1 | MIT 或 Apache-2.0 | 读取及导出 ChatLab 内嵌头像，沿用当前 Cargo.lock 已解析版本 |
| [quick-xml](https://github.com/tafia/quick-xml) | 0.42.0 | MIT | 读取 Office 文档包的类型清单，沿用 Cargo.lock 已解析版本 |
| `chrono` | 0.4.46 | MIT 或 Apache-2.0 | 时间换算（UTC / 本地 ISO） |
| `rusqlite`（`bundled`） | 0.32.1 | MIT | 本地 SQLite；`bundled` 免装系统 SQLite |
| `aes` / `cbc` / `hmac` / `sha2` / `pbkdf2` | 0.8.4 / 0.1.2 / 0.12.1 / 0.10.9 / 0.12.2 | MIT 或 Apache-2.0 | 微信 4.x 数据库页解密与消息认证（RustCrypto） |
| `zstd` | 0.13.3 | MIT | 消息体 zstd 解压 |
| `reqwest`（`native-tls`） | 0.12.24 | MIT 或 Apache-2.0 | 云端识别服务调用，走 Windows Schannel |
| `thiserror` | 2.0.21 | MIT 或 Apache-2.0 | 错误枚举派生 |
| `uuid` | 1.18.1 | Apache-2.0 或 MIT | 待办稳定身份 |
| `md-5` | 0.10.6 | Apache-2.0 或 MIT | 生成 `Msg_<md5>` 分片表名，与上游一致 |
| `tracing` / `tracing-subscriber` | 0.1.43 / 0.3.20 | MIT | 日志与诊断 |

## 2. 直接依赖（Web 侧）

版本在 `package.json` 中精确锁定（无 `^` / `~`）。

| 组件 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| React / React DOM | 19.3.1 | MIT | 浮层与设置界面 |
| `@tauri-apps/api` | 2.13.0 | MIT 或 Apache-2.0 | 前端 IPC 客户端 |
| `@tauri-apps/plugin-notification` | 2.8.1 | MIT 或 Apache-2.0 | 前端通知插件绑定 |
| `@tauri-apps/plugin-window-state` | 2.5.1 | MIT 或 Apache-2.0 | 前端窗口状态绑定 |
| `@tauri-apps/plugin-dialog` | 2.9.0 | MIT 或 Apache-2.0 | 选择目录 |
| `@tauri-apps/plugin-clipboard-manager` | 2.5.0 | MIT 或 Apache-2.0 | 写剪贴板 |
| `lucide-react` | 1.90.0 | ISC | 图标集（按需 tree-shake） |
| Vite | 8.4.2 | MIT | 构建工具（仅开发/构建期） |
| `@vitejs/plugin-react` | 6.3.1 | MIT | React 转换 |
| TypeScript | 5.9.3 | Apache-2.0 | 类型检查（仅开发期；**不使用 7.x 原生编译器线**） |
| `@tauri-apps/cli` | 2.13.0 | MIT 或 Apache-2.0 | Tauri 命令行（开发/打包） |

## 3. 移植与借鉴的上游源码

### 3.1 群迹（WeChat 数据读取参考实现）

- 上游项目：**群迹**（`core/wechat.py`），固定提交 **`7e38e74`**，许可证 **MIT**。
- 移植范围（T02 落地，落点 `src-tauri/src/datasource/wechat/`）：
  明文快照由 SQLite 应用 WAL，加密快照遇非空 WAL 拒读（独立 WAL 模块未接入）、逐页 HMAC 认证 + AES-256-CBC 解密、联系人与群发现、
  `Msg_<md5>` 分片提取、XML 卡片正文提取、`redact` 脱敏正则集。
- 改动说明：由 Python 移植为 Rust；只保留读取路径，移除写入与发送能力；
  所有网络与外部进程调用不移植；密钥来源独立封装（`keysource.rs`），缺失时明确降级。
- 上游署名与固定提交号另需在 `src-tauri/src/datasource/wechat/README.md` 中重复声明（T02 产出）。
- 上游许可证全文（MIT）：

```text
MIT License

Copyright (c) 2026 WenNinghan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 3.2 仅借鉴行为、未复用代码的项目

以下项目仅作为交互与窗口行为的参考，**未复制任何源码**，因此不构成衍生作品：

- HopperDock（GPL-3.0）：仅参考「浮层与托盘常驻」的交互形态，**明确不复用其代码**。
- dynamic-island-4win：仅参考 Windows 浮层尺寸与贴边行为。
- TrendRadar：仅参考「聚合 → 归并」的信息组织思路。

### 3.3 Glasswork（Lumno 液态玻璃材质、边缘折射 lens 与背景自适应算法）

- 上游仓库：[kubai087/glasswork](https://github.com/kubai087/glasswork)，工具站点 <https://www.kubai.design/glasswork/>。
- 固定版本依据：
  - `glass.css` 与 `adapt.js` 取自标签 `v1.1.0`（提交 `2fb84e9cda31b83c83ec325dcc1451324b352c2e`）。
  - `lens.js` 取自提交 `4f0b6744b898b3a9b98fbd913ab24fdb83c53162`（比 `v1.1.0` 多出尺寸连续变化期间沿用旧滤镜避免掉折射的补丁）。
- 本地移植与适配文件（均保留来源与 MIT 版权注释）：
  - `src/skins/liquidLens.ts`：九宫格边缘位移图、圆角/超椭圆法线弯折、PNG tile 解码缓存与 RGB 三通道色散 `feDisplacementMap` 滤镜；适配 TypeScript 类型与 React 生命周期清理。
  - `src/skins/liquidAdapt.ts`：5×3 去极值采样均值、墨色滞回 `pickInk`、密度与饱和自适应 `adapt`、WCAG 对比度下限 `tintFloor`；本项目的扩展是增加 `tintFloorExact`（按真实三通道 tint 在 sRGB 下精确合成混色计算 α，并增加内倒角光吸收余量）与 85/15 分位最不利背景色采样。
  - `src/skins/liquidGlass.css`：四声明（`background` / `backdrop-filter` / `box-shadow` / `color`）、`@property` 平滑过渡、9 层内倒角 bevel 与 tint floor 公式源自 `glass.css`（MIT）；连续曲率圆角与缓动曲线参考其设计规则独立编写。
- 未随包引入运行时外部依赖：不通过 CDN 加载脚本，不使用 macOS Tahoe 等 Apple 版权壁纸（浏览器预览的模拟壁纸由 `src/skins/mockWallpaper.ts` 代码自行绘制）。

MIT License 原文（Copyright (c) 2026 Kubai087）：

```text
MIT License

Copyright (c) 2026 Kubai087

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 4. 资源与字体

- 界面字体使用系统字体（Microsoft YaHei UI / Segoe UI），不打包第三方字体文件，无字体授权问题。
- `src-tauri/icons/*` 为本仓库自行生成的图像资源（脚本生成，无第三方素材）。

## 5. 明确不做的事

- 不引入 GPL/AGPL 源码。
- 不引入需要额外原生工具链（ring / aws-lc / cmake / nasm）的依赖。
- 不引入 `fs` / `shell` / `http` 这三个 Tauri 插件，保持进程与文件访问边界最小。

## desktop-todo-widget · Alan Floyd · 01aae73f0e8410b10c7e2fd1300e400017668dd6 · 清单坐标换算

MIT License

Copyright (c) 2026 Alan Floyd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## chrono-node · 2.10.3 · 中文时间解析

The MIT License

Copyright (c) 2014, Wanasit Tanakitrungruang

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## windows-version · 0.1.7 · Windows 构建号

MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE


### winreg 0.56.0 (MIT)

```text
Copyright (c) 2015 Igor Shaula

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### tauri-winrt-notification 0.8.1 与 notify-rust 4.19.0 (MIT)

Windows 通知与点击回调直接使用 [tauri-winrt-notification](https://github.com/tauri-apps/winrt-notification)，版本沿用通知插件的 Cargo.lock。两个组件共用下列 MIT 条款。

```text
MIT License

Copyright (c) 2017 Hendrik Sollich
Copyright (c) 2017 - Present Tauri Apps Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### @tanstack/react-virtual 3.14.34 / @tanstack/virtual-core 3.20.0

```text
MIT License

Copyright (c) 2021-present Tanner Linsley

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 本机群记录文件（0.1.7）

- zip 8.6.0（MIT，默认特性关闭，deflate-flate2）与 typed-path 0.12.4（MIT 或 Apache-2.0）用于只读 ZIP，regex 1.13.2（MIT 或 Apache-2.0）用于消息头。依据 Cargo.lock 固定版本和校验和。
- [Speedboat](https://github.com/zhaocore/Speedboat/blob/0aa5ae1a552102bec1d2c2786638878041dbb378/crates/speedboat-core/src/archive.rs#L24-L116)（MIT）提供消息头和分段规则参考，解析逻辑见 src-tauri/src/datasource/chat_file.rs。以下保留上游声明。

```text
MIT License

Copyright (c) 2026 Tencent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

quick-xml-0.42.0

```text
The MIT License (MIT)

Copyright (c) 2016 Johann Tuffe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

zip-8.6.0

```text
The MIT License (MIT)

Copyright (c) 2014 Mathijs van de Nes

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

typed-path-0.12.4

```text
Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

regex-1.13.2

```text
Copyright (c) 2014 The Rust Project Developers

Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

## 中转语音的文件上传

启用 reqwest 0.12.24 的 multipart 文件上传支持。以下间接依赖沿用 Cargo.lock 固定的兼容版本，供 MIME 类型识别与不区分大小写的匹配使用，按 MIT 许可分发。

[mime_guess 2.0.5](https://crates.io/crates/mime_guess/2.0.5)

```text
The MIT License (MIT)

Copyright (c) 2015 Austin Bonander

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

[unicase 2.10.0](https://crates.io/crates/unicase/2.10.0)

```text
Copyright (c) 2014-2026 Sean McArthur

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
