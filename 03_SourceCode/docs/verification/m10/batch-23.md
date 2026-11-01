# M10 Batch 23 — Single Example / Backup / Import

## 1. 结论、范围与环境

- 验收日期：2026-10-11（Asia/Shanghai）；执行人：Codex，本地自动化验收。
- 分支：`m10-share-import-export`；基准 HEAD：`a267443cafed55e5dc9fede58b9f0b27b3b415f8`。证据对应其上的未提交工作树。
- **Batch 23：PASS；T1007～T1017：DONE；M10 Gate：IN PROGRESS。**
- 用户批准将 Batch 22 未完成的 T1007 并入本批；按 T1010 → T1007 → Full Backup/Import 的依赖实施。T1018/T1019 保持 TODO；未创建最终 M10 Gate，未进入 Batch 23A/M11，未 commit/push。
- 依据：[Tasks](../../planning/tasks.md)、[Architecture §43～48/58](../../architecture/architecture.md)、[Batch 22](batch-22.md)、[M9 Gate](../m9/gate.md) 及用户批准的 §46 契约修订和安全备份回读要求。
- Windows / PowerShell 7.6.5；Node v24.12.0、npm 11.6.2、Playwright 1.62.1；Chromium 151.0.7922.34、WebKit 26.5。
- App/Engine = 0.0.0；Database Schema = 2；Saved Example Schema = 1；Backup/Share/Single Example Format 各为独立常量 1，数值相同不代表格式可互换。
- Rule = common-simple@1.0.0；content hash = `dbbbae8810ddfb22a271d4f529e84ac107731e55df319b2e6eec6772539fd14e`；未修改 RulePackage 或冻结规则。
- 部分继承 M9 的 Node fixture 显式使用 Engine 0.1.0，服务版本与 fixture 匹配，并另外测试不兼容路径；生产浏览器使用真实构建 Engine 0.0.0。
- 当前工作树未执行 GitHub 托管 CI；此前 CI PASS 不替代本批托管验证。

## 2. Task 验收矩阵

| Task | 结果 | 实际证据 |
| --- | --- | --- |
| T1007 | DONE / PASS | 完整 URL below/equal/above 边界；legal-win、cannot-win、wait-analysis、discard-to-ready 均真实下载 mahjong-example；不截断、文字复制保留 |
| T1008 | DONE / PASS | 严格独立 FullBackup Schema；Saved/Trash/Draft/Settings/Rule Snapshots；排除 lease、writeToken、Undo、Worker |
| T1009 | DONE / PASS | Schema → canonical JSON → SHA-256 integrity；实际浏览器下载、重新解析；M9 BackupExportPort 接入真实 Adapter |
| T1010 | DONE / PASS | 独立 SingleExampleResultSnapshot；四类内容 roundtrip；独立空浏览器 Context/DB 打开并使用本地 Engine 分析 |
| T1011 | DONE / PASS | 格式/版本/数量/草稿设置范围及风险隔离预览；高版本只读；预览不写外部数据 |
| T1012 | DONE / PASS | 新 local ID、引用重写、同名/同 ID/重复导入；事务失败不留半导入 |
| T1013 | DONE / PASS | 实际导出文件回读并核对完整内容后才最终确认；取消/失败/不匹配/陈旧状态不得覆盖；[独立证据](T1013.md) |
| T1014 | DONE / PASS | staging + 多表事务；清表后/记录写入后/设置写入后故障均 rollback；并发与双 Tab fence；[独立证据](T1014.md) |
| T1015 | DONE / PASS | 单牌例预览 → 现有 Replace Guard → 输入替换；新本地 revision；外部结果不可信、不自动 Saved |
| T1016 | DONE / PASS | 高版本、关键字段、缺失 exact Rule、hash/规则事实不匹配、Engine 不兼容只读；[独立证据](T1016.md) |
| T1017 | DONE / PASS | Share/Example/Backup 统一资源边界、严格 Schema、引用与 Domain 校验；恶意输入隔离拒绝；[独立证据](T1017.md) |

## 3. Architecture 与最终数据契约

### Architecture §46

已核对 Baseline、Rule Spec、Constitution、Spec：未发现强制 SingleExampleFile.resultSnapshot 等于 M9 SavedResultSnapshot 的上层约束。本批仅按批准补全 Architecture §46；Plan/Tasks/AGENTS 不存在写死旧契约的条目，无须机械同步。Tasks 只改本批状态。

SingleExampleFile 使用 `format: mahjong-example` / `SINGLE_EXAMPLE_FORMAT_VERSION`，保留：
- 显式 ShareableCalculatorState 输入、exact RuleRef、Engine Version、MinimalRuleSnapshot、Integrity；
- 独立 SingleExampleResultSnapshot：evaluation（legal-win/cannot-win）或 ready-analysis（wait/discard）；
- 当前 view.layer / candidateId，三层 evaluation 与 preset/sessionRule ready 语义；
- Ready 的 ordinary/ignore-winning-tile、点炮/自摸 primary/alternate、全部候选、legal/pending-context/structural-only 和引用，不提升待条件或仅结构成立为合法胡牌。

