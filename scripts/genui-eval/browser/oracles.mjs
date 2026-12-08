// The expected calculations deliberately do not use the GenUI expression
// interpreter, recorded model values, or the fixture scorer.
const checksById = {
  'calc-mortgage-payment': mortgage,
  'calc-savings-goal': savings,
  'conv-data-sizes': storage,
  'dash-revenue-region': revenue,
}

function parseDisplay(text) {
  const match = text?.replaceAll(',', '').match(/[-−]?\d+(?:\.\d+)?/)
  return match ? Number(match[0].replace('−', '-')) : null
}

async function firstVisible(locator) {
  const found = await locator.all()
  for (const candidate of found) {
    if (await candidate.isVisible()) return candidate
  }
  return null
}

async function settle(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
}

async function metric(widget, label) {
  // Prefer rendered metric labels, not matching prose, footnotes or layout
  // containers. The browser must read the visible value, never the raw spec.
  const pattern =
    label instanceof RegExp
      ? { source: label.source, flags: label.flags }
      : { exact: label }
  const rendered = await widget
    .locator('[data-genui-metric]')
    .evaluateAll((elements, pattern) => {
      const matcher =
        'source' in pattern ? new RegExp(pattern.source, pattern.flags) : null
      for (const element of elements) {
        const label = element.getAttribute('data-genui-metric') ?? ''
        if (!(matcher ? matcher.test(label) : label === pattern.exact)) continue
        const value = element.querySelector('[data-genui-metric-value]')
        if (
          value instanceof HTMLElement &&
          value.getClientRects().length &&
          getComputedStyle(value).visibility === 'visible'
        )
          return value.innerText
      }
      return null
    }, pattern)
  if (rendered !== null) return rendered
  const found = await firstVisible(widget.getByText(label))
  if (!found) return null
  return found.evaluate((element) => {
    const next = element.nextElementSibling
    return next instanceof HTMLElement && next.getClientRects().length
      ? next.innerText
      : null
  })
}

async function slider(widget, label) {
  return firstVisible(widget.getByRole('slider', { name: label }))
}

async function sliderValue(control) {
  if (!control) return null
  const value = await control.evaluate((element) =>
    element instanceof HTMLInputElement
      ? element.value
      : element.getAttribute('aria-valuenow'),
  )
  return parseDisplay(value)
}

function numeric(checks, name, expected, actual, tolerance = 0) {
  checks.push({
    name,
    expected,
    actual,
    tolerance,
    pass:
      Number.isFinite(expected) &&
      Number.isFinite(actual) &&
      Math.abs(expected - actual) <= tolerance + 1e-9,
  })
}

function criterion(checks, name, pass, details) {
  checks.push({ name, pass: Boolean(pass), details })
}

async function mortgage({ page, widget, checks }) {
  const rate = await slider(widget, /\b(rate|apr)\b/i)
  const term = await slider(widget, /\b(term|years|duration)\b/i)
  const totalInterestLabel =
    /^(?=.*\binterest\b)(?=.*\b(total|paid|lifetime)\b).+$/i
  const monthlyLabel =
    /^(?:(?:(?:estimated|initial|loan|mortgage) )?monthly (?:(?:mortgage|loan|principal and interest|p&i) )?(?:payment|cost)|payment per month|principal and interest)$/i
  async function sample(stage) {
    const apr = await sliderValue(rate)
    const years = await sliderValue(term)
    const r = apr / 1200
    const months = years * 12
    const expected =
      r > 0 ? (420000 * r) / (1 - (1 + r) ** -months) : 420000 / months
    numeric(
      checks,
      `${stage}: monthly principal and interest`,
      expected,
      parseDisplay(await metric(widget, monthlyLabel)),
      1,
    )
    numeric(
      checks,
      `${stage}: lifetime interest`,
      expected * months - 420000,
      parseDisplay(await metric(widget, totalInterestLabel)),
      1,
    )
  }
  const initialRate = await sliderValue(rate)
  const initialTerm = await sliderValue(term)
  numeric(checks, 'prompt APR', 6.2, initialRate, 0.001)
  numeric(checks, 'prompt term in years', 30, initialTerm)
  await sample('initial')
  if (rate) await rate.press('ArrowRight', { timeout: 2000 })
  await settle(page)
  const changedRate = await sliderValue(rate)
  criterion(
    checks,
    'keyboard edit changed the APR',
    changedRate !== null && changedRate > initialRate,
    { before: initialRate, after: changedRate },
  )
  await sample('after rate edit')
  if (term) await term.press('ArrowLeft', { timeout: 2000 })
  await settle(page)
  const changedTerm = await sliderValue(term)
  criterion(
    checks,
    'keyboard edit changed the term',
    changedTerm !== null && changedTerm < initialTerm,
    { before: initialTerm, after: changedTerm },
  )
  await sample('after term edit')
}

