import { attachmentTypes } from '../../runtime/upload-types'
import type { FileDraftsState } from './useFileDrafts'

export function FilePicker({
  attachments,
  label,
}: {
  attachments: Pick<FileDraftsState, 'filePicker' | 'receiveFiles'>
  label: string
}) {
  const { filePicker, receiveFiles } = attachments
  return (
    <input
      hidden
      ref={filePicker}
      type="file"
      multiple
      aria-label={label}
      accept={Object.keys(attachmentTypes)
        .map((ext) => '.' + ext)
        .join(',')}
      onChange={(e) => {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ''
        if (files.length) receiveFiles(files)
      }}
    />
  )
}
