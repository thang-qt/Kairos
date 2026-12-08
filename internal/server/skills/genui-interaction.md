# GenUI interaction

Identify inputs, outputs, rule, and units before emitting UI. Seed every bound input, let controls change the input state, and derive all dependent values directly from it. Verify the default and a second setting by independent arithmetic. Keep all effects local except optional actions clearly labeled for the reader.

- Declare named State values before the controls that bind them. Use bind on controls, never a read-only value reference for an editable input.
- Make the output or chart data depend directly on that state through Derived or a property expression. Test a second input with independent arithmetic; changing a label alone is not interaction.
- For a selector, use named state and a when condition. For repeated content, use Each with short lists and stable item keys. Prefer direct derived values to state synchronization.
- For an explicit reset or local change, use a clearly labeled button with set and to rather than an automatic side effect.
