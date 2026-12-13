# M10 Batch 23A — 选择性导出与 JSON 保管提示

- 日期：2026-12-13（Asia/Shanghai）；执行人：Codex，本地自动化与代码复核。
- 分支：`m10-share-import-export`；基准 HEAD：`45789db59fe53f0b03380ac3698b230dc5ecbba1`，以下针对其上的最终未提交工作树。
- 依据：[Tasks §14](../../planning/tasks.md)、[Plan §14](../../planning/plan.md)、[Architecture §43～46](../../architecture/architecture.md)、[Spec §35](../../product/spec.md)。前置 [M9](../m9/gate.md)、[Batch 22](batch-22.md)、[Batch 23](batch-23.md)。
- Windows / PowerShell；Node v24.12.0、npm 11.6.2、Playwright 1.62.1；Chromium 151.0.7922.34、WebKit 26.5。浏览器使用本地生产构建、真实 IndexedDB；持久化单元测试使用 fake-indexeddb。
- App / Engine 0.0.0；Rule common-simple@1.0.0，content hash `dbbbae8810ddfb22a271d4f529e84ac107731e55df319b2e6eec6772539fd14e`。DB 2、Saved 1、Backup 2、Share 1、Single Example 1。部分继承 M9 的 Node fixture 显式绑定测试 Engine 0.1.0，并非生产版本。
- 结论：**T1018、T1019 DONE；Batch 23A PASS**。最终里程碑见 [M10 Gate](gate.md)。未执行本工作树 GitHub 托管 CI，未 commit / push。

## 1. 逐项验收

| Task / 依赖 | 测试与判定 | 结果 |
| --- | --- | --- |
| T1018 / T902、T1008 | 用户显式勾选；单选、多选、同名不同 ID；空库无记录，空选禁用且服务拒绝；非本服务签发或重复记录不得导出 | PASS |
| T1018 / 依赖闭包 | 读取 Saved 全记录、原结果、RuleRef、Engine、数据版本，文件保留 Single Example 格式版本。准确匹配规则 ID、版本及 manifest contentHash；验证快照本身完整性。共享依赖去重，缺失、重复、额外字段或引用不一致不进入可导入状态 | PASS |
| T1018 / 一致性 | Dexie reading hook 验证两个表使用同一 readonly transaction。确认后下载前再次读取并比较记录及快照；修改、删除、仅依赖快照变化均拒绝，底层文件适配器零调用 | PASS |
| T1018 / 多标签 | 另一真实标签先接管、继续草稿，再从界面更新原记录或移入回收站。旧窗口只读，旧确认得到 EXPORT_SELECTION_CHANGED，下载数为零，新主提交内容不变 | PASS |
| T1018 / v2 Selected | 两浏览器真实下载后在独立空 Context 合并。Saved / Snapshot 新 ID、历史结果不变，按准确规则引用可读取；本地 Draft、Trash、Settings 保留。未选牌例、运行时锁、令牌、Undo、Worker 等不在文件内 | PASS |
| T1018 / 权限 | Selected 只能 Preview / Merge。直接调用恢复用例拒绝 SELECTED_CANNOT_RESTORE；将 Selected 回读为安全证明拒绝 SAFETY_BACKUP_MISMATCH；无破坏性写入 | PASS |
| T1018 / v1 与 v2 Full | v1 原文、原版本、原始摘要校验；无 scope 的严格 Full 才补内存 scope。v1 合并、v1 恢复前生成 v2 Full 并实际回读；伪 v1 Selected、v2 无 scope 只读。v2 Full 合并、恢复、回滚与清除保护通过 | PASS |
| T1019 / T1009、T1010、T1018 | Full / Selected / Single 全部经统一有名称的原生对话框，显示类型、含与不含的内容、未加密、hash 仅检查完整性不认证身份、保管与分享责任。确认调用下载，取消不创建 Blob、不调用适配器、不产生下载 | PASS |
| T1019 / 其他入口 | 超长链接降级、Restore 及 Clear Data 的安全备份复用披露；Escape 或取消不进入回读、覆盖或清除。接受披露不代替实际安全文件回读与并发复核 | PASS |
| 存储与下载故障 | IndexedDB 不可用、可读但配额失败、下载失败均不报成功。Temporary Mode 拒绝 Full、Safety 和 Selected；真实手动录牌计算后可确认并下载内存 Single，回读验证 legal-win | PASS |

证据：[应用与事务测试](../../../src/application/data-transfer/data-transfer.batch-23a.test.ts)、[披露组件测试](../../../src/features/data-transfer/ExportDisclosure.test.tsx)、[双浏览器专项](../../../e2e/data-transfer-batch-23a.spec.ts)、[原恢复与导入测试](../../../e2e/data-transfer-batch-23.spec.ts)。

## 2. 实现和复核

