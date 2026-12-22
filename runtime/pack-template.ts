let template: string | undefined

export const packTemplate = () => template

export function usePackTemplate(path: string | undefined) {
  template = path
}
