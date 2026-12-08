# Mermaid diagrams in chat

Kairos draws completed `mermaid` code fences with [Pele](https://pele.run/).
A diagram renders as soon as its closing fence arrives, even while the reply continues streaming. Incomplete, invalid, unsupported, or over-limit diagrams stay as copyable code.
Use the floating controls at the top right to copy the Mermaid source or switch between the diagram and code. The chat system prompt tells the model to use Mermaid when a static diagram helps.

Pele runs in a bounded worker, not in the main chat thread. Kairos disables
diagram links and external images, and loads the result as an SVG image rather
than inserting generated markup into the document. Mermaid is independent
of interactive responses and can also render in the Android transcript.
