# 微信只读读取器（移植自「群迹」）

## 上游与许可证

- 上游项目：**群迹**（`core/wechat.py`），固定提交 **`7e38e74`**，许可证 **MIT**。
- 本目录是 **Python → Rust 的移植**，只保留读取路径：

| 上游能力 | 本目录文件 | 说明 |
| --- | --- | --- |
| 稳定快照 + rollback journal 检查 + `quick_check` | `snapshot.rs` | 三次采样一致才复制；只复制不写入 |
| WAL 头/帧校验、提交边界、checksum 形态选择 | `wal.rs` | 含坏帧截断 |
| `PageCipher`：PBKDF2-HMAC-SHA512、逐页 HMAC、AES-256-CBC | `page_cipher.rs` | 4096/80 profile，256000 轮 |
| 联系人与群发现、`Msg_<md5>` 分片、列校验 | `extract.rs` | 结构不符报 `WX_SCHEMA_UNSUPPORTED` |
| zstd 解压、XML 卡片正文、`redact` 脱敏 | `text.rs` | 脱敏为红线，诊断必过 |
| 密钥获取 | `keysource.rs` | 环境变量（开发）/ DPAPI 缓存（生产） |

## 边界（硬红线）

1. **只读**：原库只以只读方式打开并复制，从不写入微信目录，不改微信数据。
2. 不调用微信任何网络接口，不发送消息，不代用户做任何动作。
3. 无数据目录 / 无密钥 / 结构不支持 → 返回 `WX_KEY_UNAVAILABLE` / `WX_NO_LOCAL_RECORD` /
   `WX_SCHEMA_UNSUPPORTED`，**不 panic、不静默返回空**。
4. 密钥与消息原文**绝不**进入日志、诊断、错误 detail。

## 移植范围与不支持范围

- 已移植：快照、WAL 提交边界、页解密、群发现、分片抽取、文本解码与脱敏。
- **未移植**：写入、发送、语音/视频/图片内容解析、撤回以外的编辑历史、朋友圈、
  以及上游中任何调用外部进程或网络的逻辑。

## 对照方法（本机执行）

```bash
# 1) 算法自校验（无需真实库）
cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc page_cipher
cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc wal

# 2) 合成明文库对照夹具（不依赖真实微信数据）
cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc reader_fixture

# 3) 真实库（需要本机已登录微信并产生 xwechat_files）
#    - 先设置 WEPULSE_WECHAT_ROOT 指向 xwechat_files
#    - 再设置 WEPULSE_WX_KEY（仅内存注入，禁止写文件）
#    - 期望：detect() 返回 available=true，read() 抽出消息；HMAC 校验失败时报 WX_KEY_UNAVAILABLE
```

## 如实记录（重要）

- 本机（2026-12-11）**不存在** `xwechat_files` 数据目录（微信已安装但未登录/未产生数据），
  因此 `page_cipher` / `wal` 的正确性由**自加密→自解密夹具**与合成明文库证明，
  **未对真实微信库做端到端验证**。首次在真实环境使用时，若 HMAC 校验失败，
  按 `WX_KEY_UNAVAILABLE` 提示成员复制诊断信息，不要改写成「已支持」。
- 微信 4.x 各小版本可能调整分片表列名；`extract.rs` 的列校验会明确报出缺失字段，
  便于按版本补映射，而不是静默丢消息。