async function savings({ page, widget, checks }) {
  const target = await slider(widget, /\b(target|goal)\b/i)
  const term = await slider(widget, /\b(years|deadline|time|term)\b/i)
  const rate = await slider(widget, /\b(rate|apy|apr)\b/i)
  const amountLabel =
    /^(?:(?:(?:required|recommended|estimated) )?monthly (?:deposit|contribution|savings|amount|payment)|(?:save|deposit|contribute|required) per month)$/i
  async function sample(stage) {
    const endAmount = await sliderValue(target)
    const months = (await sliderValue(term)) * 12
    const apr = (await sliderValue(rate)) ?? 3.5
    const r = apr / 1200
    const expected =
      r === 0 ? endAmount / months : (endAmount * r) / ((1 + r) ** months - 1)
    numeric(
      checks,
      `${stage}: required end-of-month deposit`,
      expected,
      parseDisplay(await metric(widget, amountLabel)),
      1,
    )
  }
  const initialTarget = await sliderValue(target)
  const initialTerm = await sliderValue(term)
  numeric(checks, 'prompt target dollars', 30000, initialTarget)
  numeric(checks, 'prompt deadline in years', 4, initialTerm)
  if (rate)
    numeric(
      checks,
      'prompt annual interest',
      3.5,
      await sliderValue(rate),
      0.001,
    )
  await sample('initial')
  if (target) await target.press('ArrowRight', { timeout: 2000 })
  await settle(page)
  const changedTarget = await sliderValue(target)
  criterion(
    checks,
    'keyboard edit changed the target',
    changedTarget !== null && changedTarget > initialTarget,
    { before: initialTarget, after: changedTarget },
  )
  await sample('after target edit')
  if (term) await term.press('ArrowRight', { timeout: 2000 })
  await settle(page)
  const changedTerm = await sliderValue(term)
  criterion(
    checks,
    'keyboard edit changed the deadline',
    changedTerm !== null && changedTerm > initialTerm,
    { before: initialTerm, after: changedTerm },
  )
  await sample('after deadline edit')
}

async function storage({ page, widget, checks }) {
  const amount =
    (await firstVisible(
      widget.getByRole('spinbutton', { name: /amount|value|size/i }),
    )) ??
    (await firstVisible(
      widget.getByRole('textbox', { name: /amount|value|size/i }),
    ))
  const unit = await firstVisible(
    widget.getByRole('combobox', { name: /unit|convert from/i }),
  )
  criterion(checks, 'amount and unit controls present', amount && unit)
  if (!amount || !unit) return
  const giBLabel =
    /^(?:(?:result|amount|output) in )?(?:GiB|gibibytes?(?:\s*\(GiB\))?)$/i
  const gbLabel =
    /^(?:(?:result|amount|output) in )?(?:GB|gigabytes?(?:\s*\(GB\))?)$/i
  async function selectUnit(prefix) {
    if (
      await unit.evaluate((element) => element instanceof HTMLSelectElement)
    ) {
      await unit.selectOption(prefix, { timeout: 2000 })
    } else {
      await unit.click({ timeout: 2000 })
      const option = page
        .getByRole('option', { name: new RegExp('^' + prefix + '\\b', 'i') })
        .first()
      await option.click({ timeout: 2000 })
    }
    await settle(page)
  }
  await amount.fill('256', { timeout: 2000 })
  await selectUnit('GB')
  numeric(
    checks,
    '256 GB → GiB',
    (256 * 10 ** 9) / 2 ** 30,
    parseDisplay(await metric(widget, giBLabel)),
    0.01,
  )
  await amount.fill('512', { timeout: 2000 })
  await settle(page)
  numeric(
    checks,
    'changing amount to 512 GB updates GiB',
    (512 * 10 ** 9) / 2 ** 30,
    parseDisplay(await metric(widget, giBLabel)),
    0.01,
  )
  await selectUnit('GiB')
  numeric(
    checks,
    'switching the unit to 512 GiB updates GB',
    (512 * 2 ** 30) / 10 ** 9,
    parseDisplay(await metric(widget, gbLabel)),
    0.01,
  )
}

