# Mermaid diagrams in chat

Kairos draws completed `mermaid` code fences with [Pele](https://pele.run/).
Streaming, invalid, unsupported, or over-limit diagrams stay as copyable code.
To inspect or copy a rendered diagram's code, expand **Mermaid source**.

Pele runs in a bounded worker, not in the main chat thread. Kairos disables
diagram links and external images, and loads the result as an SVG image rather
than inserting generated markup into the document. Mermaid is independent
of interactive responses and can also render in the Android transcript.
