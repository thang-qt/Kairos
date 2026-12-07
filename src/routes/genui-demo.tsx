import { createFileRoute } from '@tanstack/react-router'
import { GenUIRenderer } from '@/features/genui/genui-renderer'
import { demoSpec } from '@/features/genui/demo-spec'

// Dev/preview aid: renders every GenUI primitive in one scrollable page so the
// aesthetic can be reviewed without a provider. /genui-demo
export const Route = createFileRoute('/genui-demo')({
  component: function GenUIDemo() {
    return (
      <div className="min-h-full overflow-y-auto bg-surface">
        <div className="mx-auto flex w-full max-w-[900px] flex-col gap-3 px-6 py-8">
          <h1 className="text-xl font-medium tracking-tight text-balance text-primary-900">
            GenUI primitives
          </h1>
          <p className="text-pretty text-sm text-primary-600">
            Every component in the catalog, rendered with Kairos's design
            tokens. The calculator above is fully interactive — sliders update
            metrics, chart and progress locally via $computed.
          </p>
          <GenUIRenderer spec={demoSpec} />
        </div>
      </div>
    )
  },
})
