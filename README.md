# transit-headway-and-phase-optimization

从一条线 A 出发，研究何时发车、怎样接上换乘，以及调整时刻表后乘客会怎样择路。每道题给出可修改的合成数据、简单基线、可求最优的范围和结果解释，适合 MCM/ICM 式建模练习，也可以用来比较小规模调度方案。

下载或在本地浏览器打开 `docs/interactive.html`，即可切换方案、按步骤查看事件，或从拓扑图定位到车站。图下有完整的站序和事件表，可直接阅读。[离线交互页](docs/interactive.html) · [无障碍使用说明](docs/accessibility.md)

## 四个问题

| 问题 | 在什么范围内做决定 | 示例结果 |
| --- | --- | --- |
| A 的分时发车 | 一个 60 分钟窗口，给定到站需求和最小、最大发车间隔，安排 A 的发车时刻 | 同开 6 班，平均候车从 4.84 降至 3.96 分钟 |
| S1 的有限等候接续 | 一股 A+ → B+ 客流，选 B 的发车相位和最多等来客多久 | 平均站台等待从 4.38 降至 1.75 分钟，B 平均实际晚发 0.25 分钟 |
| A 沿线多站接续 | 三个换乘站，选 A 和 B、C、D 的间隔及相位，逐方向计班次 | 在每 60 分钟至多 50 名义班次下，最少等待方案的 A 间隔为 12 分钟。为 S2 的一股客流设最长等待后，改为 8 分钟 |
| 同一起讫点的两条路径 | A 时刻给定，安排 B 的发车。乘客在 S1 比较留在 A 与换 B 到 S2 | B 同开 3 班，到 S2 的平均剩余时间从 7.47 降至 6.67 分钟，换乘比例从 4/9 变为 7/9 |

线路用 `A`、`B` 等字母，站点用 `S0`、`S1` 等编号。`A+` 是图中箭头指定的站序，`A−` 是同一顺序的反向，JSON 中写 `"+"` 或 `"-"`。相位是发车序列相对参考时钟的偏移。站点编号用于识别，运行方向由站序定义。[题目、拓扑与推导](docs/problems.md)

**评价口径。** 乘客等待或旅程时间以时间单位报告，开行侧报告指定时段的班次数。有限时窗按实际列出的发车计数，周期方案按时长乘发车频率计算名义班次数。两类指标分别报告，可通过班次限额或最长等待约束比较方案。示例均视可上车的乘客为能乘上班车，运行和步行时间由输入给定，延误只在单站题中按情景分析。

## 运行和修改

求解和生成离线交互页仅需 Python 3.8 或更新版本。在项目目录运行以下命令。

```powershell
python -m transfer_phase dispatch examples/dispatch.json
python -m transfer_phase connection examples/connection.json
python -m transfer_phase network examples/corridor.json
python -m transfer_phase choice examples/choice.json
python -m transfer_phase viewer docs/interactive.html
```

复制一个示例 JSON 后修改参数。时间既可写整数或小数，也可写为 `"13/2"` 这样的精确分数。四个求解命令都支持 `--json` 和 `--help`。JSON 结果里的时间和比例以精确分数字符串输出。下面的命令给走廊的第 3 股客流 `S2 的 B− → A−` 临时设置 3 分钟最长等待。

```powershell
python -m transfer_phase network examples/corridor.json --max-wait 3 3
```

Matplotlib 可生成走廊的间隔、班次与等待对照图，以及附例换乘链的旅程条形图。使用已安装 Matplotlib 的 Python 环境，或先运行 `python -m pip install matplotlib`。图表按输出后缀保存成 PNG、SVG 或 PDF。交互页中的表格提供对应的读数与时序。[走廊静态图](docs/figures/corridor.png) · [换乘链静态图](docs/figures/chain.png)

```powershell
python -m transfer_phase network examples/corridor.json --plot corridor.png --flow 3
python -m transfer_phase plot examples/four_lines.json chain.png --trips 4
```

## 附例与检验

原来的固定顺序换乘链仍可运行。它的四线示例把平均总等待从 14.73 降至 13.69 分钟。逐班换乘明细可输出为 CSV，`trace` 默认读取基线，使用 `--optimized` 跟踪求得的方案。[换乘链公式与精确求解](docs/model.md) · [原文件归档](LEGACY/)

```powershell
python -m transfer_phase demo
python -m transfer_phase trace examples/four_lines.json --optimized --limit 4
python -m unittest discover -s tests -v
```

测试将求解结果与独立的逐班模拟或小规模穷举对照，覆盖分数时刻、恰好赶上、最长等待约束和班次限额。Python API 可从 `transfer_phase` 导入模型与求解函数，用各模型的 `from_dict` 读取与 JSON 相同的结构。
