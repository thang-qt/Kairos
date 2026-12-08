# GenUI interaction

Identify inputs, outputs, rule, and units before emitting UI. Seed every bound input, let controls change the input state, and derive all dependent values directly from it. Verify the default and a second setting by independent arithmetic. Keep all effects local except optional actions clearly labeled for the reader.

- For a slider-driven chart, ensure the data series or a selected-value marker actually reads the slider state via a $computed argument. Changing the label alone is not interaction. For a numerical result, make rounding a display step and keep the controlling inputs within meaningful ranges.
- For a comparison selector, keep the selected mode in a scalar pointer and use element-level visible with a state condition. Do not use a watcher to duplicate a computed value into state.
- For state-backed lists, put repeat at element level, use a short array with stable item IDs, and bind fields within the repeat with $bindItem as applicable. For nested items use relative repeat statePath {"$item":"children"} inside the parent repeat; limit both dimensions.
- If a genuine reset requires watch, it may only setState to a static target pointer which does not overlap any watched pointer (including parents or descendants). Example: watching /input/mode can reset /input/selection; do not watch /input or /input/selection as well. Prefer derived output, explicit user actions, or conditionally visible controls to watchers.
