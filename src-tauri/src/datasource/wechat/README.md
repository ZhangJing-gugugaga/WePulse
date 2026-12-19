# 微信只读来源

本模块按 [WenNinghan/local-chat-insights 的 core/wechat.py](https://github.com/WenNinghan/local-chat-insights/blob/7e38e74520b16988a987b5938a07f32963df1e78/core/wechat.py) 移植只读快照、WAL 提交边界和 4.x 页认证解密算法；未集成上游程序或其服务。完整来源和验证边界见 [0.1.2 来源复核](../../../../docs/SOURCE-012.md)。

- `client.rs` 用 Windows 官方 API 取得进程存在性、映像文件版本。`probe.rs` 只认本机候选位置；有多个目录时不按修改时间猜登录账号。`memkeys.rs::prepare_session` 让运行进程里的每库密钥与各库首页认证互相验证，只有所需库全部通过的账号才成为已核实账号；显式用户同意（首次连接风险确认）后用于内置直读，不再作为可选授权副本路径的账号选择依据。
- 目录存在、微信进程存在或保存过技术凭据本身都不能证明当前登录身份。`probe.account_verified()` 要求 `account_dir == verified_account_dir`，该字段仅由 `memkeys::prepare_session` 在库页验证成功后设置。没有可用凭据时诊断、群发现和读取会拒绝继续。
- `snapshot.rs` 核对整组文件清单、主库与 WAL 在复制前后是否变化，最多试三轮。明文副本使用内置 SQLite 读取已提交事务并校验；加密库校验 WAL 头、盐、累计校验和及最后提交帧，salt 不匹配的尾部残留帧按日志结束处理，再合并已提交的解密页。
- `memkeys.rs` 只读扫描正在运行的 `Weixin.exe` 内存，经 `Config.Cipher` 候选与每个数据库首页 HMAC 验证当前登录账号；结果只以 DPAPI 密文按 `db_storage` 相对路径写入 `<work_dir>/wx_keys.dat`，不输出密钥明文。读取时只取与目标库匹配的密钥，不回退到单一旧 key。`WEPULSE_SCAN_DEBUG=1` 只输出计数，不输出密钥或内存内容。
- `extract.rs` 只解析明确选中的群，兼容 TEXT/BLOB、独立压缩列与列内 zstd 帧，去掉群发送者前缀，按稳定发送者 identity 从联系人映射显示名；测试辅助入口 `extract_database` 仅用于合成明文样本。未知身份不使用群名或分片行号代替。
- 页面和分片测试只说明合成样本与真机回归行为；真实账号定位、群发现和读取见 [真机与真实模型验收](../../../../docs/ACCEPTANCE-20261216-REAL-MODEL.md)。读取始终在快照副本上进行，不写微信进程内存，也不修改微信原文件。

## 上游许可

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
