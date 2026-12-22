import { Container, SelectList, Text, decodePrintableKey, matchesKey, type SelectItem } from '@earendil-works/pi-tui'
import { bold, dim, listTheme, safe } from './theme.ts'

export type Choice = SelectItem & { run: () => unknown }

export class Picker extends Container {
  private readonly search = new Text('', 1, 0)
  private readonly slot = new Container()
  private list!: SelectList
  private query = ''
  private readonly choices: Choice[]
  private readonly done: (choice?: Choice) => void

  constructor(title: string, detail: string, choices: Choice[], done: (choice?: Choice) => void) {
    super()
    this.choices = choices.map((choice) => ({
      ...choice,
      label: safe(choice.label),
      description: choice.description && safe(choice.description),
    }))
    this.done = done
    this.addChild(new Text(bold(safe(title)), 1, 0))
    if (detail) this.addChild(new Text(safe(detail), 1, 0))
    this.addChild(this.search)
    this.addChild(this.slot)
    this.addChild(new Text(dim(`enter to choose · esc to close${choices.length > 6 ? ' · type to filter' : ''}`), 1, 0))
    this.filter('')
  }

  private filter(query: string) {
    this.query = query
    this.search.setText(query ? `› ${query}` : '')
    const wanted = query.toLowerCase()
    const matches = this.choices.filter((choice) =>
      `${choice.label} ${choice.description ?? ''}`.toLowerCase().includes(wanted),
    )
    this.list = new SelectList(matches, 10, listTheme, { minPrimaryColumnWidth: 16, maxPrimaryColumnWidth: 44 })
    this.list.onSelect = (item) => this.done(item as Choice)
    this.list.onCancel = () => this.done()
    this.slot.clear()
    this.slot.addChild(this.list)
  }

  handleInput(data: string) {
    if (matchesKey(data, 'backspace')) return this.filter(this.query.slice(0, -1))
    const key = decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f]+$/.test(data) ? data : undefined)
    if (key !== undefined) return this.filter(this.query + key)
    this.list.handleInput(data)
  }
}
