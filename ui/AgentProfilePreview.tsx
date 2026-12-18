import type { ReactNode } from 'react'
import { Face } from './Chrome'
import type { Row } from './cards'

export function AgentProfilePreview({
  agent,
  title,
  label,
  status,
  children,
}: {
  agent: Row
  title: string
  label?: string
  status?: ReactNode
  children?: ReactNode
}) {
  const sections = [
    { title: 'Responsibilities', text: agent.ownership },
    { title: 'Day to day', text: agent.dayToDay },
  ].filter((section) => section.text?.trim())

  return (
    <section className="intro agent-preview">
      <Face agent={agent} className="intro-face" />
      {status}
      <h2 aria-label={label}>{title}</h2>
      <p>{agent.description || agent.role}</p>
      {sections.length > 0 && (
        <div className="profile-sections">
          {sections.map((section) => (
            <section key={section.title}>
              <h3>{section.title}</h3>
              <ul>
                {String(section.text)
                  .split('\n')
                  .map((line) => line.trim().replace(/^[-*•]\s+/, ''))
                  .filter(Boolean)
                  .map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {children}
    </section>
  )
}
