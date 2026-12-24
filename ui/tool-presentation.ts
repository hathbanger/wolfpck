import {
  Activity,
  BookOpen,
  Boxes,
  Braces,
  Compass,
  Database,
  FolderOpen,
  Search,
  Terminal,
  Users,
} from 'lucide-react'

export const toolIcons: Record<string, typeof Search> = {
  Apps: Boxes,
  Search,
  Integrations: Activity,
  Team: Users,
  Project: FolderOpen,
  Code: Braces,
  Coding: Braces,
  Computer: Terminal,
  Docs: BookOpen,
  Memory: Database,
  Diagnostics: Activity,
  Browser: Compass,
}
export { toolLabels } from '../runtime/tool-labels.ts'
