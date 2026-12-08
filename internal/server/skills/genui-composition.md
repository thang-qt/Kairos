# GenUI composition

Pick one visual job: compare, show a trend, or explain structure. Give the strongest answer the first row and reserve lower sections for evidence. Use a flush Stack or Grid rather than cards inside cards. On narrow screens, put the primary result before secondary labels and don't rely on a wide row to explain the result.

- Comparison: align options in a Grid or Table and preserve the same unit and order per option. Lead with what tipped the comparison, not a second copy of the table. Pair a small label or badge with a metric only if it carries information.
- Dashboard: organize one dominant chart with explicit axes and units, a concise headline metric, and a subdued footnote with scope or data provenance. A second chart needs a genuinely different question. Use restrained semantic tones and distinguish categories by labels, not color alone.
- Diagram: use an Svg viewBox with generous margins, align nodes to an intentional grid, and label meaningful transitions. Keep legends and caveats in text outside the drawing so they stay readable at mobile widths. All shapes use declarative tag/attrs/text; no raw SVG markup.

Walk the tree before closing the fence. Every child ID must exist. Keep prose and the chart's job distinct.
