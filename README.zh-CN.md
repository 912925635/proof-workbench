# ProofWorkbench

[English](readme.md) | 简体中文 | [最新正式版 (v0.3.0)](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) | [发布说明](docs/releases/v0.3.0.md)

**ProofWorkbench** 是一个独立维护、采用 MIT 许可的数学研究与证明审查工作台，围绕 Quarto Markdown（`.qmd`）、Pandoc JSON 与可选独立 AI 审查后端构建。本项目衍生自上游 [`powergiant/qmd-prover`](https://github.com/powergiant/qmd-prover)，原有版权与许可声明完整保留在 [LICENSE](LICENSE)。

ProofWorkbench 在 `skills/proof-workbench/` 下采用“引擎与文档分离”的双半结构：

- **引擎端**（系统 `PATH` 上的 `proof-workbench` 命令，同时保留 `qmd-prover` 兼容别名）—— 无第三方依赖的 Node.js 调度器，通过 Pandoc JSON 解析 `.qmd` 语义、构建全局依赖图、隔离局部证明检查、确定性合成全局状态，并驱动证明审查工作台。
- **Skill 文档端**（`SKILL.md`、`references/`、`agents/`）—— 纯文档型指令集，可安装到 **Claude Code**、**Codex** 等编码助手环境中。

现有 `.qmd-prover/` 状态目录、`qmd-prover` 命令、`qmd-prover:` YAML front-matter 键、`qmd-prover-contract` v28 合约块、`QMD_PROVER_*` 环境变量（`PROOF_WORKBENCH_*` 优先级更高）、`schema_version: 8` 及 `verifier_protocol_version: 6` 均继续完全兼容。

---

## 相比上游 `qmd-prover` 的核心增量

在原有 QMD 编译与独立证明核验闭环之上，ProofWorkbench 新增了以下四项核心能力：

1. **TeX–QMD 已有论文源文忠实性审查闭环（`workbench sources`）**
   将 LaTeX 论文中的定理陈述与证明片段（通过 TeX 标签或精确 UTF-8 字节区间）绑定至 QMD 事实节点，追踪字面 `\input` / `\include` / 本地 `.sty` 与 `.cls` 上下文指纹，并支持记录人工审查回执或显式触发 AI 对齐审计。支持结构化问题归因（`conversion_error`、`silent_repair`、`omission`、`added_assumption`、`added_derivation`、`quantifier_or_condition_drift`、`equivalence_normalization`、`other`）；只读命令 `sources status` 会综合绑定状态与数学快照计算 `manuscript_review` 组合结论（`verified-against-source`、`verified-with-additions`、`manuscript-math-rejected`、`manuscript-math-pending`、`blocked-by-silent-repair`、`blocked-by-conversion-mismatch`、`blocked-by-alignment`、`stale`），一旦转换过程中静默修补了原稿漏洞即 fail-closed 阻断。
2. **Antigravity（`agy`）ACP 审查后端（`verification.backend: agy`）**
   通过隔离的 ACP stdio 生命周期驱动 `agy` CLI（`initialize` → `session/new` → 依次两次调用 `session/set_config_option` 分别设置 `model` 与 `thought_level` → `session/prompt` → `session/close`）。强制要求显式配置非空 `verification.model`（绝不静默回退或降级模型/推理档位）、拒绝服务端 tool/permission 请求、保留非敏感 JSON-RPC 错误码、归档 `agy-acp-events.jsonl`，并在正常结束、超时或取消时清理 POSIX 进程组。
3. **证明审查工作台（`workbench sessions / jobs / history / costs / render`）**
   在 `.qmd-prover/workbench/v1/attempts/` 留存不可变执行尝试记录；支持冻结审查计划并用 1–3 个本地 worker 并发执行（`workbench jobs` 支持 `--jobs 1..3`、`--recheck` 及 `pause` / `resume` / `cancel` / `recover` / `retry`，并配合 `workbench watch` 监听变化）；提供只读历史对比、token 用量及基于显式费率表的费用汇总，以及 `proof-workbench workbench render` 静态可追溯报告页面。
4. **仅源码检出可用的 Shadow 证明分解审查（实验性）**
   在仓库检出目录下，[Shadow 证明分解审查（`tooling/proof-review`）](docs/designs/proof-review-shadow.md) 可基于现有 schema-v8 / protocol-v6 的 proof-mode 验证记录制备证明义务（obligations）并独立审计分解忠实性；现阶段数学 `outcome` 固定为 `inconclusive`，不改动任何官方裁决、QMD 原文或缓存。

---

## 工作原理

### 书写规范与语义块

所有数学内容写在纯文本 `.qmd` 文件中。每条定义、引理、命题、定理、推论及其证明各自占一个 `:::` 围栏块，证明必须在行文中用 `@id` 显式引用所依赖的前提：

```markdown
::: {#def-even .definition name="Even number" date="2026-07-13"}
An integer $n$ is **even** when $n = 2k$ for some integer $k$.
:::

::: {#thm-sum-even .theorem name="Sum of two even numbers" date="2026-07-13"}
If $a$ and $b$ are even, then $a + b$ is even.
:::

::: {.proof of="thm-sum-even"}
By @def-even, write $a = 2k$ and $b = 2m$. Then $a + b = 2(k + m)$,
which is even by @def-even.
:::
```

- **`:::` … `:::`** 划分独立语义块，行内与行间数学公式使用 `$…$` 与 `$$…$$`。
- **`#def-even` / `#thm-sum-even`** 是跨项目唯一的标签，前缀必须与类型一致（`def-`、`lem-`、`prp-`、`thm-`、`cor-`）。
- **`date="YYYY-MM-DD"`** 与 **`name="…"`** 分别记录声明日期与可读标题。
- **`.proof of="thm-sum-even"`** 将证明与命题陈述严格分离；跨文件依赖时，生产端标注 `export="ID"`，消费端在 front matter 的 `qmd-prover:` 字段中显式导入。
- **`@def-even`** 在证明中的出现即构成一条依赖边；核心目标使用 `thm-main-*` 前缀并附带 `.theorem .goal`，锁定命题陈述与标题防止被静默改弱。

### 双层检查与状态模型

1. **机械结构检查（无 AI）**：通过 Pandoc JSON 检查块格式、日期、ID 唯一性、跨文件导入作用域、引用解析、陈述锁定与依赖环路。
2. **独立审查器检查（可选 AI）**：单独配置的审查模型每次仅针对一条证明，只输入目标命题陈述、当前证明内容及其直接引用的依赖**陈述**（不传入上游依赖自身的证明）。

全局状态按确定性规则合成为以下八种状态之一：

- **`open`** —— 已陈述命题，尚无证明（或为空块 / `.draft` 草稿）
- **`unverified`** —— 机械结构完好且就绪，但尚无独立审查结论
- **`rejected`** —— 审查器认定该证明或反驳存在错误或关键缺失
- **`blocked`** —— 本条局部证明已通过，但依赖闭包中至少一项上游前提尚未全局通过
- **`broken`** —— 存在结构错误（格式/ID/日期错误、未解析或越界引用、依赖环、受保护目标被篡改等）
- **`verified`** —— 本条局部通过 **且** 上游整个依赖闭包均已 `verified`
- **`disproved`** —— `.disproof` 反驳局部通过且其依赖闭包全局有效
- **`abandoned`** —— 标记 `.abandon`，不参与验证且不可作为前提被引用

> [!IMPORTANT]
> **验证边界与适用范围说明**
> - **AI 审查属于非形式条件审计**：独立数学审查与 TeX 对齐审计均为条件性自然语言 AI 审查，**不能替代** Lean/Coq/Isabelle 等形式化验证、数学严格证明证书或人工同行评审。
> - **`backend: none` 永不授予已验证状态**：未配置并登录可用审查 CLI（`codex`、`claude`、`agy` 或自定义 `command`）时，项目仅执行机械检查，证明始终保持 `unverified`。
> - **源文对齐不等价于数学成立**：哈希一致或对齐回执仅刻画 TeX 与 QMD 的忠实映射；仅当对齐成立（无静默修补或转换失配）且当前发布的数学快照给出确定结论（无未确认 `added_derivation` 增补且为 `verified` → `verified-against-source`，或被判定为 `rejected` / `disproved` → `manuscript-math-rejected`）时，`applies_to_manuscript` 才为 `true`。
> - **单机本地锁语义**：多 worker 队列协调锁（`workbench jobs`）仅适用于单机本地文件系统，不提供跨主机或网络共享挂载上的分布式锁保障。

---

## 安装指南

### 环境依赖

- **Node.js 20+**（必需）
- **Pandoc**（必需 —— Quarto 安装包内置了 Pandoc；若 Quarto 内置的 `pandoc` 不在 `PATH` 上，请在 `tools.pandoc` 或 `PROOF_WORKBENCH_PANDOC` 中指定其路径）
- **Quarto**（可选 —— 仅在需要将项目渲染为 HTML、LaTeX 或 PDF 证明书时使用）
- **独立审查 CLI**（可选 —— 已登录的 `codex`、`claude` 或 `agy` CLI，或符合 packet 协议的自定义可执行程序）

### 方式一：从 GitHub Release 安装（`v0.3.0`，推荐）

从 [ProofWorkbench v0.3.0 Release](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) 下载 `proof-workbench-0.3.0.tgz` 与 `SHA256SUMS.txt`，校验 SHA-256 后全局安装编译精简包，并安装文档型 Skill：

```bash
sha256sum -c SHA256SUMS.txt
npm install -g ./proof-workbench-0.3.0.tgz

proof-workbench version
proof-workbench doctor --print

# 为你的 AI 编程助手复制纯文档 Skill：
proof-workbench install                  # 仅当前项目 → ./.claude/skills/proof-workbench
proof-workbench install --global         # Claude Code 全局 → ~/.claude/skills/proof-workbench
proof-workbench install --global --codex # Codex 全局       → ~/.codex/skills/proof-workbench
```

### 方式二：从 Git 源码检出安装

```bash
git clone https://github.com/912925635/proof-workbench
cd proof-workbench
npm install

# 1. 将 `proof-workbench`（及兼容别名 `qmd-prover`）挂载到 PATH：
npm install -g .

# 2. 检查版本与运行环境：
proof-workbench version
proof-workbench doctor --print

# 3. 安装纯文档 Skill：
proof-workbench install --global --codex # 使用 Claude Code 时去掉 --codex
```

`npm install -g .` 与 `npm link` 会以软链接方式把当前检出目录挂到全局 `node_modules`，而非复制打包：请保留仓库目录并在修改 `src/` 后重新执行 `npm run build`。如需不依赖源码目录的独立副本，请使用 [v0.3.0 Release 压缩包](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) 或运行 `npm install -g "$(npm pack)"`。

---

## 快速上手（配合 AI 编程助手）

日常研究可以直接通过与 Claude Code 或 Codex 对话完成全部流程。

### 1. 创建项目目录并启动助手

```bash
mkdir ~/Documents/Projects/godel-completeness
cd ~/Documents/Projects/godel-completeness
claude      # 或运行: codex
```

Windows 用户请在 PowerShell 中执行上述命令，或直接在 Claude Code / Codex 桌面端中打开该目录。

### 2. 让助手安装工具与 Skill

对助手说：

> **"Install the proof-workbench skill from `github.com/912925635/proof-workbench`. First read its `readme.md` carefully. Then check that Node, Pandoc, and Quarto are set up, and set it up in this folder."**

助手会按 [给 AI 助手：安装 ProofWorkbench](#给-ai-助手安装-proofworkbench) 完成初始化，写入 `AGENTS.md`、`_quarto.yml` 与 `.qmd-prover/` 初始配置，并在首次检查时生成编译与快照状态（结构与样例项目 [`examples/godel-completeness/`](examples/godel-completeness) 一致）。

### 3. 写下初始研究笔记

在目录中放入一段简单随笔，例如 `completeness.md`：

```text
The godel completeness say that the free first order logic is complete.
```

### 4. 转化为受保护的主目标

> **"Read my note `completeness.md` and formulate the main theorem it describes as a ProofWorkbench goal."**

助手会创建 `completeness.qmd`，将命题写入带 `.theorem .goal` 的 `thm-main-godel-completeness` 块，并锁定陈述与标题以防后续证明过程中被悄悄改弱。

### 5. 展开证明并迭代检查

> **"Prove the main goal. Add whatever lemmas you need, then check the project and tell me what is proved and what is still blocked."**

助手会在 `workspace/` 下拆解定义、引理与证明，使用 `proof-workbench inspect` 边写边查，并按全局状态如实汇报哪些已验证、哪些仍未证明或被阻塞。

### 6. 旁路查看进度或渲染成书

可以在同一目录下新开第二个助手会话询问当前全局进度（不会打断正在推导的会话），也可以在 `proof-workbench render` 后运行 `quarto preview`（需安装 Quarto）在浏览器中浏览交叉引用的证明书与彩色依赖图。

---

## 配置独立审查器（`.qmd-prover/config.yml`）

初始化后会生成默认 `verification.backend: none`（纯机械检查模式）的 `.qmd-prover/config.yml`。如需开启独立 AI 审查，请按后端配置：

### Codex 或 Claude Code

```yaml
verification:
  backend: codex       # codex | claude | agy | command | none
  executable: ""       # CLI 不在 PATH 时填写绝对路径
  model: ""            # "" 表示使用 codex/claude 默认模型
  effort: high         # low | medium | high | xhigh | max
  citations: standard  # lenient | standard | strict
  rigor: standard      # lenient | standard | strict
```

### Antigravity（`agy` ACP 后端）

```yaml
verification:
  backend: agy
  executable: ""       # `agy` 不在 PATH 时填写路径
  model: "<model-id>"  # 必填非空模型 ID；为空时直接报错，绝不静默回退默认模型
  effort: high         # low | medium | high | xhigh | max
```

`backend`、`model`、`effort`、`fresh-context`、`citations`、`rigor`、`rigor-disprove`、`tools` 共 8 个键构成写入缓存指纹的**检查契约（checker contract）**，任一项变更都会使当前契约下的缓存失效并重新审查全部事实。环境变量具备最高优先级（`PROOF_WORKBENCH_PANDOC`、`PROOF_WORKBENCH_QUARTO`、`PROOF_WORKBENCH_VERIFIER`、`PROOF_WORKBENCH_VERIFIER_DEBUG`、`PROOF_WORKBENCH_DEBUG`，仍兼容旧前缀 `QMD_PROVER_*`；详见 [config.md](skills/proof-workbench/references/config.md)）。

---

## 核心 CLI 与证明审查工作台命令

### 项目检查、依赖图查询与渲染

```bash
proof-workbench version                       # 打印 tool (0.3.0)、schema (8)、protocol (6)、contract (28) 版本
proof-workbench doctor --print                # 检查 Node、Pandoc、审查器 CLI、Quarto 及版本漂移
proof-workbench init                          # 初始化或盘点 AGENTS.md 合约（绝不修改数学内容）
proof-workbench inspect project --print       # 编译全部 QMD、执行就绪检查并合成全局状态
proof-workbench inspect fact @ID --print      # 检查单条结果及其传递依赖闭包
proof-workbench inspect path workspace/       # 检查指定文件或目录下的所有事实
proof-workbench dependency frontier @thm-main-godel-completeness --print
proof-workbench check staleness --print       # 只读审计缓存是否过期（不调用模型，不改 QMD）
proof-workbench check math                   # 审计自包含公式（需可选 KaTeX 检查器）
proof-workbench render                        # 生成状态 QMD、JSON 报告与依赖图 SVG
```

新建项目的 Quarto 配置使用 KaTeX 渲染 HTML，并在输出 PDF 时保留 LaTeX 源文件。[公式审计](skills/proof-workbench/references/cli.md#check-math)可独立检查公式是否使用共享命令子集。

### TeX–QMD 已有论文源文忠实性审查

将 LaTeX 原稿中的命题与证明片段绑定到 QMD 事实节点，检测源码漂移，并写入人工审查回执或显式 AI 对齐审计：

```bash
proof-workbench workbench sources bind @lem-example --manifest binding.json
proof-workbench workbench sources status @lem-example
proof-workbench workbench sources review BINDING_ID --evidence alignment.json
proof-workbench workbench sources review BINDING_ID --backend codex --model MODEL --effort high  # AI 对齐审计当前仅支持 codex
```

`sources status` 会结合绑定状态与已发布的数学快照输出只读 `manuscript_review` 摘要：

| `manuscript_review.status` | `applies_to_manuscript` | 含义 |
|---|---|---|
| `verified-against-source` | `true` | 源文对齐且无未经确认的增补，同时数学快照闭包状态为 `verified` |
| `verified-with-additions` | `false` | 已对齐且 QMD 为 `verified`，但包含需作者确认的 `added_derivation` 辅助增补 |
| `manuscript-math-rejected` | `true` | 忠实于原稿的 QMD 表述被判定为 `rejected` 或 `disproved`（`attribution: manuscript`） |
| `manuscript-math-pending` | `false` | 已对齐，但数学快照缺失、已过期或仍未定论（`open` / `unverified` / `blocked` / `broken` / `abandoned`） |
| `blocked-by-silent-repair` | `false` | 对齐审计检出静默修补了原稿漏洞；QMD 通过并不代表原稿成立 |
| `blocked-by-conversion-mismatch` | `false` | 存在转换错误、量词/条件漂移、遗漏或未标注前提 |
| `blocked-by-alignment` | `false` | 绑定处于 `needs-review` 或 `unavailable` 状态 |
| `stale` | `false` | 基线之后绑定的 TeX 源码/上下文或 QMD 内容发生变动 |

### 会话溯源、冻结验证队列、历史与费用统计

```bash
proof-workbench workbench sessions list
proof-workbench workbench sessions show ATTEMPT_ID
proof-workbench workbench sessions resume ATTEMPT_ID   # 仅支持 Codex 会话；未加 --launch 时只输出启动描述且不改数学裁决
proof-workbench workbench jobs plan project --save review-plan.json
proof-workbench workbench jobs run review-plan.json --jobs 2
proof-workbench workbench jobs status RUN_ID
proof-workbench workbench history fact @lem-example
proof-workbench workbench costs RUN_ID --rates rates.json
proof-workbench workbench render
```

队列控制（`workbench jobs pause/resume/cancel/recover/retry` 与 `workbench watch`）、manifest 架构与结构化对齐归因字段完整说明请参阅 [workbench.md](skills/proof-workbench/references/workbench.md)。

---

## 给 AI 助手：安装 ProofWorkbench

> **如果你是被要求从 GitHub 安装 ProofWorkbench（`proof-workbench`，兼容 `qmd-prover`）的 AI 助手，请严格遵循以下步骤。** 切勿跳过环境检查；未经用户明确批准，绝不使用任何写入/同步参数（`--adopt-existing`、`--append-contract`、`--sync-contract`）或篡改现有项目规则。

1. **获取发布包或源码仓库。**
   从 [v0.3.0 Release](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) 下载 `proof-workbench-0.3.0.tgz` 与 `SHA256SUMS.txt`，或克隆 `https://github.com/912925635/proof-workbench`。

2. **在宿主机 `PATH` 上安装 `proof-workbench` 引擎（每台主机一次）。**
   先执行 `proof-workbench version`，若已返回版本号可直接跳至第 3 步；否则确认 Node.js 20+ 后通过 Release 压缩包或本地检出目录安装：

   ```bash
   proof-workbench version    # 已在 PATH 上？跳过本步
   # 方式 A：安装已校验的 v0.3.0 Release 压缩包（推荐）：
   # npm install -g ./proof-workbench-0.3.0.tgz
   # 方式 B：或从源码克隆并全局链接：
   git clone https://github.com/912925635/proof-workbench
   cd proof-workbench
   node --version             # 必须 >= 20
   npm install
   npm install -g .           # 将检出目录链接至 PATH 下的 `proof-workbench`（含 `qmd-prover` 别名）
   proof-workbench version    # 确认安装（tool 0.3.0 / schema 8 / protocol 6 / contract 28）
   ```

3. **安装纯文档 Skill。**
   优先安装到当前项目局部目录（`proof-workbench install`），仅当用户要求跨项目共享时使用 `--global`（使用 Codex 时加 `--codex`）：

   ```bash
   proof-workbench install            # 推荐：仅当前项目 → ./.claude/skills/proof-workbench
   proof-workbench install --global   # 全局共享       → ~/.claude/skills/proof-workbench
   ```

   由于宿主不会在当前会话中途自动重新加载新写入的 Skill，安装完成后请**立即用文件读取工具阅读命令输出中的 `SKILL.md` 路径**以直接按规范开展工作，并提示用户可按需重开会话以启用自动发现。

4. **运行 `doctor --print` 检查 Pandoc、Quarto 与审查器 CLI。**

   ```bash
   proof-workbench doctor --print
   ```

   Pandoc 为必需依赖（若用户已安装 Quarto，可指向其内置副本，例如 Apple Silicon macOS 上的 `/Applications/quarto/bin/tools/aarch64/pandoc`）；Quarto 仅用于最终渲染。缺失的可执行路径可写入 `.qmd-prover/config.yml` 或通过 `PROOF_WORKBENCH_PANDOC` / `PROOF_WORKBENCH_QUARTO`（及旧前缀 `QMD_PROVER_*`）设置。

5. **运行 `init` 初始化或盘点项目。**

   ```bash
   proof-workbench init
   ```

   当返回 `intent-required`、`append-required` 或 `sync-required` 时，向用户汇总现有文件与合约差异并请求授权后再运行 `--adopt-existing`、`--append-contract` 或 `--sync-contract`。`init` 绝不修改数学内容或自动创建定理。

6. **配置 `.qmd-prover/config.yml` 并运行首次检查。**
   成功的 `init` 已生成 `.qmd-prover/config.yml` 与 `.qmd-prover/.gitignore`（首次编译时亦会确保存在）。请在执行首次检查**之前**，将第 4 步中不在 `PATH` 上的 `tools.pandoc` / `tools.quarto` 路径写入 `.qmd-prover/config.yml`（或环境变量），并仅按用户要求设置 `verification.backend`（`none | claude | codex | agy | command`；若选用 `agy`，须同时设定非空 `verification.model`）。随后运行：

   ```bash
   proof-workbench inspect project
   ```

7. **再次运行 `proof-workbench doctor --print`**，确认所有必需依赖显示为 `available`。切勿把未验证或 `backend: none` 模式的结果表述为“已验证”。

---

## 参考文档与目录结构

### 参考文档

- [SKILL.md](skills/proof-workbench/SKILL.md) —— 面向 Agent 的日常工作流与检查闭环指南
- [命令参考](skills/proof-workbench/references/cli.md) —— 全部 CLI 命令、过滤器、退出码与审查 packet 协议
- [配置参考](skills/proof-workbench/references/config.md) —— `.qmd-prover/config.yml` 配置键、环境变量、`.external.qmd` 与 `.qmd-prover/` 目录布局
- [状态模型参考](skills/proof-workbench/references/status.md) —— 四维状态字段与全局合成规则
- [工作台参考](skills/proof-workbench/references/workbench.md) —— 会话留痕、TeX 源码绑定、对齐回执、任务队列与费用报告
- [项目契约](skills/proof-workbench/references/AGENTS.md) —— 数学项目根目录 `AGENTS.md` 中的规范合同
- [总体设计](docs/designs/design.md) · [运行时架构](docs/designs/architecture.md) · [Shadow 审查设计](docs/designs/proof-review-shadow.md) · [v0.3.0 发布说明](docs/releases/v0.3.0.md) · [示例项目](examples/godel-completeness)

### 仓库结构

```text
readme.md                         英文首页说明
README.zh-CN.md                   简体中文首页说明
skills/proof-workbench/           引擎源码与构建产物（src/ -> scripts/）+ 纯文档 Skill（SKILL.md、references/、agents/）
tests/                            编译、验证、工作台、AGY ACP 与渲染集成测试
tooling/                          测试运行器、Skill 安装脚本、构建辅助与 Shadow 审查工具
docs/designs/                     维护者架构与设计文档
docs/releases/                    版本发布说明（如 v0.3.0.md）
examples/                         完整示例项目（godel-completeness）
```

---

## 开发与测试

```bash
npm install
npm run typecheck
npm test        # 使用生成 AST 的 Pandoc 测试适配器与 mock 审查器；无需真实 Pandoc 或外部账号凭证
```

- 在 Windows 下，`npm run build` 会将 `skills/proof-workbench/src/core/infrastructure/windows-job.cs` 复制到 `scripts/`（由主引擎按需编译至 `%LOCALAPPDATA%/qmd-prover/formal-runtime/<source-sha256>/windows-job.exe`），同时调用系统 `.NET Framework 4.x` C# 编译器为仅源码检出可用的 Shadow Review 预编译 `%LOCALAPPDATA%/qmd-prover/shadow-runtime/<source-sha256>/windows-job.exe`，用于原生 argv 启动与随父关闭的 Job Object 进程树清理；Linux 构建无需这些 Windows 组件与 C# 编译器。
- 在不全局安装引擎时，可直接在仓库根目录执行 `node --import tsx tooling/install-skill.ts [--local|--global] [--codex|--claude] [--dir <project>]` 完成纯文档 Skill 复制。
- `npm install -g .` 与 `npm link` 会直接符号链接源码工作区（因此编辑 `src/` 后需重跑 `npm run build`）；使用 [v0.3.0 Release 压缩包](https://github.com/912925635/proof-workbench/releases/tag/v0.3.0) 或 `npm install -g "$(npm pack)"` 安装则会生成仅含运行产物的精简发布副本（由 `package.json` 的 `files` 字段限定）。

---

## 许可协议

MIT — 详见 [LICENSE](LICENSE)。
