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
| `tauri-plugin-notification` | 2.8.1 | MIT 或 Apache-2.0 | 系统 Toast 通知 |
| `tauri-plugin-window-state` | 2.5.1 | MIT 或 Apache-2.0 | 窗口位置记忆 |
| `tauri-plugin-single-instance` | 2.5.5 | MIT 或 Apache-2.0 | 单实例，避免重复常驻 |
| `tauri-plugin-dialog` | 2.9.0 | MIT 或 Apache-2.0 | 选择导出目录（系统目录选择器） |
| `tauri-plugin-clipboard-manager` | 2.5.0 | MIT 或 Apache-2.0 | 写入剪贴板（诊断信息、群内回复文案） |
| `serde` / `serde_json` | 1.0.230 / 1.0.157 | MIT 或 Apache-2.0 | 序列化（IPC DTO、预置配置） |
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

## 2.1 随 Windows 包分发的运行时

| 组件 | 版本 / 固定发行包 | 许可证 | 用途 |
| --- | --- | --- | --- |
| WeFlow Lite | 1.6.0；Windows x64 安装包 SHA-256 `22353759f9c09dd675e785f026b96930da382004d046c8ad73c78925389f00de` | CC BY-NC-SA 4.0 | 内置本机授权、微信数据同步和只读 HTTP 集成运行时；WePulse 不复制其原生 key 获取实现 |

WeFlow Lite 的上游许可证、署名和其运行包内的第三方声明随资源保留。构建资源由 `scripts/prepare-weflow.ps1` 从本机已核验目录注入；安装包不得包含个人 WeFlow 用户数据、应用凭据或聊天内容。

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

### notify-rust 4.19.0 (MIT)

```text
MIT License

Copyright (c) 2017 Hendrik Sollich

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
