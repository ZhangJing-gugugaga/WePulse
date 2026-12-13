# 微信只读来源

本模块部分移植自 [WenNinghan/local-chat-insights 的 core/wechat.py](https://github.com/WenNinghan/local-chat-insights/blob/7e38e74520b16988a987b5938a07f32963df1e78/core/wechat.py)。仅参考读取路径，未集成上游程序。完整来源和验证边界见 [0.1.2 来源复核](../../../../docs/SOURCE-012.md)。

- client.rs 用 Windows 官方 API 取得进程存在性、映像文件版本。probe.rs 只认本机候选位置。多个账号时不按修改时间选择。
- 目录存在、微信进程存在或保存过技术凭据，都不能证明当前登录身份。正式入口必须确认当前账号和本机授权。没有已验证的授权提供方时，诊断、群发现和读取会拒绝继续。
- snapshot.rs 核对整组文件清单、主库与 WAL 在复制前后是否变化，拒绝非空回滚日志，最多试三轮。明文副本使用内置 SQLite 读取已提交事务并校验。加密库的非空 WAL 暂不支持。独立的 wal.rs 夹具没有参与生产路径。
- extract.rs 只解析明确选中的群，按群设置时间边界。测试辅助入口 extract_database 仅用于合成明文样本。出现未知成员时不使用群名或分片内的行号代替真实身份。
- 页面和分片测试只说明合成样本行为。当前尚未核实真实格式、授权续期、增量消息、历史缺段、撤回或同名成员。开发凭据不能用于验收。禁止通过微信窗口、进程内存或绕过保护来取得数据。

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
