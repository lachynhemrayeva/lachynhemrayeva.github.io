# Does dosing rhythm change antibiotic-resistance outcomes under equal total dose?

**Antibiotic-resistance enrichment sandbox** — a browser-based computational-simulation project for the
*Introduction to Modern Biology* final project (Topic 5: biological computational simulation).

Live demo: https://4mv1et27cmcta.doubao.link/app/app_17n0ghjqp4s

## The biological question

Antibiotic treatment is usually judged by how much the total bacterial load falls. But the *composition*
of the surviving population matters just as much: two schedules that deliver the same cumulative dose can
produce very different peak/trough drug-exposure profiles, and therefore select for different amounts of
resistant bacteria.

The sandbox asks three questions:

1. With equal cumulative dose, does once-daily vs. twice-daily dosing change the final bacterial load and the

resistant fraction, starting from a small pre-existing resistant sub-population?

2. How do resistance fitness cost, drug half-life and non-adherence (missed dose) move the endpoints?
3. What do mutation, horizontal gene transfer, immune clearance and two-drug combination add to the total

load and to the genotype composition?

## What it does

- **Four genotypes**: susceptible `S`, single-resistant `R1` (drug A), single-resistant `R2` (drug B),

double-resistant `R12`.

- **Four dosing scenarios**: once daily, twice daily (equal total dose), day-3 missed dose, no-drug control.
- **Toggleable mechanisms**: two-drug combination, de-novo mutation, horizontal gene transfer, immune clearance.
- **Two compute modes**: deterministic mean-field ODE model, and finite-population stochastic tau-leaping.
- **Endpoints**: final relative load, log10 reduction, final resistant fraction, peak resistant fraction,

1-log reduction threshold.

- **Robustness tools**: one-at-a-time parameter sweep, 9x9 two-parameter direction map, Latin-hypercube

parameter-uncertainty analysis.

- **Export**: per-timepoint CSV, endpoint summary CSV, parameter configuration JSON.

## Files

| File | Role |
| --- | --- |
| `index.html` | page entry, layout and navigation |
| `styles.css` | all styling |
| `model.js` | core simulation: ODE model, stochastic tau-leaping, dosing schedules, genotype logic |
| `analysis.js` | parameter sweeps, two-parameter grid, uncertainty sampling |
| `charts.js` | dependency-free SVG chart and heatmap rendering |
| `app.js` | UI binding, interaction, result rendering, CSV/JSON export |

No build step, no external CDN, no dependencies — open `index.html` directly, or serve the folder with any
static host.

## Reproducing the default results

1. Open the page (or the live link above).
2. Leave the parameters at their defaults and click through the four dosing scenarios to read the comparison table.
3. Turn on all four mechanisms, then switch on *finite-population stochastic simulation* and re-run to get the

probability strip and confidence intervals.

4. Use *sensitivity analysis* to test whether the sign of the once-daily vs. twice-daily difference is stable.

## Team and division of labour

| Member | Contribution |
| --- | --- |
| Liang Wentao | model construction and web implementation |
| Han Yilian | GitHub website deployment and publishing, README writing, error correction |
| Liang Ke | project write‑up, revision feedback, project assistance |

<!--editor-kit-table-meta=%7B%22version%22%3A1%2C%22cells%22%3A%5B%7B%22row%22%3A3%2C%22col%22%3A1%2C%22ops%22%3A%5B%7B%22insert%22%3A%22*%22%2C%22attributes%22%3A%7B%22lmkr%22%3A%221%22%2C%22list%22%3A%22bullet1%22%2C%22start%22%3A%221%22%2C%22origin-start%22%3A%221%22%7D%7D%2C%7B%22insert%22%3A%22project%20write%E2%80%91up%2C%20revision%20feedback%2C%20project%20assistance%5Cn%22%7D%5D%7D%5D%7D-->

## Limitations

Parameters are illustrative teaching values, **not calibrated against clinical or experimental data** — this
is not a clinical prediction tool and must not be used to guide real dosing.

The model also assumes: a single homogeneous compartment (no spatial or tissue structure); synchronized dosing
of both drugs (independent schedules are not implemented); independent resistance with no back-mutation;
a simplified horizontal-transfer term without free plasmids or plasmid loss; uniform immune killing with no
immune memory; one-compartment pharmacokinetics with no absorption or tissue distribution; no persister cells
and no MIC saturation. It simulates a fixed 6-day course and does not model post-treatment relapse.

## References

1. Andersson, D. I., & Hughes, D. (2010). Antibiotic resistance and its cost: is it possible to reverse

resistance? *Nature Reviews Microbiology*, 8(4), 260-271.

2. Davies, J., & Davies, D. (2010). Origins and evolution of antibiotic resistance. *Microbiology and*

*Molecular Biology Reviews*, 74(3), 417-433.

3. Drusano, G. L. (2004). Antimicrobial pharmacodynamics: critical interactions of "bug and drug".

*Nature Reviews Microbiology*, 2(4), 289-300.

> （注：部分内容由豆包 AI 生成）