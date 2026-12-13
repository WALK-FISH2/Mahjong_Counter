# M10 — Share / Import / Export Gate

**M10 Gate：PASS。T1001～T1019：19/19 DONE。** 这是本地里程碑验收，不等于发布批准或本工作树的 GitHub Actions 结果。

- 2026-12-13（Asia/Shanghai），执行人：Codex。分支 `m10-share-import-export`，基准 `45789db59fe53f0b03380ac3698b230dc5ecbba1` 上的未提交工作树。
- Windows / PowerShell，Node v24.12.0，npm 11.6.2，Playwright 1.62.1。生产构建 Chromium 151.0.7922.34 / WebKit 26.5。
- App / Engine 0.0.0，Rule common-simple@1.0.0，数据库 2，Saved 1，Backup 2，Share 1，Single Example 1。规则 hash、复现命令、文件列表及中间失败原因见 [Batch 23A](batch-23a.md)。
- 依据：[Tasks §14、§25～26](../../planning/tasks.md)、[Plan §14.8](../../planning/plan.md)、[Architecture §35、§43～47、§58](../../architecture/architecture.md)、[M9 Gate](../m9/gate.md)。

## 1. 正式 Gate 对照

| 条件 | Task / 验证方式与证据 | 结果 |
| --- | --- | --- |
| 全部 Task 完成 | 下表 19 项均核对；三批范围按项目方批准的 T1007 分批安排 | PASS |
| Share / Backup / Import roundtrip | T1003～T1016、T1018：[分享编码和打开](../../../e2e/share-batch-22.spec.ts)、[单牌例、Full 往返](../../../e2e/data-transfer-batch-23.spec.ts)、[Selected 空设备合并及 v1 兼容](../../../src/application/data-transfer/data-transfer.batch-23a.test.ts) | PASS |
| 导入失败不破坏现有数据 | T1006、T1011～T1018：[安全回读](T1013.md)、[事务与并发](T1014.md)、[兼容](T1016.md)、[资源限制](T1017.md)；最终版重跑 [事务及错误注入](../../../src/application/data-transfer/data-transfer.batch-23.test.ts) 与双浏览器故障回归 | PASS |
| 超长分享不生成损坏 URL | T1004、T1007、T1010、T1019：[边界与完整编码](../../../src/infrastructure/share/share-codec.property.test.ts)、[四类真实文件降级](../../../e2e/data-transfer-batch-23.spec.ts)；从不截断，文字仍可复制 | PASS |
| Full / Selected / Single 及 JSON 保管提示 | T1008～T1010、T1018～T1019：[披露组件](../../../src/features/data-transfer/ExportDisclosure.test.tsx)、[三类文件、取消、双 Tab、存储故障](../../../e2e/data-transfer-batch-23a.spec.ts)，含恢复和清除前安全备份 | PASS |

## 2. Batch 与 Task 结果

| Batch（历史证据） | Task | 核验事实 | 结论 |
| --- | --- | --- | --- |
| [22](batch-22.md) | T1001、T1002 | 纯文字简洁/详细 Formatter、全部牌码 Unicode 与中文名、分组、剪贴板失败可手动复制 | PASS |
| 22 | T1003、T1004 | 正式类型及禁用状态、revision / candidate / layer，规范 JSON、UTF-8、DEFLATE、Base64URL、固定种子与畸形输入 | PASS |
| 22 | T1005、T1006 | 分享前摘要、确认/取消；隔离预览、T916 保护、原分享恢复、旧请求与接管拒绝 | PASS |
| [23](batch-23.md) | T1007 | Batch 22 只做 URL 阈值；本项在 Batch 23 接入 T1010 后完成 | PASS |
| 23 | T1008、T1009 | Full Schema、完整导出、M9 备份端口、回读与清除；本轮在 Backup v2 上重验 | PASS |
| 23 | T1010、T1015 | 独立单牌例四类结果往返、空设备预览与临时打开、独立本地 revision，不自动保存 | PASS |
| 23 | T1011、T1012 | 预览范围和风险；重新分配外部 ID、重写引用，同名与重复合并不覆盖 | PASS |
| 23 | T1013、T1014 | 安全备份下载并回读、指纹/编辑权复核、确认、暂存、事务与失败回滚 | PASS |
| 23 | T1016、T1017 | 不兼容只读保留；资源、Schema、完整性、引用及麻将约束分层校验 | PASS |
| [23A](batch-23a.md) | T1018 | 显式选择、同一事务依赖闭包、共享去重及重新校验；仅合并，不可恢复或证明完整备份 | PASS |
| 23A | T1019 | 真实下载前统一披露；取消无文件，临时模式不伪造备份 | PASS |