async function revenue({ widget, checks }) {
  const expected = { UK: 2.05, DACH: 1.42, France: 1.17, Nordics: 0.86 }
  const metricValue = await metric(
    widget,
    /^(?:Q3 total(?: revenue)?|total Q3 revenue|total revenue|quarter(?:ly)? revenue|Q3 revenue total)$/i,
  )
  const total = parseDisplay(metricValue)
  numeric(
    checks,
    'total revenue in millions of euros',
    Object.values(expected).reduce((a, b) => a + b, 0),
    total !== null && total >= 10000 ? total / 1e6 : total,
    0.01,
  )
  const observations = await widget
    .locator('.recharts-wrapper')
    .evaluateAll((charts) =>
      charts.map((chart) => {
        const ticks = [
          ...chart.querySelectorAll('.recharts-cartesian-axis-tick-value'),
        ]
        const boxes = [
          ...chart.querySelectorAll('.recharts-bar-rectangle path'),
        ].flatMap(function measure(node) {
          if (!(node instanceof SVGGraphicsElement)) return []
          const b = node.getBBox()
          return [{ x: b.x, y: b.y, width: b.width, height: b.height }]
        })
        return {
          tickPositions: ticks.map((node) => ({
            label: node.textContent?.trim(),
            x: Number(node.getAttribute('x')),
            y: Number(node.getAttribute('y')),
          })),
          boxes,
        }
      }),
    )
  const chart = observations.find(
    (entry) =>
      entry.boxes.length === 4 &&
      Object.keys(expected).every((name) =>
        entry.tickPositions.some((tick) => tick.label === name),
      ),
  )
  criterion(checks, 'four plotted regions, each with an axis label', chart, {
    found: observations,
  })
  if (!chart) return
  const horizontal = new Set(chart.boxes.map((box) => box.x)).size === 1
  const data = {}
  const axis = horizontal ? 'x' : 'y'
  const ticks = chart.tickPositions
    .filter((tick) => /^[-−]?(?:\d+[,.]?)+$/.test(tick.label ?? ''))
    .map((tick) => ({ position: tick[axis], value: parseDisplay(tick.label) }))
    .toSorted((a, b) => a.position - b.position)
  const low = ticks[0]
  const high = ticks.at(-1)
  const unitPerPixel =
    low && high && low.position !== high.position
      ? Math.abs((high.value - low.value) / (high.position - low.position))
      : null
  const inMillions =
    Math.max(Math.abs(low?.value ?? 0), Math.abs(high?.value ?? 0)) >= 10000
      ? 1e6
      : 1
  criterion(
    checks,
    'numeric revenue axis calibrates bar geometry',
    unitPerPixel > 0,
    { ticks },
  )

  for (const name of Object.keys(expected)) {
    const tick = chart.tickPositions.find((t) => t.label === name)
    const coordinate = horizontal ? 'y' : 'x'
    const dimension = horizontal ? 'height' : 'width'
    const length = horizontal ? 'width' : 'height'
    const distance = (box) =>
      Math.abs(box[coordinate] + box[dimension] / 2 - tick[coordinate])
    const nearest = chart.boxes.toSorted(
      (left, right) => distance(left) - distance(right),
    )[0]
    data[name] =
      unitPerPixel > 0 ? (nearest[length] * unitPerPixel) / inMillions : null
  }
  for (const [name, value] of Object.entries(expected))
    numeric(
      checks,
      `${name} plotted revenue in millions of euros`,
      value,
      data[name],
      0.04,
    )
}

export async function assessBehavior(page, candidate) {
  const oracle = checksById[candidate.id]
  if (!oracle || !Object.hasOwn(checksById, candidate.id)) return null
  const checks = []
  try {
    await oracle({ page, widget: page.locator('[data-genui-root]'), checks })
  } catch (error) {
    criterion(
      checks,
      'browser oracle completed',
      false,
      (error?.message ?? String(error)).split('\n')[0],
    )
  }
  return {
    pass: checks.length > 0 && checks.every((check) => check.pass),
    checks,
  }
}
