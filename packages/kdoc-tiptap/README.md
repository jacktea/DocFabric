# KDoc / Tiptap Adapter

`@docfabric/kdoc-tiptap` 提供纯数据双向转换，KDoc V1 是唯一持久领域格式。
Tiptap JSON 只供编辑器内存使用，提交 Working Copy 前必须反向转换并经过服务端校验。

## 接口与映射

`kdocToTiptap(unknown): AdapterResult<TiptapDocument>` 与
`tiptapToKdoc(unknown): AdapterResult<KDocDocument>` 同步返回
`{ok:true,value}` 或 `{ok:false,issues:[{path,code,message}]}`。失败无部分结果，
`path` 是输入上的 JSON Pointer（根为 `""`）。导出正文、节点、Mark、JSON、
诊断与结果类型；节点的严格属性/父子规则由运行时正式 Schema 校验，TypeScript
的结构类型不能替代该校验。

- 根 `document` ↔ `doc`；`divider` ↔ `horizontalRule`。
- 全部块（包括 listItem/tableRow/tableCell/step/tab）`id` ↔ `attrs.id`；
  其余 30 类节点与 9 类 Marks 的名称、属性、数组顺序和文本分段保持。
- `documentLink` 保留作者文字、格式和 occurrence 属性。适配器在两个方向拒绝重叠或不连续的 occurrence。
- 空 doc/paragraph/heading/codeBlock 可以省略编辑器 content，反向恢复正式空数组。
  其他未知/额外/空值属性均不自动清洗或修复；缺失 ID 不自动生成。
- Snippet 固定精确正整数 revision。Image 只保留 assetId 与可选 altText：
  省略、显式空字符串、具体文本三态不同；不复制默认 AltText、不存 URL 或版本字段。
- 非法父子关系、重复 ID、未知节点/Mark/属性、任意 HTML 节点、
  javascript/协议相对链接、非白名单 Embed 均 fail-closed。普通文本中的 HTML
  字符只是文本，本包不渲染 HTML。
- 输入必须为有限、无环 JSON，最大嵌套深度 128；拒绝访问器、稀疏数组及非 JSON 值。
  转换结果与输入独立，无 I/O、随机 ID、引用解析或业务权限判断。

这是编辑器 JSON 合同，后续 P2-T005 的 Tiptap extensions 必须显式注册这些名称和
严格属性（尤其稳定 id 与可省略的 AltText），并验证真实编辑器事务/序列化行为。
本项没有创建编辑器、DOM、粘贴 HTML 解析器或保存 API；不能由 JSON 往返测试推断
浏览器编辑、权限、引用批准或发布解析已经完成。

## 正式合同与生成

唯一领域来源为 [KDoc Schema](../kdoc-schema/schema.json)。
`scripts/kdoc-tiptap-codegen.mjs` 从其生成静态 Ajv 校验器与节点元数据；
discriminator 只选择既有互斥 const 分支，不改变验证集合。
生成器内联等价 Unicode 长度辅助函数，输出无 Node、require、eval 或运行时编译依赖。
`src/generated/validator.d.ts` 声明生成函数的诊断接口。

生成文件需提交；`node scripts/kdoc-tiptap-codegen.mjs write` 更新，
`node scripts/kdoc-tiptap-codegen.mjs check` 精确复验，已接入根 validate-contracts。
构建产物为 `dist/index.js` / `dist/index.d.ts`，生成文件保留在 dist/generated。
本包不依赖 Tiptap 或 Node API，供未来编辑器包导入。

## 验证

从仓库根执行：

```sh
pnpm --dir packages/kdoc-tiptap test
pnpm --dir packages/kdoc-tiptap build
pnpm lint
pnpm test
pnpm build
pnpm validate-contracts
```

测试覆盖共享 fixture 全矩阵、30 节点/9 Marks、已有 validator 交叉校验、嵌套 ID、
引用与 AltText 三态、输入隔离、空容器、非法节点/属性/Mark/链接等诊断。
业务批准状态、实体存在/作用域/权限、素材版本绑定继续由 Core/Publication 处理。