历史证据保留各批当时的版本和进度；本次以最终代码回归为准。

## 3. 格式与权限

- **§43：** 同一 `mahjong-backup` 格式族从 1 升至 2，原因是旧版 Full 没有表达选择范围的判别字段。v1 仅接受原严格 Full，先按原始内容验完整性，保留原文和 version 1，读取时仅补 `scope: full`。可合并及正式恢复；恢复前仍须新生成并读回当前 v2 Full，不能拿历史文件证明当前设备已备份。v2 不猜测 scope；所有新备份均为 v2。无需数据库迁移。
- **Full** 包括 Saved、Trash、唯一 Draft、Settings 及规则快照。允许预览、合并和覆盖恢复，安全证明必须是本次签发并回读一致的 Full。**Selected** 仅包含所选 Saved 和准确规则依赖；它没有完整设备状态，不能推断缺失数据应删除。严格类型、原始输入复验、恢复入口和安全回读分别限制权限，直接调用也拒绝。
- **§46：** Batch 23 建立独立 `mahjong-example` / `SingleExampleResultSnapshot`，evaluation 区分合法与不能胡，ready-analysis 保留听牌及弃牌后听牌、候选和点炮/自摸、legal / pending-context / structural-only。文件历史结果不成为本地引擎结果。兼容时经预览和 Replace Guard 仅带入输入，以新本地身份重新分析；不兼容只读。没有放宽 M9 的正式保存资格。
- 统一披露明确普通 JSON 未加密，压缩、Base64、hash 均非加密；完整性不能证明身份。Temporary Mode 下保留内存单牌例；需要可靠持久化的导出、合并与恢复不得虚报成功。

## 4. 最终回归与已知限制

以下为本次最终工作树实测，定向测试和全量结果有重叠，不累计。具体命令、版本和中断前失败场景的诊断见 [Batch 23A §2～4](batch-23a.md)。

| 检查 | 结果 |
| --- | --- |
| 格式、lint、类型、架构、生产构建、既有 PWA 骨架产物、git diff --check | 全部 PASS |
| Vitest 全量 | PASS，99 个文件、560 项 |
| M10 定向 | PASS，Batch 23A 22 项；Batch 23 与 22 合计 77 项 |
| M9 / M8 定向 | PASS，持久化、迁移和清除等 96 项；百科与规则回归 31 项；M8 真实构建产物另 2 项 |
| 导出专项 E2E | PASS，16/16，两个浏览器各 8 项。另一标签接管后更新或移入回收站，旧请求均不下载 |
| 全量 E2E | PASS，116/116，Chromium、WebKit 各 58/58；每个浏览器含 Batch 23A 8、Batch 23 10、Batch 22 9、M9 17、应用外壳与百科等 13、既有 PWA 1 |

- 普通导出验证至浏览器下载并回读测试文件，不承诺设备长期保管。正式覆盖恢复和先备份再清除仍需用户提供对应安全备份回读。JSON 资源预算为项目策略，不代表浏览器上限。
- Vite 扩展名、主包体积、PWA 插件弃用、终端颜色和 Git 换行提示不阻塞此次 Gate。未执行微信真机、操作系统强杀测试或此次未提交工作树的托管 CI。
- 未发现阻断后续的数据模型问题或未处理的正式文档冲突。未修改冻结文档、Domain / Engine 语义或 M11 状态。**是否可以进入 M11：YES**；本轮未启动 M11。
