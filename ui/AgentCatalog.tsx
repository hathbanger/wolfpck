import { type CSSProperties, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  LockKeyhole,
  Minus,
  PackageOpen,
  Plus,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { coatColor, Dialog, Face } from './Chrome'
import { wolfColors } from './wolf-shape'
import { Button } from './Button'
import { toolIcons, toolLabels } from './tool-presentation'
import type { Row } from './cards'
import './agent-catalog.css'

export type CatalogTool = {
  id: string
  category: string
  provider: string
  permission: string
  state: string
  description: string
  enabled: boolean
}
export type CatalogTab = 'tools' | 'profiles'

function ToolMark({ category }: { category: string }) {
  const Icon = toolIcons[category] ?? PackageOpen
  return (
    <span className="tool-mark" data-category={category} aria-hidden="true">
      <Icon size={17} />
    </span>
  )
}

export function KitShelf({
  tools,
  excluded,
  open,
  loading,
  error,
}: {
  tools: CatalogTool[]
  excluded: string[]
  open: () => void
  loading: boolean
  error?: boolean
}) {
  const selected = tools.filter((t) => t.enabled && !excluded.includes(t.id))
  const groups = [...new Set(selected.map((t) => t.category))]
  return (
    <button
      className="kit-shelf"
      type="button"
      onClick={open}
      aria-label="Customize tools"
    >
      <span className="kit-bag">
        <ShoppingBag size={20} />
      </span>
      <span className="kit-shelf-title">
        <strong>Agent toolkit</strong>
        <small>
          {error
            ? 'View tool availability'
            : loading
              ? 'Loading tools…'
              : selected.length + ' tools included'}
        </small>
      </span>
      <span className="kit-stack">
        {groups.slice(0, 3).map((group) => (
          <ToolMark category={group} key={group} />
        ))}
      </span>
      <span className="kit-customize">
        Customize <ChevronRight size={14} />
      </span>
    </button>
  )
}

export function AgentCatalog({
  tab,
  changeTab,
  tools,
  excluded,
  changeTools,
  profiles = [],
  selectProfile,
  profileLocked = false,
  editingMember = false,
  updating = false,
  close,
  error,
  retry,
  loading,
}: {
  tab: CatalogTab
  changeTab?: (tab: CatalogTab) => void
  tools: CatalogTool[]
  excluded: string[]
  changeTools: (ids: string[]) => void
  profiles?: Row[]
  selectProfile?: (id: string) => void
  close: () => void
  error: string
  retry: () => void
  loading: boolean
  profileLocked?: boolean
  editingMember?: boolean
  updating?: boolean
}) {
  const [query, search] = useState('')
  const [category, filter] = useState('')
  const [inKit, onlyIncluded] = useState(false)
  const selected = tools.filter((t) => t.enabled && !excluded.includes(t.id))
  const categories = [...new Set(tools.map((t) => t.category))].sort()
  const term = query.trim().toLowerCase()
  const matches = (...values: string[]) =>
    values.join(' ').toLowerCase().includes(term)
  const shown = (inKit ? selected : tools).filter(
    (t) =>
      (!category || category === t.category) &&
      matches(
        toolLabels[t.id] ?? '',
        t.id,
        t.category,
        t.provider,
        t.permission,
        t.description,
      ),
  )
  const agents = profiles.filter((p) =>
    matches(
      p.name,
      p.description || p.role,
      p.specialties || '',
      p.packName || '',
    ),
  )
  function switchTab(next: CatalogTab) {
    search('')
    changeTab?.(next)
  }
  return (
    <Dialog
      label="Agent catalog"
      className="agent-catalog-dialog"
      close={close}
    >
      <div className="agent-catalog">
        <header>
          <div className="catalog-title">
            <ShoppingBag size={22} />
            <h2>Agent catalog</h2>
          </div>
          <button
            type="button"
            aria-label="Close agent catalog"
            onClick={close}
          >
            <X size={18} />
          </button>
        </header>
        <div className="catalog-tabs" hidden={editingMember}>
          <button
            aria-pressed={tab === 'tools'}
            onClick={() => switchTab('tools')}
          >
            Tools
          </button>
          {!editingMember && (
            <button
              aria-pressed={tab === 'profiles'}
              onClick={() => switchTab('profiles')}
            >
              Agent profiles
            </button>
          )}
        </div>
        <div className="catalog-filters">
          <label className="catalog-search">
            <Search size={16} />
            <input
              type="search"
              aria-label={
                tab === 'tools' ? 'Search tools' : 'Search agent profiles'
              }
              placeholder={
                tab === 'tools' ? 'Search tools…' : 'Search profiles…'
              }
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          {tab === 'tools' && (
            <>
              <label className="catalog-category">
                <SlidersHorizontal size={14} />
                <select
                  aria-label="Tool category"
                  value={category}
                  onChange={(e) => filter(e.target.value)}
                >
                  <option value="">All categories</option>
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="catalog-included"
                aria-pressed={inKit}
                onClick={() => onlyIncluded(!inKit)}
              >
                In kit · {selected.length}
              </button>
            </>
          )}
        </div>
        <div
          className="catalog-grid"
          aria-label={
            tab === 'tools' ? 'Tool catalog' : 'Reusable agent profiles'
          }
        >
          {error && (
            <p className="catalog-empty" role="alert">
              {error} <button onClick={retry}>Retry</button>
            </p>
          )}
          {tab === 'tools' ? (
            <>
              {loading && (
                <p className="catalog-empty" role="status">
                  Loading Pack tools…
                </p>
              )}
              {shown.map((t) => {
                const added = t.enabled && !excluded.includes(t.id)
                const title = toolLabels[t.id] ?? t.id
                const action = added ? 'Remove' : 'Add'
                return (
                  <article
                    key={t.id}
                    className="catalog-item"
                    data-included={added}
                  >
                    <div className="catalog-item-head">
                      <ToolMark category={t.category} />
                      <small>{t.category}</small>
                    </div>
                    <h3>{title}</h3>
                    <p className="catalog-description" title={t.description}>
                      {t.description}
                    </p>
                    <div className="catalog-item-foot">
                      <small>
                        {t.state === 'disabled'
                          ? 'Off in Pack'
                          : t.state === 'setup required'
                            ? 'Needs setup'
                            : t.state}
                      </small>
                      <button
                        type="button"
                        disabled={!t.enabled || updating}
                        aria-label={
                          t.enabled
                            ? action + ' ' + title
                            : title + ' unavailable in this Pack'
                        }
                        onClick={() =>
                          changeTools(
                            added
                              ? [...excluded, t.id]
                              : excluded.filter((id) => id !== t.id),
                          )
                        }
                      >
                        {!t.enabled ? (
                          <LockKeyhole size={13} />
                        ) : added ? (
                          <Minus size={13} />
                        ) : (
                          <Plus size={13} />
                        )}
                        {!t.enabled ? 'Unavailable' : action}
                      </button>
                    </div>
                  </article>
                )
              })}
              {!loading && !error && !shown.length && (
                <p className="catalog-empty">
                  {inKit && !selected.length
                    ? 'Your kit is empty. Turn off the In kit filter to browse tools.'
                    : 'No matching tools.'}
                </p>
              )}
            </>
          ) : (
            <>
              {agents.map((p, i) => (
                <article
                  key={p.profile}
                  className="catalog-item catalog-profile"
                  style={
                    {
                      '--profile-color': wolfColors[coatColor(p)][0],
                    } as CSSProperties
                  }
                >
                  <div className="catalog-portrait">
                    <Face
                      agent={{ ...p, portrait_index: p.portrait_index ?? i }}
                    />
                    {p.packName && <small>{p.packName}</small>}
                  </div>
                  <h3>{p.name}</h3>
                  <p>{p.description || p.role}</p>
                  <button
                    disabled={profileLocked}
                    aria-label={'Use profile ' + p.name}
                    onClick={() => selectProfile?.(p.profile)}
                  >
                    Use profile <ArrowUpRight size={14} />
                  </button>
                </article>
              ))}
              {loading ? (
                <p className="catalog-empty" role="status">
                  Loading profiles…
                </p>
              ) : (
                !agents.length &&
                !error && (
                  <p className="catalog-empty">
                    {term
                      ? 'No matching profiles.'
                      : 'No reusable agents from other Packs yet. Describe a new teammate in builder chat.'}
                  </p>
                )
              )}
            </>
          )}
        </div>
        <footer>
          <span>
            <ShoppingBag size={16} />
            {selected.length} {selected.length === 1 ? 'tool' : 'tools'} in kit
          </span>
          {!editingMember && tab === 'tools' && tools.length > 0 && (
            <button
              type="button"
              className="catalog-reset"
              onClick={() =>
                changeTools(
                  excluded.length
                    ? []
                    : tools.filter((t) => t.enabled).map((t) => t.id),
                )
              }
            >
              {excluded.length ? 'Restore Pack defaults' : 'Remove all'}
            </button>
          )}
          <Button variant="default" onClick={close}>
            <Check size={14} /> Done
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}
