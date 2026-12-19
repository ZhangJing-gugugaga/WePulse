# Windows 冷启动等待原生确认超时后，给下一次重试更长的准备时间

基于 [hicccc77/WeFlow v1.6.0](https://github.com/hicccc77/WeFlow/tree/a7eebb3848fd22601bd3b0188103554679a48df2) 的[补丁草案](weflow-v1.6.0-watch-retry.patch)。修改桌面启动时限与测试，沿用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。关联 [#1307](https://github.com/hicccc77/WeFlow/issues/1307)、[#1310](https://github.com/hicccc77/WeFlow/issues/1310)、[#1312](https://github.com/hicccc77/WeFlow/issues/1312)。尚未提交上游。

## 复现

Windows 10 19045 x64，i7-7700HQ。使用官方 1.6.0 x64 原版和空用户资料，启动时打开细分诊断。catalog、parent、notice、clock 依次完成，随后两次 startup_watch_handshake 分别耗时 239968.26 和 240005.17 毫秒，以 824095720099140 结束。换盘并由桌面宿主启动，同样出现两次超时。两轮都观察到持续 CPU 活动和运行时目录增长。没有收到原生确认，也没有开始 Hello。

再将程序、空白用户资料、TEMP 和 TMP 放到同一块系统 SSD，握手仍在 239982.83 毫秒超时。启动后第 110 至 150 秒，运行时目录大小保持不变，原生进程的累计 CPU 时间从 230 秒升至 349 秒。第 231 秒时累计 CPU 时间达 590 秒。该现象支持进一步测量原生准备各阶段的耗时，尚不能证明延长等待即可恢复。

## 改动

保持第一次启动的 240 秒总预算。仅在原生运行时已启动、尚未进入 Hello 且本轮确因总超时结束时，下一轮可使用 600 秒。延长的这一轮结束后恢复原预算。不会自行创建额外重试，不改变完整性检查、失败处理或就绪判定。

代价是原生进程确实无响应时，下一轮最多增加 360 秒等待。600 秒是待测试的上限。还需要原生端补充 clock 后的阶段耗时，才能区分重复准备、单项耗时过长和无进展。

## 验证

从上游仓库根目录对上述标签执行 `git apply --check <补丁路径>`，再执行 `git apply <补丁路径>`。按上游锁文件准备依赖后，在 apps/desktop 运行以下命令。

```powershell
npm run typecheck
node --test src/main/engine-launch-order.test.ts src/main/startup-diagnostics.test.ts src/main/lite-runtime-service.test.ts src/main/runtime-startup.test.ts src/main/account-discovery.test.ts
```

桌面端类型检查通过，5 个文件共 57 项测试通过。新增测试使用虚拟时钟核对 240、600、240 秒的连续超时，并确认慢重试在 300 秒收到原生确认后仍须通过 Hello 才能发布就绪。

## 需要发行构建复核的内容

本地自编译桌面端的对照构建在 parent 阶段被拒绝。使用最终补丁从仓库根执行 npm run dev，也在 parent 阶段失败，握手 18661.43 毫秒，错误码 521409677632544。两次均未触发慢重试。后续需使用与官方原生组件匹配的发行构建复测，分别记录首轮和慢重试的握手、Hello、启动总时长。若两轮仍在同一阶段超时，需补充该阶段进度与耗时，不宜直接继续增加等待时间。
