function invalidCron(error: SyntaxError | RangeError) {
  return Object.assign(error, {
    code: "CRON_INVALID_EXPRESSION",
    why: error.message,
    fix: "Use five space-separated fields, such as 0 9 * * 1-5. Use complete numbers, ascending ranges and positive steps.",
  })
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

function field(min: number, max: number, names?: string[]) {
  const offset = names === months ? 1 : 0
  const all = Array.from({ length: names === weekdays ? 7 : max - min + 1 }, (_, index) => min + index - offset)

  function value(token: string): number {
    if (/^\d+$/.test(token)) {
      const number = Number(token)
      if (number >= min && number <= max) return number
      throw invalidCron(new RangeError(`Failed to parse ${token}: ${token} is outside of constraint range of ${min} - ${max}.`))
    }
    const index = names?.indexOf(token.toLowerCase()) ?? -1
    if (index >= 0) return index + 1
    throw invalidCron(new SyntaxError(`Failed to parse ${token}: ${token} is NaN.`))
  }

  function normalize(number: number): number {
    return names === weekdays && number === 7 ? 0 : number - offset
  }

  return (input: string): number[] => {
    if (input === "*") return all.slice()
    if (!/[,*\-/]/.test(input)) return [normalize(value(input))]
    const selected = new Set<number>()
    for (const part of input.split(",")) {
      const range = /^(?:\*|(\w+)-(\w+))(?:\/(\d+))?$/.exec(part)
      if (!range) {
        selected.add(normalize(value(part)))
        continue
      }
      let start = range[1] ? value(range[1]) : min
      const end = range[2] ? value(range[2]) : max
      if (names === weekdays && start === 7 && end !== 7) start = 0
      const step = range[3] ? Number(range[3]) : 1
      if (start > end || !Number.isSafeInteger(step) || step < 1) throw invalidCron(new RangeError(`Invalid cron range: ${part}`))
      for (let n = start; n <= end; n += step) selected.add(normalize(n))
    }
    return [...selected].sort((a, b) => a - b)
  }
}

const parseMinutes = field(0, 59)
const parseHours = field(0, 23)
const parseDays = field(1, 31)
const parseMonths = field(1, 12, months)
const parseWeekdays = field(0, 7, weekdays)

export function parseCronExpression(expression: string) {
  const fields = expression.split(/ +/)
  if (fields.length !== 5) throw invalidCron(new SyntaxError("Expected five cron fields."))
  return {
    minutes: parseMinutes(fields[0]!),
    hours: parseHours(fields[1]!),
    days: parseDays(fields[2]!),
    months: parseMonths(fields[3]!),
    weekdays: parseWeekdays(fields[4]!),
  }
}