- §43 是经批准的备份交换契约补全。未发现高优先级文档要求单一 Full envelope 或禁止版本升级；Plan、Tasks、AGENTS 无需改写任务含义。新备份同属 `mahjong-backup`，必须显式指定 v2 scope。旧文件仅在原始完整性验证后补读取权限，原文不重写；无需 DB migration，也不改变历史规则或计算结果。
- Selected 从已签发选择直接构造 DTO，不从 Full 删除字段。导入复验原始输入，不能通过篡改预览对象获得权限。仅在合并暂存时适配已有记录映射；合并事务只追加记录及必要依赖，不能使用文件 ID 覆盖本地数据。
- 下载接口前先在内存校验内容并按实际类型展示提示；用户确认后才重查并调用浏览器下载。普通导出要求自行确认文件已保存在设备中。破坏性操作仍强制读回匹配本次签发内容的完整备份。
- 中断前最后一次失败发生在第二次导出：刷新后重置选择，但测试已对旧的已勾选控件调用 check，按钮保持禁用。现按刷新后的名称定位、先验证未勾选再操作。原场景独立重跑 2/2 PASS；未增加 sleep、放松断言或取消保护。
- 本轮另以配额失败但 IDB 可读的测试复现：草稿 flush 在 Temporary Mode 可直接返回，Full 可能误用旧草稿。现于 Full 刷新前后、Safety 读取前和实际下载前检查存储能力。修复前新用例失败，修复后通过。

## 3. 最终实际验证

| 命令或范围 | 结果 |
| --- | --- |
| `npm.cmd run format:check`、`npm.cmd run lint`、`npm.cmd run typecheck` | 均 PASS；lint 0 warning |
| `npm.cmd run test` | PASS，99 files / 560 tests |
| Batch 23A 应用、Schema、事务、组件 | PASS，2 files / 22 tests |
| Batch 23 Data Transfer + Batch 22 Share / Codec / UI | PASS，4 files / 77 tests |
| M9 Saved、Draft、锁、Temporary Mode、迁移与清除 | PASS，7 files / 96 tests |
| M8 百科、RulePackage、Rule Cases | PASS，6 files / 31 tests |
| `npm.cmd run test:architecture` | PASS，import boundaries |
| `npm.cmd run build` | PASS，Tile Asset 完整；规则 81 参考 / 78 启用 / 3 不支持，6 sources |
| M8 实际 dist 产物 | PASS，1 file / 2 tests；百科 revision `a105d525f540c182c09abbc57e590d3bbfa3d5902c1aaaa2796443425e1b360b` |
| `npm.cmd run test:pwa:artifacts` | PASS，仅既有 M0 脚手架检查 |
| `node scripts/run-e2e.mjs e2e/data-transfer-batch-23a.spec.ts --workers=2` | PASS，16/16，Chromium、WebKit 各 8 |
| `node scripts/run-e2e.mjs --workers=2` | PASS，116/116，Chromium 58/58、WebKit 58/58，4.5 分钟 |
| `git diff --check` | PASS |

定向命令（定向与全量存在重叠，不相加）：

```text
npm.cmd run test -- src/application/data-transfer/data-transfer.batch-23a.test.ts src/features/data-transfer/ExportDisclosure.test.tsx --reporter=verbose
npm.cmd run test -- src/application/data-transfer/data-transfer.batch-23.test.ts src/application/share/share.batch-22.test.ts src/infrastructure/share/share-codec.property.test.ts src/features/share/ShareActions.test.tsx
npm.cmd run test -- src/application/examples/saved-example.batch-20.test.ts src/features/saved-examples/saved-examples.batch-20.test.tsx src/infrastructure/db/broadcast-editor-lock.test.ts src/application/persistence/persistence.batch-21.test.ts src/features/saved-examples/persistence.batch-21.test.tsx src/application/persistence/batch-21a.test.ts src/features/saved-examples/local-data-settings.batch-21a.test.tsx
npm.cmd run test -- src/application/encyclopedia src/pages/encyclopedia src/test/rule-cases/common-simple/structure-rule-cases.test.ts src/content/rules/common-simple/rule-package.test.ts
npm.cmd run test -- --config vitest.encyclopedia.config.ts
```

## 4. 修改范围和限制

- 文档：[Architecture §43](../../architecture/architecture.md)、[Tasks 状态与 Gate](../../planning/tasks.md)、本报告与 [Gate](gate.md)。历史报告及截图保持原验收版本。
- 装配与版本：`src/app/bootstrap/calculator-bootstrap.ts`、`src/app/routes/AppRoutes.tsx`、`src/app/version/index.ts`。
- 交换契约与应用：`src/schemas/data-transfer/file-schema.ts`、`src/application/data-transfer/{ports,exchange-files,data-transfer-service,export-disclosure}.ts`、`src/application/share/share-service.ts`。
- 存储与界面：`src/infrastructure/db/dexie-data-transfer.ts`、`src/features/data-transfer/{DataTransferPanel,ExportDisclosure}.tsx`。
- 测试：`src/application/data-transfer/data-transfer.batch-23.test.ts`、`src/application/data-transfer/data-transfer.batch-23a.test.ts`、`src/features/data-transfer/ExportDisclosure.test.tsx`、`e2e/export-consent.ts`、`e2e/{data-transfer-batch-23,data-transfer-batch-23a,share-batch-22,persistence-batch-21a}.spec.ts`。
- 未改变冻结文档、RulePackage、Domain / Engine、M9 保存资格或依赖；RuleRef 比较仅用于引用匹配，不按具体 ruleId 分支。未增加网络上传或云端能力。仓库已有的 `02_Document/20260803.docx` 变更不属于本批。
- 32 MiB JSON 文件预算为项目安全策略，不是数量上限；不支持用 hash 证明来源。真实设备磁盘落盘、系统强杀和微信真机未验证；Vite 原生加载扩展名、约 755 kB 主包、PWA 插件弃用、终端颜色及 Git 换行提示均为非阻断提示。无 M11 实现。