仅复用叶子 DTO/Schema，不复用 Saved/Share envelope。不携带其他 Saved、Draft、Preferences、lease、Undo、Worker 或本地当前 revision 身份。M9 SavedResultSnapshot、合法胡牌保存资格、Domain/Engine 均未改。

FullBackup 使用 `mahjong-backup` / `BACKUP_FORMAT_VERSION`、App Version、exportedAt、Integrity。Saved/Trash 复用 M9 原 DTO；唯一 Draft 保留正式输入、transient、编辑目标/来源等契约，但不导出锁和写令牌；Settings 只含既有轻量偏好；Rule Snapshots 保留原始结果复现所需资料。没有新建第二套数据库或 M9 持久模型，没有数据库升级。

### 信任、兼容与打开

外部 JSON → unknown → 资源/Schema/完整性/兼容校验 → 隔离预览。支持版本内检查 RuleRef、Engine、层、candidate、RuleSnapshot 引用与 Mahjong Domain 约束。安全 envelope 完整性先验后再解析具体叶子格式；所有校验在写入之前完成。

单牌例打开复用 T916：Guard 内可 flush 当前本地 Draft/续租，但成功前不写外部输入。成功后只替换已验证输入，生成本地新 revision/身份、清空正式分析结果；用户运行当前受信 Engine + 已安装 exact compatible Rule 后才形成本地正式结果。文件结果持续属于外部历史事实。不能安装/执行文件中的规则代码，不能自动换最新版。

缺失 exact Rule/Engine 或关键版本不兼容，只读保留原文件；不重算、不替换、不持久化。仅明确允许的非语义 annotations 可忽略且提示，原文件仍保留。普通 Hash 不是签名，JSON/Base64/压缩不是加密。

## 4. Merge、Restore 与安全备份

- Merge：所有持久实体 foreign ID 重新分配，source.saved-example、Draft 编辑来源等引用同步改写；RuleRef/Meld 等语义 ID 不误当数据库身份。允许同名/重复导入，不覆盖已有记录。合并只新增 Saved/Trash/Snapshots，本地唯一 Draft 和 Settings 保留，UI 明确提示；导入文件的 Draft/Settings 由覆盖恢复承载。
- Restore：校验/预览 → 保护当前本地 Draft → 生成当前完整安全备份 → 用户回读实际下载文件 → Schema/integrity/完整内容一致性验证 → 重查本地指纹/ownership/token → 最终确认 → staging → transaction → commit。
- 下载 API 被调用不等于已可靠备份。回读取消、失败、不匹配，不进入覆盖。等待中 Saved/Draft/Settings、document identity、owner/token、lease 有变化，旧请求失效。
- 预览与事务分别保存 compare-and-swap 基线；忽略正常 heartbeat 的 expiresAt 续租，但不忽略 owner/token，另验证 lease 未过期。即使确认期间发生接管，事务入口仍检查。
- 四个业务 IDB store 同一事务；Settings 沿用 M9 localStorage 偏好 Port，在事务失败时补偿原始值。三类故障点及真实 IDB abort 验证原数据不变。
- 成功恢复后导入 Draft 进入“继续上次牌面”待决，不被旧 Calculator 后台 flush 覆盖。导入 Draft 不继承外部 revision/token/lease。
- Temporary Mode 明确禁止 Merge/Restore；单牌例出站不依赖 IDB，文本/分享保留。当前 Draft 无法可靠保护时，入站只能预览，不能替换。

## 5. 最终实际命令与结果

以下在最终代码上实际执行，不沿用修复前 PASS。最后只新增文档和 Task 状态，不再修改代码。

| 命令 | 结果 |
| --- | --- |
| npm.cmd run format:check | PASS |
| npm.cmd run lint | PASS，0 warning |
| npm.cmd run typecheck | PASS |
| npm.cmd run test | PASS，97 files / 538 tests |
| npm.cmd run test -- src/application/data-transfer/data-transfer.batch-23.test.ts | PASS，40 tests；最终全量与定向联合再次覆盖 |
| 下列 10 文件联合定向命令 | PASS，10 files / 170 tests |
| npm.cmd run test:architecture | PASS |
| npm.cmd run build | PASS；Tile Asset 完整；Rule build validation 81/78/3、6 sources |
| npm.cmd run test -- --config vitest.encyclopedia.config.ts | PASS，1 file / 2 tests，真实 dist 产物 |
| node scripts/run-e2e.mjs e2e/data-transfer-batch-23.spec.ts --workers=2 | PASS，20/20（两浏览器各 10） |
| node scripts/run-e2e.mjs --workers=2 | PASS，100/100（Chromium 50、WebKit 50），3.7 分钟 |
| git diff --check | PASS |

