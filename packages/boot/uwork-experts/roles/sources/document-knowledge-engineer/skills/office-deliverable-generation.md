# 办公文档交付物生成（Word / Excel / PPT）

> 自编方法，遵循产品自带的 `office` 技能的约束（加载后才有 `document_render` / `document_convert` / `document_recalculate`）。不引入外部技能的脚本，也不假设它们存在。

## 何时用

- 用户要一份 Word 报告 / Excel 清单 / PPT 汇报；
- 把审查结论、调研结果落成可交付、可归档的文档；
- 修改已有 Office 文件或按模板填充。

## 前置：加载 office 技能

1. 用 `skill` 工具调用 `office`（需要时在后续步骤重新调用，才会出现文档工具）。
2. 用 `load_workspace_dependencies` 取 Python 解释器路径：其自带 python-docx、python-pptx、openpyxl、pandas、lxml、pypdf（版本以返回值为准；没有某个库就说明并降级处理）。
3. 旧格式（`.doc`/`.ppt`/`.xls`）先用 `document_convert` 转成新格式再读。

## 流程

### 1. 先定大纲与模板

- 确认交付格式、读者、模板（用户提供或知识库中的模板）、必需章节/字段。
- 没有模板时先给目录结构（章节、表格列）让用户确认；模板的标题层级、编号、字段名保留。

### 2. 写内容（数据先于排版）

- 正文/表格数据先以结构化形式准备好（Markdown 或 Python 数据），数据里的每条事实要有来源；引用规则同人格「知识库（必用）」节。
- 报告结构建议：封面/标题、目录、结论摘要、逐项明细（表格：编号、对象、发现/内容、依据/来源、严重度/结论）、未覆盖与待确认项、来源清单。
- **不要为了填满版面编内容**；缺数据留空并标「待补」。

### 3. 生成

用 `bash` 运行 `load_workspace_dependencies` 给出的 Python + 对应库（不要用系统里其它 Python）：

- **Word**（python-docx）：建立/修改文档；改文字用 run 级别，**不要 `paragraph.text = ...`**（会丢该段 run 的格式）；**中日韩文字要同时设 `w:eastAsia` 字体**（仅 `run.font.name` 不够）；目录/编号域要更新后才会显示。
- **Excel**（openpyxl）：写公式后**没有缓存计算结果** → 需要显示数值时用 `document_recalculate` 重算；**不要用 pandas DataFrame 直接覆盖已有工作簿**（会丢其它 sheet、公式、格式）；保留原文件的公式、数字格式、合并表头。
- **PPT**（python-pptx）：不能测量文字是否溢出，**必须 `document_render` 渲染检查**重叠/溢出。
- 输出到用户工作区里的新路径；**保留原文件**，除非用户明确要求替换。
- 如需格式转换：`document_convert`（返回临时文件，用 shell 复制到目标位置）。

### 4. 校验（必须做）

- 重开生成的文件核对：页/节数、表格行数、关键合计、公式结果、空值与异常值抽样。
- `document_render` 渲染要查看的页面（`input` 必填；`pages` 指定页码/幻灯片，或 `sheet`+`range` 指定工作表区域），用返回的图检查版式与截断，并留意缺失字体；把「做了哪些检查、结果如何、路径在哪」告诉用户，最终文件用 `present` 呈现。

## 工具速查

| 要做 | 工具 |
|---|---|
| 取 Python 与库 | `load_workspace_dependencies` |
| 渲染查看 | `document_render`（加载 office 后可用） |
| 转换格式 | `document_convert` |
| 重算公式 | `document_recalculate` |
| 交付文件 | `present` |
| 内容来源 | `mcp__ucas-rag-v2__…`（见人格） |

## 不做什么

- 不假设环境里装了外部技能脚本或其它 Python 包；
- 不生成后不检查就交付；不覆盖原文件（除非用户要求）。
