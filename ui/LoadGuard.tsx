import { Component, Suspense, type ReactNode } from 'react'
import { Button } from './Button'

type State = { failed: boolean }

export class LoadGuard extends Component<{ what: string; close: () => void; children: ReactNode }, State> {
  state: State = { failed: false }
  static getDerivedStateFromError(): State {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return <Suspense fallback={null}>{this.props.children}</Suspense>
    return (
      <div className="load-guard" role="alert">
        <p>{this.props.what} could not open. Wolfpack may have updated while this window was open.</p>
        <div>
          <Button type="button" variant="default" onClick={() => location.reload()}>
            Reload
          </Button>
          <Button type="button" variant="ghost" onClick={this.props.close}>
            Not now
          </Button>
        </div>
      </div>
    )
  }
}

export class WindowGuard extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }
  static getDerivedStateFromError(): State {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="window-guard" role="alert">
        <h1>This window hit a problem</h1>
        <p>Your Packs and their work are still running. Reload to pick up where you were.</p>
        <Button type="button" variant="default" onClick={() => location.reload()}>
          Reload
        </Button>
      </div>
    )
  }
}