联合定向实际命令：

```text
npm.cmd run test -- src/application/data-transfer/data-transfer.batch-23.test.ts src/application/share/share.batch-22.test.ts src/infrastructure/share/share-codec.property.test.ts src/features/share/ShareActions.test.tsx src/application/examples/saved-example.batch-20.test.ts src/features/saved-examples/saved-examples.batch-20.test.tsx src/application/persistence/persistence.batch-21.test.ts src/features/saved-examples/persistence.batch-21.test.tsx src/application/persistence/batch-21a.test.ts src/features/saved-examples/local-data-settings.batch-21a.test.tsx
```

- Codec 含固定种子 64 组 property、格式封装、malformed/oversized/truncated/decompression abuse；未改 DEFLATE 格式或引入依赖。
- 本批包含四种内容 roundtrip、空设备打开、全备份 roundtrip、重复合并/引用重写、安全回读、rollback、并发、未来版本、恶意输入。
- 全量 E2E 含 M8 百科导航/筛选/示例/Deep Link/Guard；M9 Saved/Draft/Trash/Undo/多标签/Temporary Mode/迁移/清除；Batch22 分享摘要/三层结果/修订身份/Clipboard/压缩能力/安全回归。
- E2E 使用生产 dist 与真实浏览器 IndexedDB；新增案例捕获并断言无 console error/warning/pageerror。没有任意 sleep 放宽测试。
- 原有已跟踪截图在测试运行后恢复运行前字节，未用新截图改写历史验收记录；本次证据为上述实际测试记录和可重跑测试源。

## 6. 修改文件清单

新增：
- src/application/data-transfer/data-transfer-service.ts
- src/application/data-transfer/data-transfer.batch-23.test.ts
- src/application/data-transfer/exchange-files.ts
- src/application/data-transfer/ports.ts
- src/schemas/data-transfer/file-schema.ts
- src/schemas/external-input/resources.ts
- src/infrastructure/data-transfer/json-files.ts
- src/infrastructure/db/dexie-data-transfer.ts
- src/features/data-transfer/DataTransferPanel.tsx
- e2e/data-transfer-batch-23.spec.ts
- 本报告及 T1013/T1014/T1016/T1017 四份证据。

修改：
- docs/architecture/architecture.md（仅 §46）、docs/planning/tasks.md（仅 T1007～T1017 状态）。
- src/app/bootstrap/calculator-bootstrap.ts、src/app/routes/AppRoutes.tsx、src/pages/settings/SettingsPage.tsx（服务装配）。
- src/application/persistence/draft-controller.ts（编辑身份、导入后 Draft 重载与暂停期间 lease 续租）。
- src/application/share/share-service.ts、src/features/share/ShareActions.tsx（正式 Single export/fallback）。
- src/features/saved-examples/LocalDataSettings.tsx（真实 Backup Adapter 说明）。
- src/infrastructure/db/dexie-rule-snapshots.ts（重分配 snapshot ID 后按 exact RuleRef/hash 查找）。
- src/infrastructure/preferences/local-preferences.ts（恢复成功后同步偏好）。
- src/schemas/persistence/batch-21-schema.ts（仅导出既有 minimalRuleSchema）、src/schemas/share/share-input-limits.ts（共用资源遍历）。
- src/test/helpers/share-fixture.ts、src/features/share/ShareActions.test.tsx、e2e/persistence-batch-21a.spec.ts、e2e/share-batch-22.spec.ts（真实 Adapter 联验，未削弱安全断言）。

## 7. 限制、边界与下一步

- Settings 位于 localStorage，不宣称它与 IndexedDB 具备跨存储、操作系统强杀级原子提交；可捕获失败使用原值补偿，并在破坏性恢复前要求实际文件安全回读。未承诺系统强杀绝对保存。
- 普通导出仅报告文件已生成并提醒确认下载；破坏性操作另有强制回读。Hash 不能证明来源真实。
- 当前 JSON 文件安全预算 32 MiB，不是 Saved 数量上限。超限明确失败，不截断；大文件流式处理未加入。
- 原有 Vite configLoader/native 扩展名提示、bundle >500kB、PWA inlineDynamicImports 弃用以及 Node NO_COLOR/FORCE_COLOR 提示为非阻断；未抑制警告或做无关重构。
- 未新增依赖、后台服务、网络上传、执行规则代码、ruleId 业务分支；未改 Domain/Engine、冻结 Baseline/Spec/RuleSpec、M9 保存资格。
- 工作区外预存的 02_Document/20260803.docx 修改未触碰。
- **下一推荐 Batch：Batch 23A / T1018～T1019；是否可以继续：YES（等待用户批准，不自动开始）。M10 Gate 尚未通过。**

